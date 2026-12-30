mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::json;
use sqlx::SqlitePool;

struct SeedCtx<'a> {
    pool: &'a SqlitePool,
    bot_id: &'a str,
    capsule_id: &'a str,
    version_id: &'a str,
    owner_id: &'a str,
}

async fn state_exists(pool: &SqlitePool, bot_id: &str, key: &str) -> bool {
    sqlx::query_scalar::<_, i64>(
        "SELECT EXISTS(SELECT 1 FROM bot_state WHERE bot_id = ? AND key = ?)",
    )
    .bind(bot_id)
    .bind(key)
    .fetch_one(pool)
    .await
    .unwrap()
        == 1
}

async fn state_scope_key(pool: &SqlitePool, bot_id: &str, key: &str) -> Option<(String, String)> {
    sqlx::query_as::<_, (String, String)>(
        "SELECT scope_kind, scope_key FROM bot_state WHERE bot_id = ? AND key = ?",
    )
    .bind(bot_id)
    .bind(key)
    .fetch_optional(pool)
    .await
    .unwrap()
}

async fn row_exists(pool: &SqlitePool, sql: &str, id: &str) -> bool {
    sqlx::query_scalar::<_, i64>(sql)
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
        == 1
}

async fn seed_state(ctx: &SeedCtx<'_>, scope_kind: &str, scope_key: &str, label: &str) {
    sqlx::query(
        "INSERT INTO bot_state (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext, record_version, schema_version) VALUES (?, ?, ?, 'ns', ?, X'01', 1, 1)",
    )
    .bind(ctx.bot_id)
    .bind(scope_kind)
    .bind(scope_key)
    .bind(label)
    .execute(ctx.pool)
    .await
    .unwrap();
}

async fn seed_timer(ctx: &SeedCtx<'_>, scope_kind: &str, scope_key: &str, label: &str) {
    sqlx::query(
        "INSERT INTO bot_timers (id, bot_id, kind, schedule_when, scope_kind, scope_key, catchup, status, next_fire_at) VALUES (?, ?, 'once', '2030-01-01T00:00:00Z', ?, ?, 'skip', 'active', '2030-01-01T00:00:00Z')",
    )
    .bind(format!("tmr_{label}"))
    .bind(ctx.bot_id)
    .bind(scope_kind)
    .bind(scope_key)
    .execute(ctx.pool)
    .await
    .unwrap();
}

async fn seed_setting(ctx: &SeedCtx<'_>, scope_kind: &str, scope_id: &str, label: &str) {
    sqlx::query(
        "INSERT INTO bot_settings (id, bot_id, scope_kind, scope_id, key, is_secret, value_encrypted_client, value_encrypted_bot) VALUES (?, ?, ?, ?, ?, 0, 'client-ct', 'bot-ct')",
    )
    .bind(format!("bset_{label}"))
    .bind(ctx.bot_id)
    .bind(scope_kind)
    .bind(scope_id)
    .bind(label)
    .execute(ctx.pool)
    .await
    .unwrap();
}

async fn seed_surface(
    ctx: &SeedCtx<'_>,
    label: &str,
    scope_kind: &str,
    room_id: Option<&str>,
    session_id: Option<&str>,
    scope_user_id: Option<&str>,
) {
    let surface_id = label;
    sqlx::query(
        "INSERT INTO bot_surfaces (bot_id, surface_id, capsule_id, room_id, session_id, scope_kind, scope_user_id, sequence) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
    )
    .bind(ctx.bot_id)
    .bind(surface_id)
    .bind(ctx.capsule_id)
    .bind(room_id)
    .bind(session_id)
    .bind(scope_kind)
    .bind(scope_user_id)
    .execute(ctx.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_surface_snapshots (bot_id, surface_id, recipient_kind, recipient_user_id, sequence, ciphertext) VALUES (?, ?, 'shared', '', 1, X'01')",
    )
    .bind(ctx.bot_id)
    .bind(surface_id)
    .execute(ctx.pool)
    .await
    .unwrap();
}

async fn surface_exists(pool: &SqlitePool, bot_id: &str, surface_id: &str) -> bool {
    let surface: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM bot_surfaces WHERE bot_id = ? AND surface_id = ?")
            .bind(bot_id)
            .bind(surface_id)
            .fetch_one(pool)
            .await
            .unwrap();
    let snapshot: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_surface_snapshots WHERE bot_id = ? AND surface_id = ?",
    )
    .bind(bot_id)
    .bind(surface_id)
    .fetch_one(pool)
    .await
    .unwrap();
    surface > 0 || snapshot > 0
}

