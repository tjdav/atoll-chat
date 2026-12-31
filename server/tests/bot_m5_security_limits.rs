mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::{json, Value};

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

async fn configure_bot_app(
    modify: impl FnOnce(&mut server::Config) + Send + 'static,
) -> (axum::Router, sqlx::SqlitePool) {
    let (app, pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        modify(cfg);
    })
    .await;
    (app, pool)
}

#[tokio::test]
async fn command_abuse_checks_membership_role_size_rate_idempotency_and_results() {
    let (app, pool) = configure_bot_app(|cfg| {
        cfg.bot.max_command_payload_bytes = 64;
        cfg.bot.max_events_per_minute = 20;
    })
    .await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botsecowner").await;
    let (_member_id, member_token) = register_extra_user(&app, &pool, "botsecmember").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Security Bot",
        BotKeys::generate(180),
        &["read_commands"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands"],
    )
    .await;

    // Restrict the declared action to the owner before testing member invocation.
    let commands_raw: String =
        sqlx::query_scalar("SELECT commands_json FROM bot_capsule_versions WHERE id = ?")
            .bind(&bot.version_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    let mut commands: Value = serde_json::from_str(&commands_raw).unwrap();
    commands[0]["requiredRole"] = json!("owner");
    sqlx::query("UPDATE bot_capsule_versions SET commands_json = ? WHERE id = ?")
        .bind(commands.to_string())
        .bind(&bot.version_id)
        .execute(&pool)
        .await
        .unwrap();

    let invoke_uri = format!("/api/v1/rooms/{room_id}/bot-commands");
    let command_body = |request_id: &str, action: &str, ciphertext: String| {
        json!({
            "bot_id": bot.bot_id,
            "ciphertext": ciphertext,
            "request_id": request_id,
            "action": action
        })
    };

    // Non-members never reach command validation or execution.
    let (status, denied) = request_json(
        &app,
        Method::POST,
        &invoke_uri,
        Some(&member_token),
        Some(command_body("member-before-join", "shake", b64(b"payload"))),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    sqlx::query(
        "INSERT OR IGNORE INTO room_members (room_id, user_id, role) VALUES (?, ?, 'member')",
    )
    .bind(&room_id)
    .bind(&_member_id)
    .execute(&pool)
    .await
    .unwrap();
    let (status, role_denied) = request_json(
        &app,
        Method::POST,
        &invoke_uri,
        Some(&member_token),
        Some(command_body("member-role", "shake", b64(b"payload"))),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{role_denied}");

    // Payload caps and undeclared actions fail before any event is queued.
    let (status, oversized) = request_json(
        &app,
        Method::POST,
        &invoke_uri,
        Some(&owner_token),
        Some(command_body("oversized", "shake", b64(&[7u8; 65]))),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{oversized}");
    let (status, undeclared) = request_json(
        &app,
        Method::POST,
        &invoke_uri,
        Some(&owner_token),
        Some(command_body("undeclared", "not-declared", b64(b"payload"))),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{undeclared}");

    // Fill the recent event budget to one slot before the accepted command.
    let baseline_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND created_at > datetime('now', '-1 minute')",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let max_seq: i64 =
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM bot_events WHERE bot_id = ?")
            .bind(&bot.bot_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    for offset in 0..(20 - baseline_events - 1) {
        let seq = max_seq + offset + 1;
        sqlx::query(
            "INSERT INTO bot_events (bot_id, seq, event_id, event_type, envelope_json) VALUES (?, ?, ?, 'test.rate_budget', '{}')",
        )
        .bind(&bot.bot_id)
        .bind(seq)
        .bind(format!("evt_rate_budget_{offset}"))
        .execute(&pool)
        .await
        .unwrap();
    }

    // The first accepted command consumes the last event slot in the minute budget.
    let (status, created) = request_json(
        &app,
        Method::POST,
        &invoke_uri,
        Some(&owner_token),
        Some(command_body("request-1", "shake", b64(b"payload-1"))),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let command_id = created["command_id"].as_str().unwrap().to_string();

    // Same request id is idempotent and bypasses the rate-limit check.
    let (status, duplicate) = request_json(
        &app,
        Method::POST,
        &invoke_uri,
        Some(&owner_token),
        Some(command_body("request-1", "shake", b64(b"payload-1"))),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{duplicate}");
    assert_eq!(duplicate["command_id"], command_id);
    let command_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_commands WHERE bot_id = ? AND sender_user_id = ?",
    )
    .bind(&bot.bot_id)
    .bind(&owner_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(command_count, 1);

    let (status, limited) = request_json(
        &app,
        Method::POST,
        &invoke_uri,
        Some(&owner_token),
        Some(command_body("request-2", "shake", b64(b"payload-2"))),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{limited}");
    assert_eq!(limited["error"], "rate_limited");
    assert_eq!(limited["message"], "bot_event_rate_limit_exceeded");

    // Result submission enforces ownership, result type idempotency, and size caps.
    let result_uri = format!("/api/v1/bots/me/commands/{command_id}/result");
    let (status, other_bot_denied) = {
        let bot2 = provision_bot(
            &app,
            &pool,
            &owner_token,
            &runtime_token,
            "Other Security Bot",
            BotKeys::generate(181),
            &["read_commands"],
            json!([]),
        )
        .await;
        request_json(
            &app,
            Method::POST,
            &result_uri,
            Some(&bot2.bot_token),
            Some(json!({ "result_ciphertext": b64(b"result"), "result_type": "text" })),
        )
        .await
    };
    assert_eq!(status, StatusCode::FORBIDDEN, "{other_bot_denied}");

    let (status, oversized_result) = request_json(
        &app,
        Method::POST,
        &result_uri,
        Some(&bot.bot_token),
        Some(json!({ "result_ciphertext": b64(&[9u8; 65]), "result_type": "text" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{oversized_result}");
    let (status, completed) = request_json(
        &app,
        Method::POST,
        &result_uri,
        Some(&bot.bot_token),
        Some(json!({ "result_ciphertext": b64(b"answer"), "result_type": "text" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{completed}");
    assert_eq!(completed["state"], "completed");
    let (status, repeated) = request_json(
        &app,
        Method::POST,
        &result_uri,
        Some(&bot.bot_token),
        Some(json!({ "result_ciphertext": b64(b"answer-2"), "result_type": "text" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{repeated}");
    assert_eq!(repeated["state"], "completed");
    let (status, conflicting_result) = request_json(
        &app,
        Method::POST,
        &result_uri,
        Some(&bot.bot_token),
        Some(json!({ "result_ciphertext": b64(b"answer"), "result_type": "markdown" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflicting_result}");
    let (status, cancel_done) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands/{command_id}/cancel"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{cancel_done}");

    let (status, other_user_denied) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/commands/{command_id}"),
        Some(&member_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{other_user_denied}");
    let (status, owner_view) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/commands/{command_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{owner_view}");
    assert_eq!(owner_view["state"], "completed");
}

#[tokio::test]
async fn state_timer_and_payload_quotas_reject_excess_and_release_on_delete() {
    let (app, pool) = configure_bot_app(|cfg| {
        cfg.bot.max_state_keys_per_bot = 1;
        cfg.bot.max_state_bytes_per_bot = 16;
        cfg.bot.max_timers_per_bot = 1;
    })
    .await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botquotaowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Quota Bot",
        BotKeys::generate(182),
        &["manage_state", "manage_schedules"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["manage_state", "manage_schedules"],
    )
    .await;

    let one = "/api/v1/bots/me/state/bot/ns/one";
    let two = "/api/v1/bots/me/state/bot/ns/two";
    let (status, first) = request_json(
        &app,
        Method::PUT,
        one,
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"12345") })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let (status, key_quota) = request_json(
        &app,
        Method::PUT,
        two,
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"second") })),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{key_quota}");

    // Transactions enforce the same quota and roll back all operations on failure.
    let (status, txn_quota) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/state/transaction",
        Some(&bot.bot_token),
        Some(json!({
            "operations": [
                { "op": "put", "scope": "bot", "namespace": "ns", "key": "one", "value_ciphertext": b64(b"123") },
                { "op": "put", "scope": "bot", "namespace": "ns", "key": "txn-new", "value_ciphertext": b64(b"x") }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{txn_quota}");
    let (_, rolled_back) = request_json(&app, Method::GET, one, Some(&bot.bot_token), None).await;
    assert_eq!(rolled_back["value_ciphertext"], b64(b"12345"));
    let txn_row: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM bot_state WHERE bot_id = ? AND key = 'txn-new'")
            .bind(&bot.bot_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(txn_row, 0);

    // Migration cannot add keys or grow values beyond quotas.
    let (status, migrate_keys) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/state/migrate",
        Some(&bot.bot_token),
        Some(json!({
            "scope": "bot",
            "namespace": "ns",
            "from_version": 1,
            "to_version": 2,
            "values": { "one": b64(b"12345"), "mig-new": b64(b"x") }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{migrate_keys}");
    let (status, migrate_bytes) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/state/migrate",
        Some(&bot.bot_token),
        Some(json!({
            "scope": "bot",
            "namespace": "ns",
            "from_version": 1,
            "to_version": 2,
            "values": { "one": b64(&[1u8; 17]) }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{migrate_bytes}");
    let (_, unchanged) = request_json(&app, Method::GET, one, Some(&bot.bot_token), None).await;
    assert_eq!(unchanged["schema_version"], 1);
    let (status, migrated) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/state/migrate",
        Some(&bot.bot_token),
        Some(json!({
            "scope": "bot",
            "namespace": "ns",
            "from_version": 1,
            "to_version": 2,
            "values": { "one": b64(b"1234567890") }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{migrated}");

    let (status, byte_quota) = request_json(
        &app,
        Method::PUT,
        one,
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(&[1u8; 17]) })),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{byte_quota}");
    let (status, updated) = request_json(
        &app,
        Method::PUT,
        one,
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"1234567890") })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    let (status, _) = request_json(&app, Method::DELETE, one, Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, second) = request_json(
        &app,
        Method::PUT,
        two,
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"second") })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{second}");

    let future = chrono::Utc::now() + chrono::Duration::hours(1);
    let timer_body = |when: String| {
        json!({
            "kind": "once",
            "when": when,
            "scope": format!("room/{room_id}"),
            "name": "quota-reminder"
        })
    };
    let (status, timer) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/timers",
        Some(&bot.bot_token),
        Some(timer_body(future.to_rfc3339())),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{timer}");
    let timer_id = timer["id"].as_str().unwrap();
    let (status, timer_quota) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/timers",
        Some(&bot.bot_token),
        Some(timer_body(
            (future + chrono::Duration::minutes(5)).to_rfc3339(),
        )),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{timer_quota}");
    assert_eq!(timer_quota["error"], "timer_limit_reached");
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/bots/me/timers/{timer_id}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, past_timer) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/timers",
        Some(&bot.bot_token),
        Some(timer_body(
            (chrono::Utc::now() - chrono::Duration::minutes(5)).to_rfc3339(),
        )),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{past_timer}");
    assert_eq!(past_timer["error"], "timer_time_in_past");
    let (status, replaced_timer) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/timers",
        Some(&bot.bot_token),
        Some(timer_body(
            (future + chrono::Duration::minutes(5)).to_rfc3339(),
        )),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{replaced_timer}");
}

#[tokio::test]
async fn concurrent_state_and_timer_writes_cannot_exceed_quotas() {
    let (app, pool) = configure_bot_app(|cfg| {
        cfg.bot.max_state_keys_per_bot = 1;
        cfg.bot.max_state_bytes_per_bot = 64;
        cfg.bot.max_timers_per_bot = 1;
    })
    .await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botquotaowner2").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Quota Race Bot",
        BotKeys::generate(185),
        &["manage_state", "manage_schedules"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["manage_state", "manage_schedules"],
    )
    .await;

    let state_uris: Vec<String> = (0..8)
        .map(|index| format!("/api/v1/bots/me/state/bot/ns/key-{index}"))
        .collect();
    let state_responses = futures::future::join_all(state_uris.iter().map(|uri| {
        request_json(
            &app,
            Method::PUT,
            uri,
            Some(&bot.bot_token),
            Some(json!({ "value_ciphertext": b64(b"value") })),
        )
    }))
    .await;
    assert_eq!(
        state_responses
            .iter()
            .filter(|(status, _)| *status == StatusCode::OK)
            .count(),
        1,
        "{state_responses:?}"
    );
    assert_eq!(
        state_responses
            .iter()
            .filter(|(status, _)| *status == StatusCode::PAYLOAD_TOO_LARGE)
            .count(),
        7,
        "{state_responses:?}"
    );
    let state_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_state WHERE bot_id = ?")
        .bind(&bot.bot_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(state_rows, 1);

    let future = chrono::Utc::now() + chrono::Duration::hours(1);
    let timer_responses = futures::future::join_all((0..8).map(|index| {
        request_json(
            &app,
            Method::POST,
            "/api/v1/bots/me/timers",
            Some(&bot.bot_token),
            Some(json!({
                "kind": "once",
                "when": future.to_rfc3339(),
                "scope": format!("room/{room_id}"),
                "name": format!("race-timer-{index}")
            })),
        )
    }))
    .await;
    assert_eq!(
        timer_responses
            .iter()
            .filter(|(status, _)| *status == StatusCode::CREATED)
            .count(),
        1,
        "{timer_responses:?}"
    );
    assert_eq!(
        timer_responses
            .iter()
            .filter(|(status, _)| *status == StatusCode::CONFLICT)
            .count(),
        7,
        "{timer_responses:?}"
    );
    let active_timers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_timers WHERE bot_id = ? AND status = 'active'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(active_timers, 1);
}

#[tokio::test]
async fn bot_user_and_runtime_credentials_are_not_interchangeable() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botauthowner").await;
    let (_other_id, other_token) = register_extra_user(&app, &pool, "botauthother").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Boundary Bot",
        BotKeys::generate(183),
        &["read_commands"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands"],
    )
    .await;

    let (status, user_denied) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{user_denied}");
    let (status, bot_denied) = request_json(
        &app,
        Method::GET,
        "/api/v1/users/me",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{bot_denied}");
    let (status, runtime_bot_denied) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me",
        Some(&runtime_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{runtime_bot_denied}");
    let (status, bot_runtime_denied) = request_json(
        &app,
        Method::POST,
        "/api/v1/runtime/jobs/ack",
        Some(&bot.bot_token),
        Some(json!({ "job_id": "job-missing" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{bot_runtime_denied}");
    let (status, user_runtime_denied) = request_json(
        &app,
        Method::POST,
        "/api/v1/runtime/jobs/ack",
        Some(&owner_token),
        Some(json!({ "job_id": "job-missing" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{user_runtime_denied}");
    let (status, bot_user_room_denied) = request_json(
        &app,
        Method::GET,
        "/api/v1/rooms",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{bot_user_room_denied}");
    let (status, runtime_user_room_denied) = request_json(
        &app,
        Method::GET,
        "/api/v1/rooms",
        Some(&runtime_token),
        None,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "{runtime_user_room_denied}"
    );
    let (status, unauthenticated) =
        request_json(&app, Method::GET, "/api/v1/bots/me", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{unauthenticated}");

    let (status, created) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands"),
        Some(&owner_token),
        Some(json!({
            "bot_id": bot.bot_id,
            "ciphertext": b64(b"payload"),
            "request_id": "boundary-1",
            "action": "shake"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let command_id = created["command_id"].as_str().unwrap();
    let (status, wrong_bot_ack) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/commands/{command_id}/ack"),
        Some(&runtime_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{wrong_bot_ack}");
    let (status, other_user_denied) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/commands/{command_id}"),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{other_user_denied}");

    // Runtime enrollment is one-time and cannot reuse the token after enrollment.
    let (status, reenroll) = request_json(
        &app,
        Method::POST,
        "/api/v1/runtime/enroll",
        None,
        Some(json!({ "runtime_id": "rt_test", "enrollment_token": "test-runtime-token" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{reenroll}");
    let (status, wrong_enroll) = request_json(
        &app,
        Method::POST,
        "/api/v1/runtime/enroll",
        None,
        Some(json!({ "runtime_id": "rt_bad", "enrollment_token": "wrong-token" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{wrong_enroll}");
}
