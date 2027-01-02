use sha2::{Digest, Sha384};
use tempfile::TempDir;
use tokio::sync::Mutex;

static TEST_MUTEX: Mutex<()> = Mutex::const_new(());

const KNOWN_MIGRATIONS: [&str; 23] = [
    "0001_v2_schema.sql",
    "0002_room_transfers.sql",
    "0003_kt_rotation.sql",
    "0004_device_links.sql",
    "0005_passkeys.sql",
    "0006_passkey_stepups.sql",
    "0007_call_mode.sql",
    "0008_user_avatar.sql",
    "0009_call_push.sql",
    "0010_notification_previews.sql",
    "0011_cleanup_stale_pending_adds.sql",
    "0012_pending_remove_client.sql",
    "0013_bot_platform.sql",
    "0014_bot_platform_m1.sql",
    "0015_bot_review_fixes.sql",
    "0016_message_idempotency.sql",
    "0017_bot_runtime_failures.sql",
    "0018_mls_repair_and_cleanup.sql",
    "0019_notification_previews_account.sql",
    "0020_bot_declined_capabilities.sql",
    "0021_dedupe_web_push_subscriptions.sql",
    "0022_bot_mls_cleanup.sql",
    "0023_bot_mls_targets.sql",
];

fn migration_file_count() -> i64 {
    std::fs::read_dir("migrations")
        .expect("read_dir migrations failed")
        .filter_map(|e| e.ok())
        .count() as i64
}

#[tokio::test]
async fn test_migration_files_are_the_known_set() {
    let mut filenames: Vec<String> = std::fs::read_dir("migrations")
        .expect("read_dir migrations failed")
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().into_string().unwrap())
        .collect();
    filenames.sort();

    assert_eq!(
        filenames, KNOWN_MIGRATIONS,
        "Unexpected migration set in server/migrations/"
    );
}

#[test]
fn test_initial_migration_is_checksum_compatible_with_deployed_instances() {
    let bytes = std::fs::read("migrations/0001_v2_schema.sql").unwrap();
    let digest = hex::encode(Sha384::digest(&bytes));
    assert_eq!(
        digest,
        "f194b2b772daa942d15c6e014ca02112d4a3ae3370f0e66fd3797740456acd0487a1de7dd93a51cb6f0da2735d471127",
        "0001_v2_schema.sql is immutable: existing databases validate its checksum"
    );
}

#[tokio::test]
async fn test_clean_migration_run_and_idempotency() {
    let _guard = TEST_MUTEX.lock().await;
    let tmp_dir = TempDir::new().unwrap();
    let db_path = tmp_dir.path().join("app.db").to_str().unwrap().to_string();

    std::env::set_var("APP_ENV", "development");
    std::env::set_var("DB_PATH", &db_path);
    std::env::set_var("MODEL_HOSTING_ENABLED", "false");

    // 1. Clean run
    let config = server::Config::from_env().unwrap();
    let pool = server::db::init_pool(&config).await.unwrap();

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        count,
        migration_file_count(),
        "Expected one tracking row per migration file in _sqlx_migrations"
    );

    // 2. Idempotency test
    let res = server::cli::run_migrate().await;
    assert!(res.is_ok(), "Second migration run failed: {:?}", res);
}

#[tokio::test]
async fn test_foreign_keys_enforced() {
    let _guard = TEST_MUTEX.lock().await;
    let tmp_dir = TempDir::new().unwrap();
    let db_path = tmp_dir.path().join("app.db").to_str().unwrap().to_string();

    std::env::set_var("APP_ENV", "development");
    std::env::set_var("DB_PATH", &db_path);
    std::env::set_var("MODEL_HOSTING_ENABLED", "false");

    let config = server::Config::from_env().unwrap();
    let pool = server::db::init_pool(&config).await.unwrap();

    let fk_enabled: i64 = sqlx::query_scalar("PRAGMA foreign_keys;")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(fk_enabled, 1, "Foreign keys PRAGMA should be ON");

    // Inserting a room for non-existent owner_id must fail under FK constraint
    let res = sqlx::query("INSERT INTO rooms (id, owner_id) VALUES ('r_test', 'u_nonexistent')")
        .execute(&pool)
        .await;
    assert!(
        res.is_err(),
        "Expected foreign key constraint failure for non-existent user_id"
    );
}

#[tokio::test]
async fn test_role_seed_integrity() {
    let _guard = TEST_MUTEX.lock().await;
    let tmp_dir = TempDir::new().unwrap();
    let db_path = tmp_dir.path().join("app.db").to_str().unwrap().to_string();

    std::env::set_var("APP_ENV", "development");
    std::env::set_var("DB_PATH", &db_path);
    std::env::set_var("MODEL_HOSTING_ENABLED", "false");

    let config = server::Config::from_env().unwrap();
    let pool = server::db::init_pool(&config).await.unwrap();

    let roles = server::roles::list_roles(&pool).await.unwrap();
    assert_eq!(roles.len(), 4, "Expected 4 default roles seeded");

    let role_names: Vec<String> = roles.into_iter().map(|r| r.name).collect();
    assert!(role_names.contains(&"owner".to_string()));
    assert!(role_names.contains(&"admin".to_string()));
    assert!(role_names.contains(&"inviter".to_string()));
    assert!(role_names.contains(&"member".to_string()));
}