async fn seed_asset(ctx: &SeedCtx<'_>, scope_kind: &str, scope_key: &str, label: &str) -> String {
    let asset_id = format!("asset_{label}");
    sqlx::query(
        "INSERT INTO bot_assets (id, capsule_id, scope_kind, scope_key, uploaded_by, mime_type, size_bytes, ciphertext) VALUES (?, ?, ?, ?, ?, 'image/png', 4, X'01020304')",
    )
    .bind(&asset_id)
    .bind(ctx.capsule_id)
    .bind(scope_kind)
    .bind(scope_key)
    .bind(ctx.owner_id)
    .execute(ctx.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_asset_key_wraps (id, asset_id, recipient_kind, recipient_id, epoch, wrapped_key) VALUES (?, ?, 'room-epoch', 'epoch-0', 0, 'opaque-wrap')",
    )
    .bind(format!("akey_{label}"))
    .bind(&asset_id)
    .execute(ctx.pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO bot_asset_bindings (capsule_version_id, slot_id, scope_kind, scope_key, asset_id, updated_by) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(ctx.version_id)
    .bind(format!("slot_{label}"))
    .bind(scope_kind)
    .bind(scope_key)
    .bind(&asset_id)
    .bind(ctx.owner_id)
    .execute(ctx.pool)
    .await
    .unwrap();
    asset_id
}

async fn seed_queue(ctx: &SeedCtx<'_>, room_id: &str, label: &str) {
    sqlx::query(
        "INSERT INTO bot_operator_queue (id, bot_id, room_id, request_id, payload_wraps_json, status, timeout_policy) VALUES (?, ?, ?, ?, '[]', 'pending', 'never')",
    )
    .bind(format!("opq_{label}"))
    .bind(ctx.bot_id)
    .bind(room_id)
    .bind(format!("req_{label}"))
    .execute(ctx.pool)
    .await
    .unwrap();
}

async fn seed_command(ctx: &SeedCtx<'_>, room_id: &str, label: &str) {
    sqlx::query(
        "INSERT INTO bot_commands (id, bot_id, room_id, sender_user_id, sender_client_id, action, ciphertext) VALUES (?, ?, ?, ?, 'client-seed', 'shake', X'01')",
    )
    .bind(format!("cmd_{label}"))
    .bind(ctx.bot_id)
    .bind(room_id)
    .bind(ctx.owner_id)
    .execute(ctx.pool)
    .await
    .unwrap();
}

async fn insert_session(pool: &SqlitePool, session_id: &str, room_id: &str, owner_id: &str) {
    sqlx::query(
        "INSERT INTO room_sessions (id, room_id, extension_id, session_type, created_by) VALUES (?, ?, 'core.hangouts', 'voice', ?)",
    )
    .bind(session_id)
    .bind(room_id)
    .bind(owner_id)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn room_session_and_user_room_lifecycle_cascades_bot_data() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botcascadeowner").await;
    let (member_leave_id, member_leave_token) =
        register_extra_user(&app, &pool, "botcascadeleave").await;
    let (member_kick_id, _) = register_extra_user(&app, &pool, "botcascadekick").await;

    let room_a = create_room(&app, &owner_token).await;
    let room_b = create_room(&app, &owner_token).await;
    let room_d = create_room(&app, &owner_token).await;

    for (room_id, member_id) in [(&room_a, &member_leave_id), (&room_a, &member_kick_id)] {
        sqlx::query(
            "INSERT OR IGNORE INTO room_members (room_id, user_id, role) VALUES (?, ?, 'member')",
        )
        .bind(room_id)
        .bind(member_id)
        .execute(&pool)
        .await
        .unwrap();
    }

    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Cascade Bot",
        BotKeys::generate(90),
        &[
            "read_commands",
            "manage_state",
            "manage_schedules",
            "manage_surfaces",
        ],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_a,
        &bot.capsule_id,
        &["read_commands", "manage_state"],
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_b,
        &bot.capsule_id,
        &["read_commands", "manage_state"],
    )
    .await;

    let sess_del = "sess_cascade_del";
    let sess_roomdel = "sess_cascade_roomdel";
    let sess_b = "sess_cascade_b";
    let sess_d = "sess_cascade_d";
    insert_session(&pool, sess_del, &room_a, &owner_id).await;
    insert_session(&pool, sess_roomdel, &room_a, &owner_id).await;
    insert_session(&pool, sess_b, &room_b, &owner_id).await;
    insert_session(&pool, sess_d, &room_d, &owner_id).await;

    let ctx = SeedCtx {
        pool: &pool,
        bot_id: &bot.bot_id,
        capsule_id: &bot.capsule_id,
        version_id: &bot.version_id,
        owner_id: &owner_id,
    };

    // Global bot/user-scoped artifacts that must survive room/session cleanup.
    seed_state(&ctx, "bot", "", "state_bot").await;
    seed_state(&ctx, "user", &owner_id, "state_user").await;
    seed_timer(&ctx, "bot", "", "timer_bot").await;
    seed_timer(&ctx, "user", &owner_id, "timer_user").await;
    seed_setting(&ctx, "bot", "", "setting_bot").await;
    seed_setting(&ctx, "user", &owner_id, "setting_user").await;
    seed_surface(
        &ctx,
        "surf_global_user",
        "user",
        None,
        None,
        Some(&owner_id),
    )
    .await;
    let asset_user = seed_asset(&ctx, "user", &owner_id, "asset_user").await;

    // Room A (to be deleted).
    seed_state(&ctx, "room", &room_a, "state_room_a").await;
    seed_timer(&ctx, "room", &room_a, "timer_room_a").await;
    seed_setting(&ctx, "room", &room_a, "setting_room_a").await;
    seed_surface(&ctx, "surf_room_a", "room", Some(&room_a), None, None).await;
    let asset_room_a = seed_asset(&ctx, "room", &room_a, "asset_room_a").await;
    seed_queue(&ctx, &room_a, "queue_room_a").await;
    seed_command(&ctx, &room_a, "cmd_room_a").await;

    seed_state(&ctx, "session", sess_del, "state_sess_del").await;
    seed_timer(&ctx, "session", sess_del, "timer_sess_del").await;
    seed_surface(
        &ctx,
        "surf_sess_del",
        "session",
        Some(&room_a),
        Some(sess_del),
        None,
    )
    .await;
    let asset_sess_del = seed_asset(&ctx, "session", sess_del, "asset_sess_del").await;

    seed_state(&ctx, "session", sess_roomdel, "state_sess_roomdel").await;
    seed_timer(&ctx, "session", sess_roomdel, "timer_sess_roomdel").await;
    seed_surface(
        &ctx,
        "surf_sess_roomdel",
        "session",
        Some(&room_a),
        Some(sess_roomdel),
        None,
    )
    .await;
    let asset_sess_roomdel = seed_asset(&ctx, "session", sess_roomdel, "asset_sess_roomdel").await;

    for (uid, label) in [
        (owner_id.as_str(), "owner_a"),
        (member_leave_id.as_str(), "leave_a"),
        (member_kick_id.as_str(), "kick_a"),
    ] {
        let scope_key = format!("{uid}/{room_a}");
        seed_state(&ctx, "user-room", &scope_key, &format!("state_{label}")).await;
        seed_timer(&ctx, "user-room", &scope_key, &format!("timer_{label}")).await;
    }

    // Room B (must be preserved).
    seed_state(&ctx, "room", &room_b, "state_room_b").await;
    seed_timer(&ctx, "room", &room_b, "timer_room_b").await;
    seed_setting(&ctx, "room", &room_b, "setting_room_b").await;
    seed_surface(&ctx, "surf_room_b", "room", Some(&room_b), None, None).await;
    let asset_room_b = seed_asset(&ctx, "room", &room_b, "asset_room_b").await;
    seed_queue(&ctx, &room_b, "queue_room_b").await;
    seed_command(&ctx, &room_b, "cmd_room_b").await;
    seed_state(&ctx, "session", sess_b, "state_sess_b").await;
    seed_timer(&ctx, "session", sess_b, "timer_sess_b").await;
    seed_surface(
        &ctx,
        "surf_sess_b",
        "session",
        Some(&room_b),
        Some(sess_b),
        None,
    )
    .await;
    let asset_sess_b = seed_asset(&ctx, "session", sess_b, "asset_sess_b").await;
    seed_state(
        &ctx,
        "user-room",
        &format!("{owner_id}/{room_b}"),
        "state_owner_b",
    )
    .await;
    seed_timer(
        &ctx,
        "user-room",
        &format!("{owner_id}/{room_b}"),
        "timer_owner_b",
    )
    .await;

    // Room D (owner-only leave deletes the room and cascades).
    seed_state(&ctx, "room", &room_d, "state_room_d").await;
    seed_timer(&ctx, "room", &room_d, "timer_room_d").await;
    seed_setting(&ctx, "room", &room_d, "setting_room_d").await;
    seed_surface(&ctx, "surf_room_d", "room", Some(&room_d), None, None).await;
    let asset_room_d = seed_asset(&ctx, "room", &room_d, "asset_room_d").await;
    seed_queue(&ctx, &room_d, "queue_room_d").await;
    seed_state(&ctx, "session", sess_d, "state_sess_d").await;
    seed_timer(&ctx, "session", sess_d, "timer_sess_d").await;
    seed_surface(
        &ctx,
        "surf_sess_d",
        "session",
        Some(&room_d),
        Some(sess_d),
        None,
    )
    .await;
    let asset_sess_d = seed_asset(&ctx, "session", sess_d, "asset_sess_d").await;

    // --- 1. Session deletion removes only session-scoped data ---
    let (status, body) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_a}/sessions/{sess_del}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    assert!(!state_exists(&pool, &bot.bot_id, "state_sess_del").await);
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
            "tmr_timer_sess_del"
        )
        .await
    );
    assert!(!surface_exists(&pool, &bot.bot_id, "surf_sess_del").await);
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_assets WHERE id = ?)",
            &asset_sess_del
        )
        .await
    );
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_asset_key_wraps WHERE asset_id = ?)",
            &asset_sess_del
        )
        .await
    );
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_asset_bindings WHERE asset_id = ?)",
            &asset_sess_del
        )
        .await
    );

    // Neighboring session, room, user-room and global data remain.
    assert!(state_exists(&pool, &bot.bot_id, "state_sess_roomdel").await);
    assert!(state_exists(&pool, &bot.bot_id, "state_room_a").await);
    assert!(state_exists(&pool, &bot.bot_id, "state_owner_a").await);
    assert!(state_exists(&pool, &bot.bot_id, "state_sess_b").await);
    assert!(surface_exists(&pool, &bot.bot_id, "surf_sess_roomdel").await);

    // --- 2. Kick removes kicked user's user-room data only ---
    let (status, body) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_a}/members/{member_kick_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    assert!(!state_exists(&pool, &bot.bot_id, "state_kick_a").await);
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
            "tmr_timer_kick_a"
        )
        .await
    );
    assert!(state_exists(&pool, &bot.bot_id, "state_leave_a").await);
    assert!(state_exists(&pool, &bot.bot_id, "state_owner_a").await);
    assert!(
        row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
            "tmr_timer_leave_a"
        )
        .await
    );

    // --- 3. Leave removes leaving user's user-room data only ---
    let (status, body) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_a}/leave"),
        Some(&member_leave_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["outcome"], "left");

    assert!(!state_exists(&pool, &bot.bot_id, "state_leave_a").await);
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
            "tmr_timer_leave_a"
        )
        .await
    );
    assert!(state_exists(&pool, &bot.bot_id, "state_owner_a").await);
    assert!(
        row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
            "tmr_timer_owner_a"
        )
        .await
    );

    // --- 4. Room deletion cascades room, session, and remaining user-room data ---
    let (status, body) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_a}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    for key in ["state_room_a", "state_sess_roomdel", "state_owner_a"] {
        assert!(
            !state_exists(&pool, &bot.bot_id, key).await,
            "{key} should be deleted"
        );
    }
    for timer in [
        "tmr_timer_room_a",
        "tmr_timer_sess_roomdel",
        "tmr_timer_owner_a",
    ] {
        assert!(
            !row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
                timer
            )
            .await,
            "{timer} should be deleted"
        );
    }
    assert!(!surface_exists(&pool, &bot.bot_id, "surf_room_a").await);
    assert!(!surface_exists(&pool, &bot.bot_id, "surf_sess_roomdel").await);
    for asset in [&asset_room_a, &asset_sess_roomdel] {
        assert!(
            !row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_assets WHERE id = ?)",
                asset
            )
            .await
        );
        assert!(
            !row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_asset_bindings WHERE asset_id = ?)",
                asset
            )
            .await
        );
    }
    let setting_room_a: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM bot_settings WHERE key = 'setting_room_a'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(setting_room_a, 0);
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_operator_queue WHERE id = ?)",
            "opq_queue_room_a"
        )
        .await
    );
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_commands WHERE id = ?)",
            "cmd_cmd_room_a"
        )
        .await
    );
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM room_sessions WHERE id = ?)",
            sess_roomdel
        )
        .await
    );
    let grant_a: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM room_bot_grants WHERE room_id = ?")
        .bind(&room_a)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(grant_a, 0);

    // Room B and global bot/user artifacts remain untouched.
    for key in [
        "state_bot",
        "state_user",
        "state_room_b",
        "state_sess_b",
        "state_owner_b",
    ] {
        assert!(
            state_exists(&pool, &bot.bot_id, key).await,
            "{key} should survive"
        );
    }
    for timer in [
        "tmr_timer_bot",
        "tmr_timer_user",
        "tmr_timer_room_b",
        "tmr_timer_sess_b",
        "tmr_timer_owner_b",
    ] {
        assert!(
            row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
                timer
            )
            .await,
            "{timer} should survive"
        );
    }
    assert!(surface_exists(&pool, &bot.bot_id, "surf_global_user").await);
    assert!(surface_exists(&pool, &bot.bot_id, "surf_room_b").await);
    assert!(surface_exists(&pool, &bot.bot_id, "surf_sess_b").await);
    for asset in [&asset_user, &asset_room_b, &asset_sess_b] {
        assert!(
            row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_assets WHERE id = ?)",
                asset
            )
            .await
        );
        assert!(
            row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_asset_bindings WHERE asset_id = ?)",
                asset
            )
            .await
        );
    }
    let setting_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_settings WHERE bot_id = ? AND key IN ('setting_bot', 'setting_user', 'setting_room_b')",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(setting_count, 3);
    assert!(
        row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_operator_queue WHERE id = ?)",
            "opq_queue_room_b"
        )
        .await
    );
    assert!(
        row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_commands WHERE id = ?)",
            "cmd_cmd_room_b"
        )
        .await
    );
    assert!(
        row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM room_sessions WHERE id = ?)",
            sess_b
        )
        .await
    );
    let grant_b: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM room_bot_grants WHERE room_id = ?")
        .bind(&room_b)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(grant_b, 1);

    // --- 5. Owner leaving the last-member room deletes the room and cascades ---
    let (status, body) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_d}/leave"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["outcome"], "room_deleted");

    for key in ["state_room_d", "state_sess_d"] {
        assert!(
            !state_exists(&pool, &bot.bot_id, key).await,
            "{key} should be deleted"
        );
    }
    for timer in ["tmr_timer_room_d", "tmr_timer_sess_d"] {
        assert!(
            !row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_timers WHERE id = ?)",
                timer
            )
            .await
        );
    }
    assert!(!surface_exists(&pool, &bot.bot_id, "surf_room_d").await);
    assert!(!surface_exists(&pool, &bot.bot_id, "surf_sess_d").await);
    for asset in [&asset_room_d, &asset_sess_d] {
        assert!(
            !row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_assets WHERE id = ?)",
                asset
            )
            .await
        );
        assert!(
            !row_exists(
                &pool,
                "SELECT EXISTS(SELECT 1 FROM bot_asset_bindings WHERE asset_id = ?)",
                asset
            )
            .await
        );
    }
    assert!(
        !row_exists(
            &pool,
            "SELECT EXISTS(SELECT 1 FROM bot_operator_queue WHERE id = ?)",
            "opq_queue_room_d"
        )
        .await
    );
    let setting_room_d: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM bot_settings WHERE key = 'setting_room_d'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(setting_room_d, 0);
    let room_d_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM rooms WHERE id = ?")
        .bind(&room_d)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(room_d_count, 0);

    // Room B/global data still intact, and exact user-room scope key was used.
    assert_eq!(
        state_scope_key(&pool, &bot.bot_id, "state_owner_b").await,
        Some(("user-room".to_string(), format!("{owner_id}/{room_b}")))
    );
    assert!(state_exists(&pool, &bot.bot_id, "state_room_b").await);
    assert!(state_exists(&pool, &bot.bot_id, "state_bot").await);
    assert!(state_exists(&pool, &bot.bot_id, "state_user").await);
}
