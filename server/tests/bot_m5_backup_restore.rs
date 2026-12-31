mod common;

use common::bot_helpers::*;
use common::setup_test_app_with_custom_config_full;
use serde_json::json;
use server::backup::{
    decrypt_backup, extract_backup_archive, restore_backup, BackupJob, BackupKey, RestoreOptions,
};
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

const STATE_CIPHERTEXT: &[u8] = b"BOT_STATE_CIPHERTEXT_OPAQUE";
const SETTING_CLIENT: &str = "BOT_SETTING_CLIENT_OPAQUE";
const SETTING_BOT: &str = "BOT_SETTING_BOT_OPAQUE";
const SURFACE_CIPHERTEXT: &[u8] = b"BOT_SURFACE_CIPHERTEXT_OPAQUE";
const COMMAND_CIPHERTEXT: &[u8] = b"BOT_COMMAND_CIPHERTEXT_OPAQUE";
const ASSET_CIPHERTEXT: &[u8] = b"BOT_ASSET_CIPHERTEXT_OPAQUE";
const RUNTIME_KEYSTORE_SENTINEL: &[u8] = b"RUNTIME_KEYSTORE_NOT_IN_SERVER_BACKUP";

async fn open_pool(config: &server::Config) -> SqlitePool {
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite:{}", config.db_path))
        .await
        .unwrap()
}

