mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};
use std::sync::Arc;

#[tokio::test]
async fn owner_manages_bot_tokens_and_maintenance_prunes_retained_rows() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botmaintowner").await;
    let (_other_id, other_token) = register_extra_user(&app, &pool, "botmaintother").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Maint Bot",
        BotKeys::generate(160),
        &["read_commands", "manage_state"],
        json!([]),
    )
    .await;
    grant_all(&app, &owner_token, &room_id, &bot.capsule_id, &["read_commands", "manage_state"]).await;

    // Owner can list token metadata; non-owner is denied.
    let (status, list) = request_json(&app, Method::GET, &format!("/api/v1/bots/{}/tokens", bot.bot_id), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["active"], true);
    assert!(list[0].get("token_hash").is_none());
    let old_credential_id = list[0]["id"].as_str().unwrap().to_string();
    let (status, denied) = request_json(&app, Method::GET, &format!("/api/v1/bots/{}/tokens", bot.bot_id), Some(&other_token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    // Rotate token, then owner revokes old/new credentials.
    let (status, rotated) = request_json(&app, Method::POST, "/api/v1/bots/me/tokens/rotate", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{rotated}");
    let token2 = rotated["bot_token"].as_str().unwrap().to_string();
    let (status, list2) = request_json(&app, Method::GET, &format!("/api/v1/bots/{}/tokens", bot.bot_id), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list2.as_array().unwrap().len(), 2);
    let active = list2.as_array().unwrap().iter().find(|c| c["active"] == true).unwrap();
    let active_id = active["id"].as_str().unwrap().to_string();
    assert_eq!(active["label"], "rotated");
    let (status, revoked_old) = request_json(&app, Method::DELETE, &format!("/api/v1/bots/{}/tokens/{old_credential_id}", bot.bot_id), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{revoked_old}");
    assert_eq!(revoked_old["active"], false);
    let (status, revoked_new) = request_json(&app, Method::DELETE, &format!("/api/v1/bots/{}/tokens/{active_id}", bot.bot_id), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{revoked_new}");
    assert_eq!(revoked_new["active"], false);
    let (status, _) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&token2), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, missing) = request_json(&app, Method::DELETE, &format!("/api/v1/bots/{}/tokens/does-not-exist", bot.bot_id), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");

    // Seed expired/old rows across retained tables.
    sqlx::query(
        "INSERT INTO bot_state (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext, record_version, schema_version, expires_at) VALUES (?, 'bot', '', 'ns', 'expired', X'01', 1, 1, datetime('now', '-1 hour'))",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_state (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext, record_version, schema_version) VALUES (?, 'bot', '', 'ns', 'active', X'01', 1, 1)",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_timers (id, bot_id, kind, schedule_when, scope_kind, scope_key, catchup, status, created_at) VALUES ('tmr_old', ?, 'once', '2020-01-01T00:00:00Z', 'bot', '', 'skip', 'fired', datetime('now', '-40 days'))",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_timers (id, bot_id, kind, schedule_when, scope_kind, scope_key, catchup, status, next_fire_at) VALUES ('tmr_active', ?, 'once', '2030-01-01T00:00:00Z', 'bot', '', 'skip', 'active', '2030-01-01T00:00:00Z')",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_events (bot_id, seq, event_id, event_type, envelope_json, created_at) VALUES (?, 9999, 'evt_old_9999', 'test', '{}', datetime('now', '-40 days'))",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_ledger_entries (id, bot_id, stream_id, seq, ciphertext, prev_hash, entry_hash, created_at) VALUES ('led_old', ?, 'audit', 1, X'01', zeroblob(32), zeroblob(32), datetime('now', '-40 days'))",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_pending_acks (id, bot_id, correlation_key, status, created_at) VALUES ('ack_old', ?, 'old', 'timeout', datetime('now', '-40 days'))",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_webhooks (id, bot_id, hook_id, status, created_at) VALUES ('wh_old', ?, 'hook_old', 'revoked', datetime('now', '-40 days'))",
    ).bind(&bot.bot_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_webhook_events (id, hook_id, request_id, status, received_at) VALUES ('whev_old', 'hook_old', 'req', 200, datetime('now', '-40 days'))",
    ).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_drafts (id, owner_user_id, composition_json, expires_at) VALUES ('draft_old', ?, '{}', datetime('now', '-1 hour'))",
    ).bind(&owner_id).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO bot_user_messages (id, bot_id, recipient_user_id, kind, result_type, ciphertext, expires_at) VALUES ('um_old', ?, ?, 'local_message', 'text', X'01', datetime('now', '-1 hour'))",
    ).bind(&bot.bot_id).bind(&owner_id).execute(&pool).await.unwrap();

    let config = server::Config::test_default();
    let reg_store = Arc::new(server::RegistrationStore::new());
    let login_store = Arc::new(server::LoginStore::new());
    let rec_store = Arc::new(server::RecoveryStore::new());
    let storage = server::build_storage(&config).unwrap();
    let hard_max = Arc::new(server::ServerHardMax {
        file_size_bytes: 104857600,
        room_size: 1000,
        rooms_per_user: 500,
        devices_per_user: 50,
        keypackages_per_device: 50,
        message_size_bytes: 65536,
        attachment_retention_days: 365,
        call_max_participants: 50,
        reactions_per_message: 50,
        room_metadata_bytes: config.server_max_room_metadata_bytes,
        edit_window_seconds: config.server_max_edit_window_seconds,
    });
    let publisher = Arc::new(server::Publisher::new(server::SockudoConfig {
        http_base: "http://localhost:8080".into(),
        app_id: "test".into(),
        app_key: "key".into(),
        app_secret: "secret".into(),
        enable_client_events: true,
    }));
    let ctx = server::cleanup::CleanupContext {
        pool: &pool,
        config: &config,
        registration_store: &reg_store,
        login_store: &login_store,
        recovery_store: &rec_store,
        storage: &storage,
        server_max: &hard_max,
        publisher: &publisher,
    };
    use server::cleanup::CleanupJob;
    let report = server::cleanup::bots::BotMaintenanceJob.run(&ctx).await.unwrap();
    assert!(report.rows_deleted >= 8, "expected cleanup deletions, got {}", report.rows_deleted);

    let count = |sql: &'static str| {
        let pool = pool.clone();
        async move { sqlx::query_scalar::<_, i64>(sql).fetch_one(&pool).await.unwrap() }
    };
    assert_eq!(count("SELECT COUNT(*) FROM bot_state WHERE key = 'expired'").await, 0);
    assert_eq!(count("SELECT COUNT(*) FROM bot_state WHERE key = 'active'").await, 1);
    assert_eq!(count("SELECT COUNT(*) FROM bot_timers WHERE id = 'tmr_old'").await, 0);
    assert_eq!(count("SELECT COUNT(*) FROM bot_timers WHERE id = 'tmr_active'").await, 1);
    assert_eq!(count("SELECT COUNT(*) FROM bot_events WHERE event_id = 'evt_old_9999'").await, 0);
    assert_eq!(count("SELECT COUNT(*) FROM bot_ledger_entries WHERE id = 'led_old'").await, 0);
    assert_eq!(count("SELECT COUNT(*) FROM bot_pending_acks WHERE id = 'ack_old'").await, 0);
    assert_eq!(count("SELECT COUNT(*) FROM bot_webhook_events WHERE id = 'whev_old'").await, 0);
    assert_eq!(count("SELECT COUNT(*) FROM bot_drafts WHERE id = 'draft_old'").await, 0);
    assert_eq!(count("SELECT COUNT(*) FROM bot_user_messages WHERE id = 'um_old'").await, 0);
    let _: Value = Value::Null;
}
