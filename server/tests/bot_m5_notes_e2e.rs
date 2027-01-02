mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bobtail_engine::config::EngineConfig;
use bot_proto::crypto::{open_json, seal_json, COMMAND_INFO, USER_MESSAGE_INFO};
use bot_runtime::config::RuntimeConfig;
use bot_runtime::engine::RuntimeEngine;
use bot_runtime::server_api::RuntimeJob;
use common::bot_helpers::*;
use serde_json::{json, Value};
use sqlx::Row;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

async fn invoke_notes_command(
    app: &axum::Router,
    engine: &mut RuntimeEngine,
    owner_token: &str,
    room_id: &str,
    bot_id: &str,
    bot_command_pubkey: &str,
    user_secret: &x25519_dalek::StaticSecret,
    action: &str,
    args: Value,
    request_id: &str,
) -> Value {
    let payload = json!({ "action": action, "args": args });
    let envelope = seal_json(bot_command_pubkey, COMMAND_INFO, &payload).unwrap();
    let ciphertext = b64(&serde_json::to_vec(&envelope).unwrap());
    let (status, cmd) = request_json(
        app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands"),
        Some(owner_token),
        Some(json!({
            "bot_id": bot_id,
            "ciphertext": ciphertext,
            "request_id": request_id,
            "action": action
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{cmd}");
    let command_id = cmd["command_id"].as_str().unwrap().to_string();
    let processed = engine.sync_bot_events(bot_id).await.unwrap();
    assert!(processed >= 1, "runtime processed {processed} events");
    let (status, fetched) = request_json(
        app,
        Method::GET,
        &format!("/api/v1/users/me/commands/{command_id}"),
        Some(owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{fetched}");
    assert_eq!(fetched["state"], "completed", "{fetched}");
    let envelope: bot_proto::crypto::SealedEnvelope = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(fetched["result_ciphertext"].as_str().unwrap())
            .unwrap(),
    )
    .unwrap();
    open_json(user_secret, USER_MESSAGE_INFO, &envelope).unwrap()
}

#[tokio::test]
async fn notes_build_deploy_save_recall_and_not_found_e2e() {
    let engine_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let engine_addr = engine_listener.local_addr().unwrap();
    let mut engine_cfg = EngineConfig::test_default();
    engine_cfg.service_token = Some("engine-secret".into());
    let engine_app = bobtail_engine::router(engine_cfg);
    tokio::spawn(async move {
        let _ = axum::serve(engine_listener, engine_app).await;
    });
    let engine_url = format!("http://{engine_addr}");

    let (app, pool) = {
        let engine_url = engine_url.clone();
        let (app, pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
            cfg.bot.bots_enabled = true;
            cfg.bot.capsules_enabled = true;
            cfg.bot.runtime_enrollment_token = Some("test-runtime-token".into());
            cfg.bot.engine_available = true;
            cfg.bot.engine_url = Some(engine_url.clone());
            cfg.bot.engine_service_token = Some("engine-secret".into());
        })
        .await;
        (app, pool)
    };
    let server_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server_addr = server_listener.local_addr().unwrap();
    let server_app = app.clone();
    tokio::spawn(async move {
        let _ = axum::serve(server_listener, server_app).await;
    });

    let (_owner_id, owner_token) = register_and_login(&app, "botnotese2eowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let user_secret = x25519_dalek::StaticSecret::from([23u8; 32]);
    let user_pub = b64(x25519_dalek::PublicKey::from(&user_secret).as_bytes());
    let (status, _) = request_json(
        &app,
        Method::PUT,
        "/api/v1/users/me/encryption-key",
        Some(&owner_token),
        Some(json!({ "encryption_pubkey": user_pub })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, matched) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({ "intent": "save a note for standup", "locale": "en-US" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{matched}");
    assert_eq!(matched["kind"], "match");
    assert_eq!(matched["recipeId"], "notes");
    let (status, composed) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/compose",
        Some(&owner_token),
        Some(json!({ "intent": "save a note for standup", "recipeId": "notes" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(composed["recipeId"], "notes");
    let draft_id = composed["draftId"].as_str().unwrap().to_string();
    let (status, preview) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/preview",
        Some(&owner_token),
        Some(json!({ "draft_id": draft_id, "locale": "en-US" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");

    let dir = tempfile::tempdir().unwrap();
    let mut engine = RuntimeEngine::from_config(RuntimeConfig {
        server_url: format!("http://{server_addr}"),
        runtime_id: Some("rt_notes_e2e".into()),
        enrollment_token: Some("test-runtime-token".into()),
        master_key: [37u8; 32],
        keystore_path: dir.path().join("runtime.enc"),
        poll_interval_ms: 50,
        heartbeat_interval_ms: 15000,
        max_steps_per_event: 1000,
        max_nodes: 200,
        max_depth: 20,
        mls_content_enabled: false,
    })
    .unwrap();
    engine.ensure_enrolled().await.unwrap();

    let (status, deployed) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({
            "name": "Notes",
            "handle": "notes",
            "draft_id": draft_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();
    let row = sqlx::query(
        "SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let payload: Value = serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: row.get("id"),
            kind: "runtime.provision_bot".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: None,
            payload,
        })
        .await
        .unwrap();
    let bot_pub = engine
        .keystore
        .data()
        .bots
        .get(&bot_id)
        .unwrap()
        .keys()
        .unwrap()
        .public_keys()
        .command_pubkey;

    let (status, compiled) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/compile",
        Some(&owner_token),
        Some(json!({
            "recipeId": "notes",
            "capsuleId": capsule_id,
            "handle": "notes",
            "name": "Notes"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["kind"], "compiled", "{compiled}");
    let manifest = compiled["manifest"].clone();
    let (status, version_resp) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions"),
        Some(&owner_token),
        Some(manifest),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{version_resp}");
    let (status, activated) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions/1.0.0/activate"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    let act_row = sqlx::query(
        "SELECT id, capsule_version_id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.activate_capsule_version' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let act_payload: Value =
        serde_json::from_str(&act_row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: act_row.get("id"),
            kind: "runtime.activate_capsule_version".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: act_row.get("capsule_version_id"),
            payload: act_payload,
        })
        .await
        .unwrap();

    grant_all(
        &app,
        &owner_token,
        &room_id,
        &capsule_id,
        &["read_commands", "manage_state"],
    )
    .await;

    let saved = invoke_notes_command(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &bot_pub,
        &user_secret,
        "save",
        json!({"name": "deploy-url", "value": "https://deploy.example.com"}),
        "notes-save-1",
    )
    .await;
    assert_eq!(saved["body"], "Saved \"deploy-url\" to the room notes.");

    let recalled = invoke_notes_command(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &bot_pub,
        &user_secret,
        "recall",
        json!({"name": "deploy-url"}),
        "notes-recall-1",
    )
    .await;
    assert_eq!(recalled["body"], "deploy-url = https://deploy.example.com");

    let missing = invoke_notes_command(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &bot_pub,
        &user_secret,
        "recall",
        json!({"name": "missing"}),
        "notes-recall-missing",
    )
    .await;
    assert_eq!(
        missing["body"],
        "No note named \"missing\" was saved in this room."
    );

    let state_row = sqlx::query(
        "SELECT scope_kind, scope_key, namespace, key, value_ciphertext FROM bot_state WHERE bot_id = ? AND namespace = 'notes'",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(state_row.get::<String, _>("scope_kind"), "room");
    assert_eq!(state_row.get::<String, _>("scope_key"), room_id);
    assert_eq!(state_row.get::<String, _>("key"), "note:deploy-url");
    let ciphertext: Vec<u8> = state_row.get("value_ciphertext");
    assert!(!String::from_utf8_lossy(&ciphertext).contains("deploy.example.com"));
}