#[tokio::test]
async fn bot_platform_data_survives_encrypted_backup_and_restore() {
    let (app, pool, _, config) = setup_test_app_with_custom_config_full(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.max_asset_bytes = 1_000_000;
        cfg.backup_include_attachments = true;
    })
    .await;

    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botbackupowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Backup Bot",
        BotKeys::generate(170),
        &["read_commands", "manage_state", "manage_surfaces"],
        json!([{ "key": "greeting", "type": "text", "scope": "room" }]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "manage_state", "manage_surfaces"],
    )
    .await;

    sqlx::query(
        "INSERT INTO bot_state (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext, record_version, schema_version) VALUES (?, 'room', ?, 'ns', 'state-secret', ?, 1, 1)",
    )
    .bind(&bot.bot_id)
    .bind(&room_id)
    .bind(STATE_CIPHERTEXT.to_vec())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_settings (id, bot_id, scope_kind, scope_id, key, is_secret, value_encrypted_client, value_encrypted_bot) VALUES ('bset_backup', ?, 'room', ?, 'greeting', 0, ?, ?)",
    )
    .bind(&bot.bot_id)
    .bind(&room_id)
    .bind(SETTING_CLIENT)
    .bind(SETTING_BOT)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_surfaces (bot_id, surface_id, capsule_id, room_id, session_id, scope_kind, scope_user_id, sequence) VALUES (?, 'main', ?, ?, NULL, 'room', NULL, 3)",
    )
    .bind(&bot.bot_id)
    .bind(&bot.capsule_id)
    .bind(&room_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_surface_snapshots (bot_id, surface_id, recipient_kind, recipient_user_id, sequence, ciphertext) VALUES (?, 'main', 'shared', '', 3, ?)",
    )
    .bind(&bot.bot_id)
    .bind(SURFACE_CIPHERTEXT.to_vec())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_commands (id, bot_id, room_id, sender_user_id, sender_client_id, action, ciphertext) VALUES ('cmd_backup', ?, ?, ?, 'client-seed', 'shake', ?)",
    )
    .bind(&bot.bot_id)
    .bind(&room_id)
    .bind(&owner_id)
    .bind(COMMAND_CIPHERTEXT.to_vec())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_assets (id, capsule_id, scope_kind, scope_key, uploaded_by, mime_type, size_bytes, ciphertext) VALUES ('asset_backup', ?, 'room', ?, ?, 'image/png', 4, ?)",
    )
    .bind(&bot.capsule_id)
    .bind(&room_id)
    .bind(&owner_id)
    .bind(ASSET_CIPHERTEXT.to_vec())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_asset_key_wraps (id, asset_id, recipient_kind, recipient_id, epoch, wrapped_key) VALUES ('akey_backup', 'asset_backup', 'room-epoch', ?, 0, 'opaque-wrap')",
    )
    .bind(&room_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_asset_bindings (capsule_version_id, slot_id, scope_kind, scope_key, asset_id, updated_by) VALUES (?, 'slot.cover', 'room', ?, 'asset_backup', ?)",
    )
    .bind(&bot.version_id)
    .bind(&room_id)
    .bind(&owner_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_operator_queue (id, bot_id, room_id, request_id, payload_wraps_json, status, timeout_policy) VALUES ('opq_backup', ?, ?, 'req_backup', '[]', 'pending', 'never')",
    )
    .bind(&bot.bot_id)
    .bind(&room_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_timers (id, bot_id, kind, schedule_when, scope_kind, scope_key, catchup, status, next_fire_at) VALUES ('tmr_backup', ?, 'once', '2030-01-01T00:00:00Z', 'room', ?, 'skip', 'active', '2030-01-01T00:00:00Z')",
    )
    .bind(&bot.bot_id)
    .bind(&room_id)
    .execute(&pool)
    .await
    .unwrap();

    // A separate runtime keystore file next to the database must never enter the server backup.
    let runtime_keystore = std::path::Path::new(&config.db_path)
        .parent()
        .unwrap()
        .join("runtime.keystore.enc");
    tokio::fs::write(&runtime_keystore, RUNTIME_KEYSTORE_SENTINEL)
        .await
        .unwrap();

    let backup = BackupJob::new(config.clone())
        .run_once(&pool)
        .await
        .unwrap();
    let backup_bytes = tokio::fs::read(&backup.path).await.unwrap();
    assert!(!backup_bytes
        .windows(STATE_CIPHERTEXT.len())
        .any(|window| window == STATE_CIPHERTEXT));
    let oprf_bytes = tokio::fs::read(&config.opaque_oprf_key_path).await.unwrap();
    let key = BackupKey::derive(&oprf_bytes).unwrap();
    let tar_bytes = decrypt_backup(&key, &backup_bytes).unwrap();
    assert!(!tar_bytes
        .windows(RUNTIME_KEYSTORE_SENTINEL.len())
        .any(|window| window == RUNTIME_KEYSTORE_SENTINEL));
    {
        let mut archive = tar::Archive::new(&tar_bytes[..]);
        let names: Vec<String> = archive
            .entries()
            .unwrap()
            .map(|entry| entry.unwrap().path().unwrap().to_string_lossy().to_string())
            .collect();
        assert!(names.iter().any(|name| name.ends_with("app.db")));
        assert!(names.iter().all(|name| !name.contains("runtime.keystore")));
    }
    let (_, db_bytes, _, _, _) = extract_backup_archive(&tar_bytes).unwrap();
    assert!(db_bytes.len() > 0);

    pool.close().await;

    // Destroy representative bot rows before restoring the backup.
    {
        let mutate_pool = open_pool(&config).await;
        for statement in [
            "DELETE FROM bot_surface_snapshots",
            "DELETE FROM bot_surfaces",
            "DELETE FROM bot_state",
            "DELETE FROM bot_settings",
            "DELETE FROM bot_commands",
            "DELETE FROM bot_asset_bindings",
            "DELETE FROM bot_asset_key_wraps",
            "DELETE FROM bot_assets",
            "DELETE FROM bot_operator_queue",
            "DELETE FROM bot_timers",
            "UPDATE bot_capsules SET name = 'Corrupted'",
        ] {
            sqlx::query(statement).execute(&mutate_pool).await.unwrap();
        }
        mutate_pool.close().await;
    }

    restore_backup(
        config.as_ref(),
        RestoreOptions {
            from: backup.path,
            confirm: true,
        },
    )
    .await
    .unwrap();

    let verify_pool = open_pool(&config).await;
    let state_ciphertext: Vec<u8> = sqlx::query_scalar(
        "SELECT value_ciphertext FROM bot_state WHERE bot_id = ? AND key = 'state-secret'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&verify_pool)
    .await
    .unwrap();
    assert_eq!(state_ciphertext, STATE_CIPHERTEXT);

    let (setting_client, setting_bot): (String, String) = sqlx::query_as(
        "SELECT value_encrypted_client, value_encrypted_bot FROM bot_settings WHERE id = 'bset_backup'",
    )
    .fetch_one(&verify_pool)
    .await
    .unwrap();
    assert_eq!(setting_client, SETTING_CLIENT);
    assert_eq!(setting_bot, SETTING_BOT);

    let surface_ciphertext: Vec<u8> = sqlx::query_scalar(
        "SELECT ciphertext FROM bot_surface_snapshots WHERE bot_id = ? AND surface_id = 'main'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&verify_pool)
    .await
    .unwrap();
    assert_eq!(surface_ciphertext, SURFACE_CIPHERTEXT);

    let command_ciphertext: Vec<u8> =
        sqlx::query_scalar("SELECT ciphertext FROM bot_commands WHERE id = 'cmd_backup'")
            .fetch_one(&verify_pool)
            .await
            .unwrap();
    assert_eq!(command_ciphertext, COMMAND_CIPHERTEXT);

    let asset_ciphertext: Vec<u8> =
        sqlx::query_scalar("SELECT ciphertext FROM bot_assets WHERE id = 'asset_backup'")
            .fetch_one(&verify_pool)
            .await
            .unwrap();
    assert_eq!(asset_ciphertext, ASSET_CIPHERTEXT);
    let asset_binding: (String, String) = sqlx::query_as(
        "SELECT scope_kind, scope_key FROM bot_asset_bindings WHERE slot_id = 'slot.cover'",
    )
    .fetch_one(&verify_pool)
    .await
    .unwrap();
    assert_eq!(asset_binding, ("room".to_string(), room_id.clone()));
    let queue_rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM bot_operator_queue WHERE id = 'opq_backup'")
            .fetch_one(&verify_pool)
            .await
            .unwrap();
    assert_eq!(queue_rows, 1);
    let timer_rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM bot_timers WHERE id = 'tmr_backup'")
            .fetch_one(&verify_pool)
            .await
            .unwrap();
    assert_eq!(timer_rows, 1);

    let (capsule_name, capsule_status): (String, String) =
        sqlx::query_as("SELECT name, status FROM bot_capsules WHERE id = ?")
            .bind(&bot.capsule_id)
            .fetch_one(&verify_pool)
            .await
            .unwrap();
    assert_eq!(capsule_name, "Backup Bot");
    assert_eq!(capsule_status, "active");
    let stored_command_pub: String = sqlx::query_scalar(
        "SELECT bot_command_pubkey FROM bot_key_bundles WHERE bot_id = ? AND active = 1",
    )
    .bind(&bot.bot_id)
    .fetch_one(&verify_pool)
    .await
    .unwrap();
    assert_eq!(stored_command_pub, bot.keys.command_pub);
    let grant_status: String =
        sqlx::query_scalar("SELECT status FROM room_bot_grants WHERE room_id = ? AND bot_id = ?")
            .bind(&room_id)
            .bind(&bot.bot_id)
            .fetch_one(&verify_pool)
            .await
            .unwrap();
    assert_eq!(grant_status, "active");
    let scope_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM room_bot_scopes s JOIN room_bot_grants g ON g.id = s.grant_id WHERE g.room_id = ? AND g.bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot.bot_id)
    .fetch_one(&verify_pool)
    .await
    .unwrap();
    assert_eq!(scope_count, 3);
    verify_pool.close().await;

    // The runtime keystore stays outside the server backup by design.
    assert_eq!(
        tokio::fs::read(&runtime_keystore).await.unwrap(),
        RUNTIME_KEYSTORE_SENTINEL
    );
}
