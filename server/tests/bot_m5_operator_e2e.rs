mod common;

use axum::http::Method;
use axum::http::StatusCode;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bobtail_engine::config::EngineConfig;
use bot_proto::crypto::{open_json, seal_json, COMMAND_INFO, USER_MESSAGE_INFO};
use bot_runtime::config::RuntimeConfig;
use bot_runtime::crypto::{decrypt_for_operator, OperatorPayloadWrap};
use bot_runtime::engine::RuntimeEngine;
use bot_runtime::server_api::RuntimeJob;
use common::bot_helpers::*;
use serde_json::{json, Value};
use sqlx::Row;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[tokio::test]
async fn echo_operator_match_deploy_queue_respond_and_pinned_continuation_result() {
    // Start reference engine.
    let engine_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let engine_addr = engine_listener.local_addr().unwrap();
    let mut engine_cfg = EngineConfig::test_default();
    engine_cfg.service_token = Some("engine-secret".into());
    let engine_app = bobtail_engine::router(engine_cfg);
    tokio::spawn(async move { let _ = axum::serve(engine_listener, engine_app).await; });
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
        }).await;
        (app, pool)
    };
    let server_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server_addr = server_listener.local_addr().unwrap();
    let server_app = app.clone();
    tokio::spawn(async move { let _ = axum::serve(server_listener, server_app).await; });

    let (owner_id, owner_token) = register_and_login(&app, "botoperatore2eowner").await;
    let (operator_id, operator_token) = register_extra_user(&app, &pool, "botoperatore2eop").await;
    let room_id = create_room(&app, &owner_token).await;
    let user_secret = x25519_dalek::StaticSecret::from([23u8; 32]);
    let user_pub = b64(x25519_dalek::PublicKey::from(&user_secret).as_bytes());
    let (status, _) = request_json(&app, Method::PUT, "/api/v1/users/me/encryption-key", Some(&owner_token), Some(json!({ "encryption_pubkey": user_pub }))).await;
    assert_eq!(status, StatusCode::OK);
    let operator_secret = x25519_dalek::StaticSecret::from([29u8; 32]);
    let operator_pub = b64(x25519_dalek::PublicKey::from(&operator_secret).as_bytes());
    let (status, _) = request_json(&app, Method::PUT, "/api/v1/users/me/encryption-key", Some(&operator_token), Some(json!({ "encryption_pubkey": operator_pub }))).await;
    assert_eq!(status, StatusCode::OK);

    // Match the operated recipe through the server-mediated builder adapter.
    let (status, matched) = request_json(&app, Method::POST, "/api/v1/capsules/build/match", Some(&owner_token), Some(json!({ "intent": "I need to talk to a human operator" }))).await;
    assert_eq!(status, StatusCode::OK, "{matched}");
    assert_eq!(matched["recipeId"], "echo-operator");

    // Runtime enroll + deploy + provisioning.
    let dir = tempfile::tempdir().unwrap();
    let mut engine = RuntimeEngine::from_config(RuntimeConfig {
        server_url: format!("http://{server_addr}"),
        runtime_id: Some("rt_operator_e2e".into()),
        enrollment_token: Some("test-runtime-token".into()),
        master_key: [39u8; 32],
        keystore_path: dir.path().join("runtime.enc"),
        poll_interval_ms: 50,
        heartbeat_interval_ms: 15000,
        max_steps_per_event: 1000,
        max_nodes: 200,
        max_depth: 20,
        mls_content_enabled: false,
    }).unwrap();
    engine.ensure_enrolled().await.unwrap();

    let (status, deployed) = request_json(&app, Method::POST, "/api/v1/capsules", Some(&owner_token), Some(json!({ "name": "Echo Operator", "handle": "echo-operator" }))).await;
    assert_eq!(status, StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();
    let row = sqlx::query("SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1").bind(&bot_id).fetch_one(&pool).await.unwrap();
    let payload: Value = serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap();
    engine.handle_job(RuntimeJob { id: row.get("id"), kind: "runtime.provision_bot".into(), bot_id: Some(bot_id.clone()), capsule_version_id: None, payload }).await.unwrap();
    let bot_keys = engine.keystore.data().bots.get(&bot_id).unwrap().keys().unwrap();
    let bot_pub = bot_keys.public_keys().command_pubkey;

    // Server-mediated compile for the operated recipe.
    let (status, compiled) = request_json(&app, Method::POST, "/api/v1/capsules/build/compile", Some(&owner_token), Some(json!({
        "recipeId": "echo-operator", "capsuleId": capsule_id, "handle": "echo-operator", "name": "Echo Operator"
    }))).await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["kind"], "compiled");
    let (status, version_resp) = request_json(&app, Method::POST, &format!("/api/v1/capsules/{capsule_id}/versions"), Some(&owner_token), Some(compiled["manifest"].clone())).await;
    assert_eq!(status, StatusCode::CREATED, "{version_resp}");
    let (status, activated) = request_json(&app, Method::POST, &format!("/api/v1/capsules/{capsule_id}/versions/1.0.0/activate"), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    let act_row = sqlx::query("SELECT id, capsule_version_id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.activate_capsule_version' ORDER BY created_at DESC LIMIT 1").bind(&bot_id).fetch_one(&pool).await.unwrap();
    let act_payload: Value = serde_json::from_str(&act_row.get::<String, _>("payload_json")).unwrap();
    engine.handle_job(RuntimeJob { id: act_row.get("id"), kind: "runtime.activate_capsule_version".into(), bot_id: Some(bot_id.clone()), capsule_version_id: act_row.get("capsule_version_id"), payload: act_payload }).await.unwrap();

    grant_all(&app, &owner_token, &room_id, &capsule_id, &["read_commands", "use_operator_queue"]).await;
    let (status, bound) = request_json(&app, Method::POST, &format!("/api/v1/bots/{bot_id}/operators"), Some(&owner_token), Some(json!({ "user_id": operator_id }))).await;
    assert_eq!(status, StatusCode::CREATED, "{bound}");

    // Invoke operated command.
    let payload = json!({ "action": "ask", "args": { "question": "Please help" } });
    let cmd_env = seal_json(&bot_pub, COMMAND_INFO, &payload).unwrap();
    let (status, cmd) = request_json(&app, Method::POST, &format!("/api/v1/rooms/{room_id}/bot-commands"), Some(&owner_token), Some(json!({
        "bot_id": bot_id,
        "ciphertext": b64(&serde_json::to_vec(&cmd_env).unwrap()),
        "request_id": "operator-e2e-1",
        "action": "ask"
    }))).await;
    assert_eq!(status, StatusCode::CREATED, "{cmd}");
    let command_id = cmd["command_id"].as_str().unwrap().to_string();
    engine.sync_bot_events(&bot_id).await.unwrap();

    // Operator sees queue entry and decrypts their payload wrap.
    let (status, queue) = request_json(&app, Method::GET, &format!("/api/v1/bots/{bot_id}/operator-queue?status=pending"), Some(&operator_token), None).await;
    assert_eq!(status, StatusCode::OK, "{queue}");
    let entry = queue.as_array().unwrap().first().expect("pending operator queue entry");
    assert_eq!(entry["requester_user_id"], owner_id);
    let request_id = entry["request_id"].as_str().unwrap().to_string();
    let (status, detail) = request_json(&app, Method::GET, &format!("/api/v1/bots/{bot_id}/operator-queue/{request_id}"), Some(&operator_token), None).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    let wrap: OperatorPayloadWrap = serde_json::from_value(detail["operator_wrap"].clone()).unwrap();
    let (question_payload, _) = decrypt_for_operator(&wrap, &operator_secret).unwrap();
    assert_eq!(question_payload["question"], "Please help");

    // Operator responds encrypted to the bot command key; first response is durable.
    let response_payload = json!({ "body": "Operator says hi" });
    let response_env = seal_json(&bot_pub, b"bot-operator-response-v1", &response_payload).unwrap();
    let response_ct = b64(&serde_json::to_vec(&response_env).unwrap());
    let (status, answered) = request_json(&app, Method::POST, &format!("/api/v1/bots/{bot_id}/operator-queue/{request_id}/respond"), Some(&operator_token), Some(json!({ "response_ciphertext": response_ct, "note": "answered" }))).await;
    assert_eq!(status, StatusCode::OK, "{answered}");
    assert_eq!(answered["status"], "answered");

    // Runtime resumes continuation on pinned version and submits encrypted command result to invoker.
    let processed = engine.sync_bot_events(&bot_id).await.unwrap();
    assert!(processed >= 1);
    let (status, fetched) = request_json(&app, Method::GET, &format!("/api/v1/users/me/commands/{command_id}"), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{fetched}");
    assert_eq!(fetched["state"], "completed", "{fetched}");
    let result_env: bot_proto::crypto::SealedEnvelope = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(fetched["result_ciphertext"].as_str().unwrap()).unwrap()).unwrap();
    let result_json: Value = open_json(&user_secret, USER_MESSAGE_INFO, &result_env).unwrap();
    assert_eq!(result_json["body"], "Operator says hi");
}
