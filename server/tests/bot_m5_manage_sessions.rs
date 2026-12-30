mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};
use std::io::Write;
use tempfile::NamedTempFile;

#[tokio::test]
async fn bot_manage_session_routes_lifecycle_and_emit_session_events() {
    let mut types_file = NamedTempFile::new().unwrap();
    types_file
        .write_all(
            br#"
[[session_type]]
type = "voice"
extension_id = "core.hangouts"
max_participants = 4
max_per_room = 3
"#,
        )
        .unwrap();
    let types_path = types_file.path().to_str().unwrap().to_string();

    let (app, pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.sessions_enabled = true;
        cfg.session_types_config_path = types_path.clone();
        cfg.bot.max_asset_bytes = 1_000_000;
        cfg.bot.max_state_bytes_per_bot = 100_000;
        cfg.bot.max_state_keys_per_bot = 100;
        cfg.bot.max_timers_per_bot = 20;
    })
    .await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botsessionowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Session Bot",
        BotKeys::generate(120),
        &["read_commands", "manage_sessions"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "manage_sessions"],
    )
    .await;

    let list_uri = format!("/api/v1/bots/me/rooms/{room_id}/sessions");
    let create_uri = format!("/api/v1/bots/me/rooms/{room_id}/sessions");

    let (status, empty) =
        request_json(&app, Method::GET, &list_uri, Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{empty}");
    assert_eq!(empty["sessions"].as_array().unwrap().len(), 0);

    let (status, created) = request_json(
        &app,
        Method::POST,
        &create_uri,
        Some(&bot.bot_token),
        Some(json!({
            "extension_id": "core.hangouts",
            "session_type": "voice",
            "max_participants": 4
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let session_id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created["session_type"], "voice");
    assert_eq!(created["extension_id"], "core.hangouts");

    sqlx::query(
        "INSERT INTO bot_state (bot_id, scope_kind, scope_key, namespace, key, value_ciphertext, record_version, schema_version) VALUES (?, 'session', ?, 'ns', 'session-state', X'01', 1, 1)",
    )
    .bind(&bot.bot_id)
    .bind(&session_id)
    .execute(&pool)
    .await
    .unwrap();

    let (status, listed) =
        request_json(&app, Method::GET, &list_uri, Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(listed["sessions"][0]["id"], session_id);

    let (status, joined) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}/join"),
        Some(&bot.bot_token),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{joined}");
    assert_eq!(joined["roster"][0]["user_id"], bot.bot_id);
    assert_eq!(joined["roster"][0]["client_ids"][0], "bot");

    let (status, listed) =
        request_json(&app, Method::GET, &list_uri, Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    assert_eq!(listed["sessions"][0]["participant_count"], 1);

    let (status, left) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}/leave"),
        Some(&bot.bot_token),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{left}");

    let (status, listed) =
        request_json(&app, Method::GET, &list_uri, Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    assert_eq!(listed["sessions"][0]["participant_count"], 0);

    let (status, closed) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{closed}");

    let (status, listed) =
        request_json(&app, Method::GET, &list_uri, Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 0);
    let state_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_state WHERE bot_id = ? AND scope_kind = 'session' AND scope_key = ?",
    )
    .bind(&bot.bot_id)
    .bind(&session_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(state_count, 0);

    // Session events are durable signed bot events with lifecycle payloads.
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT envelope_json FROM bot_events WHERE bot_id = ? AND event_type = 'bot.session_event' ORDER BY seq ASC",
    )
    .bind(&bot.bot_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    let mut events = Vec::new();
    for raw in rows {
        let envelope: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(envelope["context"]["sessionId"], session_id);
        events.push(envelope["payload"]["event"].as_str().unwrap().to_string());
    }
    for expected in [
        "created",
        "started",
        "participant_joined",
        "participant_left",
        "ended",
    ] {
        assert!(
            events.iter().any(|e| e == expected),
            "missing {expected}: {events:?}"
        );
    }

    // Removing manage_sessions denies the bot-session API.
    let (status, patched) = request_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "scopes": ["read_commands"] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{patched}");
    let (status, denied) =
        request_json(&app, Method::GET, &list_uri, Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");
    let _ = owner_id;
}

#[tokio::test]
async fn user_session_lifecycle_and_surface_updates_dispatch_bot_session_events() {
    let mut types_file = NamedTempFile::new().unwrap();
    types_file
        .write_all(
            br#"
[[session_type]]
type = "voice"
extension_id = "core.hangouts"
max_participants = 4
max_per_room = 3
"#,
        )
        .unwrap();
    let types_path = types_file.path().to_str().unwrap().to_string();
    let (app, pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.sessions_enabled = true;
        cfg.session_types_config_path = types_path.clone();
    })
    .await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) =
        register_and_login(&app, "botsessionuserevent").await;
    let client_id = "client_botsessionuserevent_123456";
    let (status, kp) = request_json(
        &app,
        Method::POST,
        "/api/v1/keypackages",
        Some(&owner_token),
        Some(json!({
            "packages": [{
                "client_id": client_id,
                "cipher_suite": 1,
                "key_package_data": "dGVzdF9rZXlfcGFja2FnZQ=="
            }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{kp}");
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Session Event Bot",
        BotKeys::generate(140),
        &["read_commands", "manage_sessions", "manage_surfaces"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "manage_sessions", "manage_surfaces"],
    )
    .await;

    let (status, created) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/sessions"),
        Some(&owner_token),
        Some(json!({
            "extension_id": "core.hangouts",
            "session_type": "voice"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let session_id = created["id"].as_str().unwrap().to_string();

    let (status, joined) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/sessions/{session_id}/join"),
        Some(&owner_token),
        Some(json!({ "client_id": client_id })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{joined}");
    assert_eq!(joined["roster"][0]["user_id"], owner_id);

    let (status, surface) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/surfaces/session-main/state",
        Some(&bot.bot_token),
        Some(json!({
            "scope_kind": "session",
            "room_id": room_id,
            "session_id": session_id,
            "sequence": 1,
            "shared_ciphertext": "eA"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{surface}");

    let (status, left) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/sessions/{session_id}/leave"),
        Some(&owner_token),
        Some(json!({ "client_id": client_id })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{left}");

    let (status, deleted) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_id}/sessions/{session_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{deleted}");

    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT envelope_json FROM bot_events WHERE bot_id = ? AND event_type = 'bot.session_event' ORDER BY seq ASC",
    )
    .bind(&bot.bot_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert!(rows.len() >= 6, "{rows:?}");
    let mut events = Vec::new();
    let mut surface_actor = String::new();
    for raw in rows {
        let envelope: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(envelope["context"]["sessionId"], session_id);
        let event = envelope["payload"]["event"].as_str().unwrap().to_string();
        if event == "surface_event" {
            surface_actor = envelope["context"]["actor"]["kind"]
                .as_str()
                .unwrap()
                .to_string();
            assert_eq!(envelope["payload"]["surfaceId"], "session-main");
        } else {
            assert_eq!(envelope["context"]["actor"]["kind"], "user");
            assert_eq!(envelope["context"]["actor"]["id"], owner_id);
        }
        events.push(event);
    }
    for expected in [
        "created",
        "started",
        "participant_joined",
        "surface_event",
        "participant_left",
        "ended",
    ] {
        assert!(events.iter().any(|e| e == expected), "missing {expected}: {events:?}");
    }
    assert_eq!(surface_actor, "bot");
}
