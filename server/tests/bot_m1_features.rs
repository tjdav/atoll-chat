mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::{json, Value};

fn b64(s: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(s)
}

#[tokio::test]
async fn state_store_cas_transactions_migration_and_settings_sync() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botstateowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let keys = BotKeys::generate(2);
    let settings = json!([
        {"key":"greeting","type":"text","scope":"user","secret":false},
        {"key":"room_topic","type":"text","scope":"room","secret":false},
        {"key":"api_token","type":"text","scope":"bot","secret":true}
    ]);
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "State Bot",
        keys,
        FULL_CAPABILITIES,
        settings,
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "manage_state"],
    )
    .await;

    // Bot-scope state put/get/list.
    let (status, put) = request_json(
        &app,
        Method::PUT,
        "/api/v1/bots/me/state/bot/kv/alpha",
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"cipher-alpha"), "if_version": 0 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{put}");
    assert_eq!(put["version"], 1);
    let (status, got) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/state/bot/kv/alpha",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{got}");
    assert_eq!(got["value_ciphertext"], b64(b"cipher-alpha"));
    let (status, listed) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/state/bot/kv?prefix=a",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["records"].as_array().unwrap().len(), 1);

    // CAS conflict returns 409 with currentVersion.
    let (status, conflict) = request_json(
        &app,
        Method::PUT,
        "/api/v1/bots/me/state/bot/kv/alpha",
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"cipher-new"), "if_version": 0 })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflict}");
    assert_eq!(conflict["details"]["currentVersion"], 1);

    // Transaction is atomic: second op conflicts -> first write rolls back.
    let (status, txn_err) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/state/transaction",
        Some(&bot.bot_token),
        Some(json!({
            "operations": [
                { "op": "put", "scope": "bot", "namespace": "kv", "key": "beta", "value_ciphertext": b64(b"beta"), "if_version": 0 },
                { "op": "put", "scope": "bot", "namespace": "kv", "key": "alpha", "value_ciphertext": b64(b"bad"), "if_version": 99 }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{txn_err}");
    let beta_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_state WHERE bot_id = ? AND namespace = 'kv' AND key = 'beta'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(beta_count, 0, "transaction must roll back");

    // Room scope + delete.
    let room_path = format!("/api/v1/bots/me/state/room/{room_id}/kv/roomkey");
    let (status, _) = request_json(
        &app,
        Method::PUT,
        &room_path,
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"room-val") })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        &room_path,
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // Migration bumps schema version.
    let (status, migrated) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/state/migrate",
        Some(&bot.bot_token),
        Some(json!({
            "scope": "bot",
            "namespace": "kv",
            "from_version": 1,
            "to_version": 2,
            "values": { "alpha": b64(b"migrated-alpha") }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{migrated}");
    let (_, got) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/state/bot/kv/alpha",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(got["value_ciphertext"], b64(b"migrated-alpha"));
    assert_eq!(got["schema_version"], 2);

    // Expired TTL record is invisible.
    let (status, _) = request_json(
        &app,
        Method::PUT,
        "/api/v1/bots/me/state/bot/kv/expiring",
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"exp"), "ttl_seconds": 60 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    sqlx::query("UPDATE bot_state SET expires_at = datetime('now', '-1 second') WHERE bot_id = ? AND key = 'expiring'")
        .bind(&bot.bot_id)
        .execute(&pool)
        .await
        .unwrap();
    let (status, _) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/state/bot/kv/expiring",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Cross-bot denial.
    let keys2 = BotKeys::generate(20);
    let bot2 = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "State Bot Two",
        keys2,
        FULL_CAPABILITIES,
        json!([]),
    )
    .await;
    let (status, denied) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/state/bot/kv/alpha",
        Some(&bot2.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    // User-scope settings (non-secret double ciphertext, secret client-less).
    let (status, resp) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/users/me/bots/{}/settings/greeting", bot.bot_id),
        Some(&owner_token),
        Some(json!({
            "value_encrypted_client": b64(b"client-greeting"),
            "value_encrypted_bot": b64(b"bot-greeting")
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{resp}");
    assert_eq!(resp["valueEncryptedClient"], b64(b"client-greeting"));
    let (status, missing) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/users/me/bots/{}/settings/greeting", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "value_encrypted_bot": b64(b"only-bot") })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{missing}");
    let (status, list) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/bots/{}/settings", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list["settings"][0]["value"], b64(b"client-greeting"));

    // Room-scope settings: room owner/admin can list and write.
    let (status, room_write) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/rooms/{room_id}/bots/{}/settings/room_topic", bot.bot_id),
        Some(&owner_token),
        Some(json!({
            "value_encrypted_client": b64(b"client-room"),
            "value_encrypted_bot": b64(b"bot-room")
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{room_write}");
    let (status, room_list) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}/settings", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{room_list}");
    assert_eq!(room_list["settings"][0]["key"], "room_topic");
    assert_eq!(room_list["settings"][0]["value"], b64(b"client-room"));

    let (_other_id, other_token) = register_extra_user(&app, &pool, "botstateother").await;
    let (status, denied) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{}/settings", bot.bot_id),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    // Secret setting: bot ciphertext only; user read returns null.
    let (status, secret_resp) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/bots/me/settings/api_token"),
        Some(&bot.bot_token),
        Some(json!({
            "scope_kind": "bot",
            "value_encrypted_bot": b64(b"bot-secret")
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{secret_resp}");
    let (status, secret_get) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/bots/{}/settings/api_token", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    // api_token is bot scope not user scope -> 403.
    assert_eq!(status, StatusCode::FORBIDDEN, "{secret_get}");

    // Runtime fetch sees encrypted values including secrets.
    let (status, runtime_list) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/settings?scope_kind=user",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(runtime_list["settings"][0]["valueEncryptedBot"], b64(b"bot-greeting"));
    let (status, runtime_secret) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/settings/api_token?scope_kind=bot",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(runtime_secret["isSecret"], true);

    // Capsule owner can list bot-scoped settings without exposing secrets.
    let (status, bot_list) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/capsules/{}/settings", bot.capsule_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{bot_list}");
    let bot_secret = bot_list["settings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["key"] == "api_token")
        .expect("bot-scope secret declaration");
    assert_eq!(bot_secret["isSet"], true);
    assert!(bot_secret["value"].is_null());

    let (status, denied) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/capsules/{}/settings", bot.capsule_id),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    // Sync carries settings hint without leaking secret.
    let (status, sync) = request_json(
        &app,
        Method::GET,
        "/api/v1/users/me/sync?since_seq=0",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let updates = sync["bot_updates"].as_array().unwrap();
    let setting_update = updates
        .iter()
        .find(|u| u["event_type"] == "bot.setting.updated")
        .unwrap();
    assert_eq!(setting_update["payload"]["key"], "greeting");
    assert!(setting_update["payload"].get("value").is_none());
}

#[tokio::test]
async fn user_encryption_key_kt_and_timers_surfaces_acks_ledger() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botmiscowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let (_other_id, other_token) = {
        // Invite second user for room membership checks.
        let temp = tempfile::tempdir().unwrap();
        let key_path = temp.path().join("oprf.key");
        let config = server::Config {
            opaque_oprf_key_path: key_path.to_str().unwrap().to_string(),
            altcha_enabled: true,
            altcha_hmac_secret: "auto".to_string(),
            altcha_cost: 100,
            cleanup_enabled: true,
            cleanup_startup_delay_secs: 30,
            ..server::Config::test_default()
        };
        let owner_id = sqlx::query_scalar::<_, String>("SELECT id FROM users LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        let invite = server::invites::create_invite(
            &pool,
            &owner_id,
            server::invites::CreateInviteOptions::default(),
            &config,
        )
        .await
        .unwrap();
        let uid = common::register_user(&app, "botmiscother", "Password123!", Some(&invite.code)).await;
        let (status, login) =
            common::login_user(&app, "botmiscother", "Password123!", "client_other_123456", None).await;
        assert_eq!(status, StatusCode::OK);
        (uid, login["session_token"].as_str().unwrap().to_string())
    };
    // Add other user to room via room_members directly is enough for read checks.
    sqlx::query("INSERT OR IGNORE INTO room_members (room_id, user_id, role) VALUES (?, ?, 'member')")
        .bind(&room_id)
        .bind(&_other_id)
        .execute(&pool)
        .await
        .unwrap();

    let keys = BotKeys::generate(30);
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Misc Bot",
        keys,
        FULL_CAPABILITIES,
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        FULL_CAPABILITIES,
    )
    .await;

    // User encryption key registration/rotation + KT exposure.
    let enc_pub = b64(&[5u8; 32]);
    let (status, enc) = request_json(
        &app,
        Method::PUT,
        "/api/v1/users/me/encryption-key",
        Some(&owner_token),
        Some(json!({ "encryption_pubkey": enc_pub })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{enc}");
    assert_eq!(enc["version"], 1);
    let me_id: String = sqlx::query_scalar("SELECT id FROM users ORDER BY created_at ASC LIMIT 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    let (status, kt) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/kt/user/{me_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{kt}");
    assert_eq!(kt["encryption_pubkey"], enc_pub);
    assert_eq!(kt["encryption_key_version"], 1);
    let rotated_pub = b64(&[6u8; 32]);
    let (status, rotated_enc) = request_json(
        &app,
        Method::PUT,
        "/api/v1/users/me/encryption-key",
        Some(&owner_token),
        Some(json!({ "encryption_pubkey": rotated_pub })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rotated_enc}");
    assert_eq!(rotated_enc["version"], 2);
    assert!(rotated_enc["kt_leaf_index"].as_i64().unwrap() > 1);
    let (status, kt_rotated) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/kt/user/{me_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{kt_rotated}");
    assert_eq!(kt_rotated["encryption_pubkey"], rotated_pub);
    assert_eq!(kt_rotated["encryption_key_version"], 2);
    assert_eq!(kt_rotated["reason"], "encryption-key-rotation");
    let kt_leaves: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM key_transparency_log WHERE user_id = ?",
    )
    .bind(&me_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(kt_leaves >= 3, "expected rotation leaf appended; got {kt_leaves}");

    // Timers.
    let future = chrono::Utc::now() + chrono::Duration::hours(1);
    let (status, timer) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/timers",
        Some(&bot.bot_token),
        Some(json!({
            "kind": "once",
            "when": future.to_rfc3339(),
            "scope": format!("room/{room_id}"),
            "name": "reminder"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{timer}");
    assert_eq!(timer["status"], "active");
    let timer_id = timer["id"].as_str().unwrap();
    let (status, timers) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/timers",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(timers.as_array().unwrap().len(), 1);
    let (status, cancelled) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/bots/me/timers/{timer_id}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cancelled["status"], "cancelled");

    // Surfaces: shared + per-user overlay routing and stale rejection.
    let (status, published) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/surfaces/main/state",
        Some(&bot.bot_token),
        Some(json!({
            "scope_kind": "room",
            "room_id": room_id,
            "sequence": 1,
            "shared_ciphertext": b64(b"shared-state"),
            "overlays": [
                {"recipient_user_id": _other_id, "ciphertext": b64(b"private-overlay")}
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{published}");
    let (status, owner_state) = request_json(
        &app,
        Method::GET,
        "/api/v1/surfaces/main/state",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{owner_state}");
    assert_eq!(owner_state["shared_ciphertext"], b64(b"shared-state"));
    assert!(owner_state["overlay_ciphertext"].is_null());
    let (status, other_state) = request_json(
        &app,
        Method::GET,
        "/api/v1/surfaces/main/state",
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(other_state["overlay_ciphertext"], b64(b"private-overlay"));
    let (status, stale) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/surfaces/main/state",
        Some(&bot.bot_token),
        Some(json!({
            "scope_kind": "room",
            "room_id": room_id,
            "sequence": 1,
            "shared_ciphertext": b64(b"stale")
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{stale}");
    // Unauthorized non-member fetch is denied.
    let outsider_room = create_room(&app, &other_token).await;
    let outsider_bot = provision_bot(
        &app, &pool, &other_token, &runtime_token, "Outsider Bot", BotKeys::generate(44),
        FULL_CAPABILITIES, json!([]),
    ).await;
    grant_all(&app, &other_token, &outsider_room, &outsider_bot.capsule_id, &["manage_surfaces", "read_commands"]).await;
    let (status, _) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/surfaces/private/state",
        Some(&outsider_bot.bot_token),
        Some(json!({"scope_kind":"room","room_id":outsider_room,"sequence":1,"shared_ciphertext":b64(b"x")})),
    ).await;
    assert_eq!(status, StatusCode::OK);
    let (status, denied) = request_json(
        &app,
        Method::GET,
        "/api/v1/surfaces/private/state",
        Some(&owner_token),
        None,
    ).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    // Pending acks timeout and ack-received events.
    let (status, ack) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/acks",
        Some(&bot.bot_token),
        Some(json!({ "correlation_key": "corr-1", "timeout_ms": 60000 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{ack}");
    let ack_id = ack["id"].as_str().unwrap();
    let (status, ack2) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/acks",
        Some(&bot.bot_token),
        Some(json!({ "correlation_key": "corr-2", "timeout_ms": 60000 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let ack2_id = ack2["id"].as_str().unwrap();
    sqlx::query("UPDATE bot_pending_acks SET expires_at = datetime('now', '-1 second') WHERE id = ?")
        .bind(ack_id)
        .execute(&pool)
        .await
        .unwrap();
    let (status, expired) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/acks/{ack_id}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(expired["status"], "timeout");
    let (status, acked) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/acks/{ack2_id}/ack"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(acked["status"], "acked");
    let (_, events) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/events?since_seq=0",
        Some(&bot.bot_token),
        None,
    )
    .await;
    let types: Vec<String> = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["type"].as_str().unwrap().to_string())
        .collect();
    assert!(types.contains(&"bot.ack_timeout".to_string()));
    assert!(types.contains(&"bot.ack_received".to_string()));

    // Ledger hash chain append/list/verify + tamper detection.
    let (status, e1) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/ledger/audit/append",
        Some(&bot.bot_token),
        Some(json!({ "ciphertext": b64(b"entry-one") })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{e1}");
    assert_eq!(e1["seq"], 1);
    let (status, e2) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/ledger/audit/append",
        Some(&bot.bot_token),
        Some(json!({ "ciphertext": b64(b"entry-two"), "prev_hash": e1["entry_hash"] })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{e2}");
    assert_eq!(e2["seq"], 2);
    let (status, verify) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/ledger/audit/verify",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(verify["valid"], true);
    let (status, bad_prev) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/ledger/audit/append",
        Some(&bot.bot_token),
        Some(json!({ "ciphertext": b64(b"entry-three"), "prev_hash": b64(&[0u8; 32]) })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{bad_prev}");
    sqlx::query("UPDATE bot_ledger_entries SET ciphertext = ? WHERE bot_id = ? AND stream_id = 'audit' AND seq = 1")
        .bind(b"tampered".as_slice())
        .bind(&bot.bot_id)
        .execute(&pool)
        .await
        .unwrap();
    let (_, verify_bad) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/ledger/audit/verify",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(verify_bad["valid"], false);

    // Value checks to keep variables used.
    assert_eq!(room_id.len() > 0, true);
    let _ = Value::Null;
}
