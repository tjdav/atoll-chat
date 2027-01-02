mod common;

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use common::bot_helpers::*;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::time::Duration;
use tower::ServiceExt;

async fn setup_mls_app_with_limit(max_events_per_minute: u32) -> (Router, SqlitePool) {
    let (app, pool, _) = common::setup_test_app_with_custom_config(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.max_asset_bytes = 1_000_000;
        cfg.bot.max_state_bytes_per_bot = 100_000;
        cfg.bot.max_state_keys_per_bot = 100;
        cfg.bot.max_timers_per_bot = 20;
        cfg.bot.mls_content_enabled = true;
        cfg.bot.mls_domain = Some("chat.example.com".to_string());
        cfg.bot.max_events_per_minute = max_events_per_minute;
    })
    .await;
    (app, pool)
}

async fn setup_mls_app() -> (Router, SqlitePool) {
    setup_mls_app_with_limit(600).await
}

fn bot_client(bot_id: &str) -> String {
    format!("bot-{bot_id}")
}

async fn upload_bot_kp(
    app: &Router,
    bot_token: &str,
    bot_id: &str,
    data: &[u8],
) -> (StatusCode, Value) {
    request_json(
        app,
        Method::POST,
        "/api/v1/bots/me/keypackages",
        Some(bot_token),
        Some(json!({
            "packages": [{
                "client_id": bot_client(bot_id),
                "cipher_suite": 1,
                "key_package_data": STANDARD.encode(data),
                "is_last_resort": false
            }]
        })),
    )
    .await
}