#[tokio::test]
async fn test_target_v2_schema_structural_matches_expectation() {
    let _guard = TEST_MUTEX.lock().await;
    let tmp_dir = TempDir::new().unwrap();
    let db_path = tmp_dir.path().join("app.db").to_str().unwrap().to_string();

    std::env::set_var("APP_ENV", "development");
    std::env::set_var("DB_PATH", &db_path);
    std::env::set_var("MODEL_HOSTING_ENABLED", "false");

    let config = server::Config::from_env().unwrap();
    let pool = server::db::init_pool(&config).await.unwrap();

    let rows: Vec<(String, String, String, i64, Option<String>, i64)> = sqlx::query_as(
        r#"
        SELECT
            m.tbl_name,
            p.name,
            p.type,
            p."notnull",
            p.dflt_value,
            p.pk
        FROM sqlite_master m
        JOIN pragma_table_info(m.name) p
        WHERE m.type = 'table' AND m.name != '_sqlx_migrations'
        ORDER BY m.tbl_name, p.name;
        "#,
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    let current_dump = rows
        .into_iter()
        .map(|(tbl, col, typ, nn, dflt, pk)| {
            format!(
                "{}|{}|{}|{}|{}|{}",
                tbl,
                col,
                typ,
                nn,
                dflt.unwrap_or_default(),
                pk
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    let target_tables = [
        "users",
        "user_seq",
        "roles",
        "user_roles",
        "devices",
        "device_names",
        "sessions",
        "server_invites",
        "rooms",
        "room_members",
        "room_invites",
        "room_epochs",
        "room_messages",
        "reactions",
        "key_packages",
        "welcomes",
        "pending_mls_removes",
        "pending_mls_adds",
        "attachments",
        "read_state",
        "user_preferences",
        "starred_items",
        "recovery_codes",
        "key_transparency_log",
        "key_transparency_snapshots",
        "call_sessions",
        "room_sessions",
        "push_subscriptions",
        "server_config",
        "instance_limits",
        "audit_log",
        "rate_limits",
        "oprf_audit",
    ];

    for tbl in target_tables {
        assert!(
            current_dump.contains(tbl),
            "Expected table {} in target V2 schema",
            tbl
        );
    }

    for tbl in [
        "bot_capsules",
        "bot_capsule_versions",
        "bot_identities",
        "bot_key_bundles",
        "bot_credentials",
        "runtime_enrollments",
        "runtime_assignments",
        "runtime_jobs",
        "room_bot_grants",
        "room_bot_scopes",
        "bot_settings",
        "bot_commands",
        "bot_events",
        "bot_event_cursors",
        "bot_state",
        "bot_state_migrations",
        "bot_timers",
        "bot_surfaces",
        "bot_surface_snapshots",
        "bot_assets",
        "bot_asset_key_wraps",
        "bot_asset_bindings",
        "bot_operator_bindings",
        "bot_operator_queue",
        "bot_user_messages",
        "bot_webhooks",
        "bot_webhook_replays",
        "bot_pending_acks",
        "bot_ledger_entries",
        "bot_activity_metadata",
        "user_encryption_keys",
        "room_publisher_keys",
        "bot_sync_events",
        "bot_drafts",
        "bot_webhook_events",
        "bot_mls_triggers",
        "bot_user_preferences",
        "bot_llm_usage",
        "bot_kill_switch",
        "bot_audit_records",
    ] {
        assert!(
            current_dump.contains(&format!("{tbl}|")),
            "Expected bot platform table {tbl}"
        );
    }
    for removed in ["bot_accounts", "room_bots", "bot_operator_queue_legacy"] {
        assert!(
            !current_dump.contains(&format!("{removed}|")),
            "Legacy bot table {removed} must remain removed"
        );
    }

    // Regression test: assert server_config exists and instance_config does NOT exist
    let config_tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('server_config', 'instance_config')"
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(config_tables, vec!["server_config".to_string()]);

    // Verify key columns exist
    assert!(current_dump.contains("users|username_token|TEXT|1||0"));
    assert!(current_dump.contains("rooms|metadata|TEXT|0||0"));
    assert!(current_dump.contains("starred_items|user_seq|INTEGER|1||0"));
    assert!(current_dump.contains("user_preferences|value_encrypted|TEXT|1||0"));
    assert!(!current_dump.contains("user_preferences|value_json|"));
    assert!(current_dump.contains("room_sessions|session_type|TEXT|1||0"));
    assert!(current_dump.contains("call_sessions|mode|TEXT|1|'voice'|0"));
    assert!(
        !current_dump.contains("bot_key_bundles|bot_mls_identity_pubkey|"),
        "Legacy bot MLS identity column must be removed"
    );
    assert!(
        current_dump.contains("bot_mls_memberships|room_id|TEXT|1|"),
        "Bot MLS membership state table must exist"
    );
    assert!(
        current_dump.contains("pending_mls_adds|target_bot_id|TEXT|0|"),
        "pending_mls_adds must carry nullable bot target"
    );
    assert!(
        current_dump.contains("welcomes|recipient_bot_id|TEXT|0|"),
        "welcomes must carry nullable bot recipient"
    );
}
