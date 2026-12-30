mod common;

use axum::http::{HeaderMap, Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bobtail_engine::config::EngineConfig;
use bot_proto::crypto::{open_json, seal_json, COMMAND_INFO};
use bot_runtime::config::RuntimeConfig;
use bot_runtime::engine::RuntimeEngine;
use bot_runtime::server_api::RuntimeJob;
use common::bot_helpers::*;
use serde_json::{json, Value};
use sqlx::Row;

fn b64(bytes: &[u8]) -> String { URL_SAFE_NO_PAD.encode(bytes) }

#[tokio::test]
async fn magic_8_ball_build_compile_deploy_runtime_result_e2e() {
    // Start reference engine on an ephemeral port.
    let engine_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let engine_addr = engine_listener.local_addr().unwrap();
    let mut engine_cfg = EngineConfig::test_default();
    engine_cfg.service_token = Some("engine-secret".into());
    let engine_app = bobtail_engine::router(engine_cfg);
    tokio::spawn(async move { let _ = axum::serve(engine_listener, engine_app).await; });
    let engine_url = format!("http://{engine_addr}");

    // Start server configured to mediate builder calls to the engine.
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

    let (owner_id, owner_token) = register_and_login(&app, "botm5owner").await;
    let room_id = create_room(&app, &owner_token).await;
    let user_secret = x25519_dalek::StaticSecret::from([21u8; 32]);
    let user_pub = b64(x25519_dalek::PublicKey::from(&user_secret).as_bytes());
    let (status, _) = request_json(&app, Method::PUT, "/api/v1/users/me/encryption-key", Some(&owner_token), Some(json!({ "encryption_pubkey": user_pub }))).await;
    assert_eq!(status, StatusCode::OK);

    // Runtime enrolls against real server.
    let dir = tempfile::tempdir().unwrap();
    let mut engine = RuntimeEngine::from_config(RuntimeConfig {
        server_url: format!("http://{server_addr}"),
        runtime_id: Some("rt_m5".into()),
        enrollment_token: Some("test-runtime-token".into()),
        master_key: [31u8; 32],
        keystore_path: dir.path().join("runtime.enc"),
        poll_interval_ms: 50,
        heartbeat_interval_ms: 15000,
        max_steps_per_event: 1000,
        max_nodes: 200,
        max_depth: 20,
    }).unwrap();
    engine.ensure_enrolled().await.unwrap();

    // Server-mediated builder endpoints talk to real engine (no tenant IDs forwarded).
    let (status, matched) = request_json(&app, Method::POST, "/api/v1/capsules/build/match", Some(&owner_token), Some(json!({ "intent": "magic 8 ball", "locale": "en-US" }))).await;
    assert_eq!(status, StatusCode::OK, "{matched}");
    assert_eq!(matched["kind"], "match");
    assert_eq!(matched["recipeId"], "magic-8-ball");
    let (status, composed) = request_json(&app, Method::POST, "/api/v1/capsules/build/compose", Some(&owner_token), Some(json!({ "intent": "magic 8 ball", "recipeId": "magic-8-ball" }))).await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    let draft_id = composed["draftId"].as_str().unwrap().to_string();
    let (status, preview) = request_json(&app, Method::POST, "/api/v1/capsules/build/preview", Some(&owner_token), Some(json!({ "draft_id": draft_id, "locale": "en-US" }))).await;
    assert_eq!(status, StatusCode::OK, "{preview}");

    // Deploy -> provision bot keys via runtime job.
    let (status, deployed) = request_json(&app, Method::POST, "/api/v1/capsules", Some(&owner_token), Some(json!({ "name": "Magic 8-Ball", "handle": "magic-8-ball", "draft_id": draft_id }))).await;
    assert_eq!(status, StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();
    let row = sqlx::query("SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1").bind(&bot_id).fetch_one(&pool).await.unwrap();
    let payload: Value = serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap();
    engine.handle_job(RuntimeJob { id: row.get("id"), kind: "runtime.provision_bot".into(), bot_id: Some(bot_id.clone()), capsule_version_id: None, payload }).await.unwrap();
    let bot_keys = engine.keystore.data().bots.get(&bot_id).unwrap().keys().unwrap();
    let bot_pub = bot_keys.public_keys().command_pubkey;

    // Direct final engine compile using the provisioned bot command key.
    let http = reqwest::Client::new();
    let compiled: Value = http.post(format!("{engine_url}/v1/compile"))
        .header("x-bot-engine-token", "engine-secret")
        .json(&json!({
            "recipeId": "magic-8-ball",
            "capsuleId": capsule_id,
            "botCommandPubkey": bot_pub,
            "handle": "magic-8-ball",
            "name": "Magic 8-Ball"
        }))
        .send().await.unwrap().json().await.unwrap();
    assert_eq!(compiled["kind"], "compiled", "{compiled}");
    let manifest = compiled["manifest"].clone();
    // Server stores immutable manifest; private AST is only inside ciphertext.
    let bundle_json = manifest["bot"]["encrypted"].to_string();
    assert!(!bundle_json.contains("expose-command"));
    let (status, version_resp) = request_json(&app, Method::POST, &format!("/api/v1/capsules/{capsule_id}/versions"), Some(&owner_token), Some(manifest)).await;
    assert_eq!(status, StatusCode::CREATED, "{version_resp}");
    let (status, activated) = request_json(&app, Method::POST, &format!("/api/v1/capsules/{capsule_id}/versions/1.0.0/activate"), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    let act_row = sqlx::query("SELECT id, capsule_version_id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.activate_capsule_version' ORDER BY created_at DESC LIMIT 1").bind(&bot_id).fetch_one(&pool).await.unwrap();
    let act_payload: Value = serde_json::from_str(&act_row.get::<String, _>("payload_json")).unwrap();
    engine.handle_job(RuntimeJob { id: act_row.get("id"), kind: "runtime.activate_capsule_version".into(), bot_id: Some(bot_id.clone()), capsule_version_id: act_row.get("capsule_version_id"), payload: act_payload }).await.unwrap();

    // Room grant + equipment -> UI action command -> runtime AST execution -> encrypted durable result.
    grant_all(&app, &owner_token, &room_id, &capsule_id, &["read_commands"]).await;
    let (_, kt) = request_json(&app, Method::GET, &format!("/api/v1/kt/bot/{bot_id}"), Some(&owner_token), None).await;
    assert_eq!(kt["keys"][0]["bot_command_pubkey"], bot_pub);
    let cmd_payload = json!({ "action": "shake", "args": { "question": "Will it work end to end?" } });
    let envelope = seal_json(&bot_pub, COMMAND_INFO, &cmd_payload).unwrap();
    let ciphertext = b64(&serde_json::to_vec(&envelope).unwrap());
    let (status, cmd) = request_json(&app, Method::POST, &format!("/api/v1/rooms/{room_id}/bot-commands"), Some(&owner_token), Some(json!({
        "bot_id": bot_id, "ciphertext": ciphertext, "request_id": "m5-e2e-1", "action": "shake",
        "origin": { "capsule_id": capsule_id, "capsule_version": "1.0.0", "surface_id": "main", "action": "shake" }
    }))).await;
    assert_eq!(status, StatusCode::CREATED, "{cmd}");
    let command_id = cmd["command_id"].as_str().unwrap().to_string();
    let processed = engine.sync_bot_events(&bot_id).await.unwrap();
    assert!(processed >= 1, "runtime processed {processed} events");

    let (status, fetched) = request_json(&app, Method::GET, &format!("/api/v1/users/me/commands/{command_id}"), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{fetched}");
    assert_eq!(fetched["state"], "completed", "{fetched}");
    let env: bot_proto::crypto::SealedEnvelope = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(fetched["result_ciphertext"].as_str().unwrap()).unwrap()).unwrap();
    let result: Value = open_json(&user_secret, b"bot-user-message-v1", &env).unwrap();
    assert_eq!(result["body"], "Magic 8-Ball says: It is certain.");

    // Opacity: server DB/runtime keystore contain no private plaintext/AST/result.
    let raw_keystore = std::fs::read_to_string(&engine.config.keystore_path).unwrap();
    for needle in ["It is certain.", "expose-command", "bot_token"] {
        assert!(!raw_keystore.contains(needle));
    }
    let db_command: (Vec<u8>, Option<Vec<u8>>) = sqlx::query_as("SELECT ciphertext, result_ciphertext FROM bot_commands WHERE id = ?").bind(&command_id).fetch_one(&pool).await.unwrap();
    assert_ne!(db_command.0, b"Will it work end to end?");
    assert_ne!(db_command.1.unwrap(), b"Magic 8-Ball says: It is certain.");
    let stored_manifest: String = sqlx::query_scalar("SELECT encrypted_bot_bundle_json FROM bot_capsule_versions WHERE capsule_id = ?").bind(&capsule_id).fetch_one(&pool).await.unwrap();
    assert!(!stored_manifest.contains("reply-local"));
    let _ = (owner_id, HeaderMap::new());
}