async fn join_bot_via_welcome(
    app: &Router,
    owner_token: &str,
    room_id: &str,
    bot: &ProvisionedBot,
    pending_add_id: &str,
) {
    let (status, welcome) = request_json(
        app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots/{}/welcome", bot.bot_id),
        Some(owner_token),
        Some(json!({
            "welcome_data": STANDARD.encode(b"welcome-bytes"),
            "client_id": bot_client(&bot.bot_id),
            "pending_add_id": pending_add_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{welcome}");
    assert_eq!(welcome["mls_state"], "welcome-ready");

    let (status, list) = request_json(
        app,
        Method::GET,
        "/api/v1/bots/me/welcomes",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{list}");
    let welcomes = list["welcomes"].as_array().unwrap();
    assert_eq!(welcomes.len(), 1);
    assert_eq!(welcomes[0]["recipient_bot_id"], bot.bot_id);
    assert_eq!(welcomes[0]["bot_id"], bot.bot_id);
    let welcome_id = welcomes[0]["id"].as_str().unwrap().to_string();

    let (status, detail) = request_json(
        app,
        Method::GET,
        &format!("/api/v1/bots/me/welcomes/{welcome_id}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(detail["welcome_data"], STANDARD.encode(b"welcome-bytes"));

    let (status, consumed) = request_json(
        app,
        Method::POST,
        &format!("/api/v1/bots/me/welcomes/{welcome_id}/consume"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{consumed}");
    assert_eq!(consumed["consumed"], true);

    let (status, grant) = request_json(
        app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{grant}");
    assert_eq!(grant["mls_state"], "joined");
}

#[tokio::test]
async fn bot_mls_add_join_content_remove_and_access_blocking() {
    let (app, pool) = setup_mls_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botmlsowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Content Bot",
        BotKeys::generate(31),
        &["read_commands", "read_content", "read_history"],
        json!([]),
    )
    .await;

    for kind in ["runtime.provision_bot", "runtime.activate_capsule_version"] {
        let payload_raw: String = sqlx::query_scalar(
            "SELECT payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1",
        )
        .bind(&bot.bot_id)
        .bind(kind)
        .fetch_one(&pool)
        .await
        .unwrap();
        let payload: Value = serde_json::from_str(&payload_raw).unwrap();
        assert_eq!(payload["mlsContentEnabled"], true, "{kind}: {payload}");
        assert_eq!(payload["mlsDomain"], "chat.example.com", "{kind}: {payload}");
    }

    let (status, grant) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots"),
        Some(&owner_token),
        Some(json!({
            "capsule_id": bot.capsule_id,
            "scopes": ["read_commands", "read_content", "read_history"]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{grant}");
    assert_eq!(grant["mls_state"], "none");
    assert_eq!(grant["mls_detail"], "awaiting-key-package");

    let (status, count) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/keypackages/count",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{count}");
    assert_eq!(count["total"], 0);

    let (status, uploaded) = upload_bot_kp(&app, &bot.bot_token, &bot.bot_id, b"kp-1").await;
    assert_eq!(status, StatusCode::CREATED, "{uploaded}");
    assert_eq!(uploaded["uploaded"], 1);
    // Granting with read_content queued a pending add and claimed the package.
    assert_eq!(uploaded["unconsumed_count"], 0);

    let (status, pending) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{pending}");
    let rows = pending["pending_adds"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["target_bot_id"], bot.bot_id);
    assert!(rows[0]["target_user_id"].is_null());
    assert_eq!(rows[0]["target_client_id"], bot_client(&bot.bot_id));
    assert_eq!(rows[0]["repair"], false);
    let add_id = rows[0]["id"].as_str().unwrap().to_string();

    let (status, grant) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{grant}");
    assert_eq!(grant["mls_state"], "pending-add");

    join_bot_via_welcome(&app, &owner_token, &room_id, &bot, &add_id).await;

    // A replenished package stays unconsumed while the bot is joined and does
    // not enqueue a duplicate pending add.
    let (status, uploaded) = upload_bot_kp(&app, &bot.bot_token, &bot.bot_id, b"kp-2").await;
    assert_eq!(status, StatusCode::CREATED, "{uploaded}");
    assert_eq!(uploaded["unconsumed_count"], 1);
    let (status, pending) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{pending}");
    assert_eq!(pending["pending_adds"].as_array().unwrap().len(), 0);

    // Insert protocol/application messages and ensure content stream filters
    // self-authored, deleted and edited rows.
    for (id, kind, seq, bot_id, deleted, edit_of) in [
        ("msg_commit", "commit", 0i64, Option::<&str>::None, false, None),
        ("msg_app", "application", 1, None, false, None),
        ("msg_self", "application", 2, Some(bot.bot_id.as_str()), false, None),
        ("msg_deleted", "application", 3, None, true, None),
        ("msg_edit", "application", 4, None, false, Some("msg_app")),
    ] {
        let deleted_at = if deleted { Some("2027-01-01T00:00:00Z") } else { None };
        sqlx::query(
            "INSERT INTO room_messages (id, room_id, sender_user_id, sender_client_id, sender_type, bot_id, epoch, seq, content_type, ciphertext, deleted_at, edit_of, created_at) VALUES (?, ?, ?, 'client_x_1234567890', ?, ?, 1, ?, ?, X'02', ?, ?, CURRENT_TIMESTAMP)",
        )
        .bind(id)
        .bind(&room_id)
        .bind(&owner_id)
        .bind(if bot_id.is_some() { "bot" } else { "user" })
        .bind(bot_id)
        .bind(seq)
        .bind(kind)
        .bind(deleted_at)
        .bind(edit_of)
        .execute(&pool)
        .await
        .unwrap();
    }

    let (status, body) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/content"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["mls_state"], "joined");
    let messages = body["messages"].as_array().unwrap();
    let ids: Vec<&str> = messages.iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["msg_app", "msg_commit"]);
    let cursor = body["next_cursor"].as_str().unwrap().to_string();
    assert_eq!(cursor, "msg_commit");

    let (status, after) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/content?after={cursor}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{after}");
    assert_eq!(after["messages"].as_array().unwrap().len(), 0);

    // History endpoint also excludes the bot's own/deleted/edited messages.
    let (status, history) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/messages"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{history}");
    let history_ids: Vec<&str> = history
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert!(history_ids.contains(&"msg_commit"));
    assert!(history_ids.contains(&"msg_app"));
    assert!(!history_ids.contains(&"msg_self"));
    assert!(!history_ids.contains(&"msg_deleted"));
    assert!(!history_ids.contains(&"msg_edit"));

    // Revocation immediately blocks content/history and queues MLS remove.
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, body) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/content"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    let (status, body) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/messages"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");

    let (status, grant) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{grant}");
    assert_eq!(grant["mls_state"], "pending-remove");

    let (status, removes) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-removes"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{removes}");
    let remove_rows = removes["removes"].as_array().unwrap();
    let bot_remove = remove_rows
        .iter()
        .find(|r| r["target_bot_id"] == bot.bot_id)
        .expect("bot pending remove");
    assert!(bot_remove["target_user_id"].is_null());
    let remove_id = bot_remove["id"].as_str().unwrap();

    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/pending-removes/{remove_id}/consume"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, grant) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{grant}");
    assert_eq!(grant["mls_state"], "removed");
}

#[tokio::test]
async fn bot_mls_self_repair_health_and_key_rotation_queue_repair_adds() {
    let (app, pool) = setup_mls_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botmlsrepair").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Repair Bot",
        BotKeys::generate(61),
        &["read_commands", "read_content"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "read_content"],
    )
    .await;
    let (status, _) = upload_bot_kp(&app, &bot.bot_token, &bot.bot_id, b"kp-init").await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, pending) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{pending}");
    let add_id = pending["pending_adds"][0]["id"].as_str().unwrap().to_string();
    join_bot_via_welcome(&app, &owner_token, &room_id, &bot, &add_id).await;

    // Spare package for the repair add.
    let (status, uploaded) = upload_bot_kp(&app, &bot.bot_token, &bot.bot_id, b"kp-spare").await;
    assert_eq!(status, StatusCode::CREATED, "{uploaded}");
    assert_eq!(uploaded["unconsumed_count"], 1);

    let (status, repair) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/rooms/{room_id}/mls/self-repair"),
        Some(&bot.bot_token),
        Some(json!({ "reason": "local group state missing" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{repair}");
    assert_eq!(repair["created"], true);
    assert_eq!(repair["failure_count"], 1);
    assert_eq!(repair["pending_add"]["target_bot_id"], bot.bot_id);
    assert_eq!(repair["pending_add"]["repair"], true);
    let repair_add_id = repair["pending_add"]["id"].as_str().unwrap().to_string();

    let (status, repair2) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/rooms/{room_id}/mls/self-repair"),
        Some(&bot.bot_token),
        Some(json!({ "reason": "local group state still diverged" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{repair2}");
    assert_eq!(repair2["created"], false);
    assert_eq!(repair2["failure_count"], 2);
    assert_eq!(repair2["pending_add"]["id"], repair_add_id);

    let (status, health) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/health", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{health}");
    assert_eq!(health["mlsClientId"], bot_client(&bot.bot_id));
    assert_eq!(health["mlsFailureCount"], 2);
    let membership = health["mlsMemberships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["room_id"] == room_id)
        .expect("membership in health");
    assert_eq!(membership["failure_count"], 2);
    assert_eq!(membership["last_error"], "local group state still diverged");

    let (status, blocked) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/content"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{blocked}");
    assert_eq!(blocked["error"], "mls_not_joined");

    // Key rotation invalidates old unconsumed key material and queues repair
    // pending adds for active rooms once the new KeyPackage is uploaded.
    let new_keys = BotKeys::generate(99);
    let challenge = format!("atoll-bot-key-rotate-v1\0{}\0{}", bot.bot_id, 2u64);
    let (status, rotated) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/runtime/bots/{}/keys/rotate", bot.bot_id),
        Some(&runtime_token),
        Some(json!({
            "bot_identity_pubkey": new_keys.identity_pub,
            "bot_command_pubkey": new_keys.command_pub,
            "proof": new_keys.sign(challenge.as_bytes()),
            "version": 2
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rotated}");
    let new_token = rotated["bot_token"].as_str().unwrap().to_string();
    assert_ne!(new_token, bot.bot_token);

    let (status, grant) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{grant}");
    assert_eq!(grant["mls_state"], "key-package-ready");
    assert_eq!(grant["mls_repair_requested"], true);
    let pending_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL",
    )
    .bind(&room_id)
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(pending_count, 0);
    let unconsumed: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM key_packages WHERE bot_id = ? AND consumed = 0",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(unconsumed, 0);

    let (status, old_token) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{old_token}");

    let (status, uploaded) = upload_bot_kp(&app, &new_token, &bot.bot_id, b"kp-rotated").await;
    assert_eq!(status, StatusCode::CREATED, "{uploaded}");
    let (status, pending) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{pending}");
    let rows = pending["pending_adds"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["target_bot_id"], bot.bot_id);
    assert_eq!(rows[0]["repair"], true);
    let (status, grant) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{grant}");
    assert_eq!(grant["mls_state"], "pending-add");
}

#[tokio::test]
async fn bot_content_wakeups_are_metadata_only_and_never_fail_message_submission() {
    let (app, pool) = setup_mls_app_with_limit(5).await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botmlswakeup").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Wakeup Bot",
        BotKeys::generate(121),
        &["read_commands", "read_content"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "read_content"],
    )
    .await;
    upload_bot_kp(&app, &bot.bot_token, &bot.bot_id, b"kp-wake").await;
    let (_, pending) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    let add_id = pending["pending_adds"][0]["id"].as_str().unwrap().to_string();
    join_bot_via_welcome(&app, &owner_token, &room_id, &bot, &add_id).await;

    let client_id = "client_botmlswakeup_123456";
    let req = Request::builder()
        .method(Method::POST)
        .uri(format!("/api/v1/rooms/{room_id}/messages"))
        .header(header::AUTHORIZATION, format!("Bearer {owner_token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "sender_client_id": client_id,
                "epoch": 0,
                "content_type": "application",
                "ciphertext": STANDARD.encode(b"ciphertext-only")
            })
            .to_string(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);
    let submitted: Value = serde_json::from_slice(
        &axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;

    let (status, events) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/events?since_seq=0",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{events}");
    let wakeup = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["type"] == "room.content_available")
        .expect("content wakeup event");
    let payload = wakeup["payload"].as_object().unwrap();
    assert_eq!(payload["roomId"], room_id);
    assert_eq!(payload["messageId"], submitted["message_id"]);
    assert_eq!(payload["contentType"], "application");
    assert!(payload.get("ciphertext").is_none());
    assert!(payload.get("content").is_none());
    assert!(payload.get("text").is_none());

    // Fill the event quota and verify message submission still succeeds and
    // simply skips the best-effort wakeup.
    let recent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND created_at > datetime('now', '-1 minute')",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    for i in recent..5 {
        sqlx::query(
            "INSERT INTO bot_events (bot_id, seq, event_id, event_type, envelope_json, created_at) VALUES (?, ?, ?, 'test.fill', '{}', CURRENT_TIMESTAMP)",
        )
        .bind(&bot.bot_id)
        .bind(9000 + i)
        .bind(format!("evt_fill_{i}"))
        .execute(&pool)
        .await
        .unwrap();
    }
    let req2 = Request::builder()
        .method(Method::POST)
        .uri(format!("/api/v1/rooms/{room_id}/messages"))
        .header(header::AUTHORIZATION, format!("Bearer {owner_token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "sender_client_id": client_id,
                "epoch": 0,
                "content_type": "application",
                "ciphertext": STANDARD.encode(b"second-ciphertext")
            })
            .to_string(),
        ))
        .unwrap();
    let resp2 = app.clone().oneshot(req2).await.unwrap();
    assert_eq!(resp2.status(), StatusCode::CREATED);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let wakeup_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND event_type = 'room.content_available'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(wakeup_count, 1);

    // Disabled feature fails closed on bot MLS endpoints.
    let (disabled_app, disabled_pool, _) = common::setup_test_app_with_custom_config(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
    })
    .await;
    let disabled_runtime = enroll_runtime(&disabled_app).await;
    let (_disabled_owner, disabled_owner_token) =
        register_and_login(&disabled_app, "botmlsdisabled").await;
    let _disabled_room = create_room(&disabled_app, &disabled_owner_token).await;
    let disabled_bot = provision_bot(
        &disabled_app,
        &disabled_pool,
        &disabled_owner_token,
        &disabled_runtime,
        "Disabled MLS Bot",
        BotKeys::generate(131),
        &["read_content"],
        json!([]),
    )
    .await;
    let (status, body) = request_json(
        &disabled_app,
        Method::GET,
        "/api/v1/bots/me/welcomes",
        Some(&disabled_bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"], "mls_content_disabled");
}

#[tokio::test]
async fn bot_keypackages_can_be_claimed_by_human_add_flow_and_validate_target_xor() {
    let (app, pool) = setup_mls_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botmlsclaim").await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Claim Bot",
        BotKeys::generate(141),
        &["read_commands", "read_content"],
        json!([]),
    )
    .await;

    let (status, uploaded) = upload_bot_kp(&app, &bot.bot_token, &bot.bot_id, b"kp-claim").await;
    assert_eq!(status, StatusCode::CREATED, "{uploaded}");
    assert_eq!(uploaded["unconsumed_count"], 1);

    let (status, bad) = request_json(
        &app,
        Method::POST,
        "/api/v1/keypackages/claim",
        Some(&owner_token),
        Some(json!({ "user_id": owner_id, "bot_id": bot.bot_id })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");

    let (status, claimed) = request_json(
        &app,
        Method::POST,
        "/api/v1/keypackages/claim",
        Some(&owner_token),
        Some(json!({ "bot_id": bot.bot_id })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{claimed}");
    assert_eq!(claimed["bot_id"], bot.bot_id);
    assert_eq!(claimed["client_id"], bot_client(&bot.bot_id));
    assert!(claimed["user_id"].is_null());

    let (status, again) = request_json(
        &app,
        Method::POST,
        "/api/v1/keypackages/claim",
        Some(&owner_token),
        Some(json!({ "bot_id": bot.bot_id })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{again}");
}
