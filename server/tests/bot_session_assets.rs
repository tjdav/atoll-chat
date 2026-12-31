mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::{json, Value};
use std::io::Write;
use tempfile::NamedTempFile;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn session_asset_body(room_id: &str, session_id: &str) -> Value {
    json!({
        "scope_kind": "session",
        "scope_key": session_id,
        "mime_type": "image/png",
        "size_bytes": 12,
        "ciphertext": b64(b"session-blob"),
        "key_wraps": [{
            "recipient_kind": "room-epoch",
            "recipient_id": room_id,
            "epoch": 0,
            "wrapped_key": "wrap-room-0"
        }]
    })
}

#[tokio::test]
async fn session_assets_use_session_room_authorization_and_participation() {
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
    let (owner_id, owner_token) = register_and_login(&app, "botsessionassetowner").await;
    let (member_id, member_token) =
        register_extra_user(&app, &pool, "botsessionassetmember").await;
    let (_outsider_id, outsider_token) =
        register_extra_user(&app, &pool, "botsessionassetoutsider").await;
    let room_id = create_room(&app, &owner_token).await;
    sqlx::query("INSERT OR IGNORE INTO room_members (room_id, user_id, role) VALUES (?, ?, 'member')")
        .bind(&room_id)
        .bind(&member_id)
        .execute(&pool)
        .await
        .unwrap();

    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Session Asset Bot",
        BotKeys::generate(90),
        FULL_CAPABILITIES,
        json!([]),
    )
    .await;
    grant_all(&app, &owner_token, &room_id, &bot.capsule_id, FULL_CAPABILITIES).await;

    let mut version_manifest = manifest(&bot.capsule_id, "1.1.0", FULL_CAPABILITIES, json!([]));
    version_manifest["assetSlots"] = json!([{
        "id": "session.art",
        "type": "image",
        "scope": "session",
        "maxBytes": 500000,
        "mimeTypes": ["image/png"]
    }]);
    let (status, version_resp) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/versions", bot.capsule_id),
        Some(&owner_token),
        Some(version_manifest),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{version_resp}");
    let (status, activated) = request_json(
        &app,
        Method::POST,
        &format!(
            "/api/v1/capsules/{}/versions/1.1.0/activate",
            bot.capsule_id
        ),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{activated}");

    let session_id = "sess_asset_1";
    sqlx::query(
        "INSERT INTO room_sessions (id, room_id, extension_id, session_type, created_by) VALUES (?, ?, 'core.hangouts', 'voice', ?)",
    )
    .bind(session_id)
    .bind(&room_id)
    .bind(&owner_id)
    .execute(&pool)
    .await
    .unwrap();

    // Session assets must wrap to the owning room's publisher key.
    let mut bad_wrap = session_asset_body(&room_id, session_id);
    bad_wrap["key_wraps"][0]["recipient_id"] = json!(session_id);
    let (status, rejected) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/assets", bot.capsule_id),
        Some(&owner_token),
        Some(bad_wrap),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{rejected}");
    assert_eq!(rejected["error"], "asset_wrap_scope_mismatch");

    let (status, asset) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/assets", bot.capsule_id),
        Some(&owner_token),
        Some(session_asset_body(&room_id, session_id)),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{asset}");
    let asset_id = asset["id"].as_str().unwrap().to_string();

    let (status, bound) = request_json(
        &app,
        Method::PUT,
        &format!(
            "/api/v1/capsules/{}/versions/1.1.0/assets/session.art",
            bot.capsule_id
        ),
        Some(&owner_token),
        Some(json!({
            "scope_kind": "session",
            "scope_key": session_id,
            "asset_id": asset_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{bound}");
    assert_eq!(bound["scopeKind"], "session");

    // Non-members and members who are not session participants cannot fetch.
    let (status, outsider_denied) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/capsules/{}/assets/{asset_id}", bot.capsule_id),
        Some(&outsider_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{outsider_denied}");
    let (status, not_joined) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/capsules/{}/assets/{asset_id}", bot.capsule_id),
        Some(&member_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{not_joined}");

    let (status, joined) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/sessions/{session_id}/join"),
        Some(&member_token),
        Some(json!({ "client_id": "client_botsessionassetmember_123456" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{joined}");
    let (status, fetched) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/capsules/{}/assets/{asset_id}", bot.capsule_id),
        Some(&member_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{fetched}");
    assert_eq!(fetched["ciphertext"], b64(b"session-blob"));

    // Ordinary members still cannot manage session assets.
    let (status, member_upload_denied) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/assets", bot.capsule_id),
        Some(&member_token),
        Some(session_asset_body(&room_id, session_id)),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{member_upload_denied}");
    let (status, member_bind_denied) = request_json(
        &app,
        Method::PUT,
        &format!(
            "/api/v1/capsules/{}/versions/1.1.0/assets/session.art",
            bot.capsule_id
        ),
        Some(&member_token),
        Some(json!({
            "scope_kind": "session",
            "scope_key": session_id,
            "asset_id": asset_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{member_bind_denied}");

    // Room admins can upload, bind and rewrap session assets.
    sqlx::query("UPDATE room_members SET role = 'admin' WHERE room_id = ? AND user_id = ?")
        .bind(&room_id)
        .bind(&member_id)
        .execute(&pool)
        .await
        .unwrap();
    let (status, member_asset) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/assets", bot.capsule_id),
        Some(&member_token),
        Some(session_asset_body(&room_id, session_id)),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{member_asset}");
    let member_asset_id = member_asset["id"].as_str().unwrap().to_string();
    let (status, member_bound) = request_json(
        &app,
        Method::PUT,
        &format!(
            "/api/v1/capsules/{}/versions/1.1.0/assets/session.art",
            bot.capsule_id
        ),
        Some(&member_token),
        Some(json!({
            "scope_kind": "session",
            "scope_key": session_id,
            "asset_id": member_asset_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{member_bound}");
    let (status, rewrapped) = request_json(
        &app,
        Method::POST,
        &format!(
            "/api/v1/capsules/{}/assets/{asset_id}/wraps",
            bot.capsule_id
        ),
        Some(&member_token),
        Some(json!({
            "recipient_kind": "room-epoch",
            "recipient_id": room_id,
            "epoch": 1,
            "wrapped_key": "wrap-room-1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rewrapped}");
    let (status, mismatched_wrap) = request_json(
        &app,
        Method::POST,
        &format!(
            "/api/v1/capsules/{}/assets/{asset_id}/wraps",
            bot.capsule_id
        ),
        Some(&member_token),
        Some(json!({
            "recipient_kind": "room-epoch",
            "recipient_id": session_id,
            "epoch": 2,
            "wrapped_key": "wrap-session"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{mismatched_wrap}");
    assert_eq!(mismatched_wrap["error"], "asset_wrap_scope_mismatch");
}
