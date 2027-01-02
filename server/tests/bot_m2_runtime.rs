mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bot_proto::crypto::{open_json, seal_json, SealedEnvelope, COMMAND_INFO, SETTINGS_INFO, USER_MESSAGE_INFO};
use bot_runtime::config::RuntimeConfig;
use bot_runtime::engine::RuntimeEngine;
use bot_runtime::server_api::RuntimeJob;
use common::bot_helpers::*;
use serde_json::{json, Value};
use sqlx::Row;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[tokio::test]
async fn explicit_handle_collision_is_rejected_while_generated_handles_auto_suffix() {
    let (app, _pool) = setup_bot_app().await;
    let (_owner_id, owner_token) = register_and_login(&app, "handlecollision").await;
    let _runtime_token = enroll_runtime(&app).await;

    let (status, first) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({ "name": "First App", "handle": "shared-handle" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["handle"], "shared-handle");

    let (status, conflict) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({ "name": "Second App", "handle": "shared-handle" })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflict}");
    assert_eq!(conflict["error"], "handle_taken");

    let (status, auto_first) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({ "name": "Same Name" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{auto_first}");
    assert_eq!(auto_first["handle"], "same-name");

    let (status, auto_second) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({ "name": "Same Name" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{auto_second}");
    assert_eq!(auto_second["handle"], "same-name-1");
}

#[tokio::test]
async fn runtime_provisions_verifies_decrypts_executes_and_returns_encrypted_result() {
    let (app, pool) = setup_bot_app().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_app = app.clone();
    tokio::spawn(async move {
        let _ = axum::serve(listener, server_app).await;
    });

    // Owner account + room + user X25519 encryption key.
    let (_owner_id, owner_token) = register_and_login(&app, "botm2owner").await;
    let room_id = create_room(&app, &owner_token).await;
    let user_secret = x25519_dalek::StaticSecret::from([5u8; 32]);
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

    // Start runtime engine and enroll against the real server.
    let dir = tempfile::tempdir().unwrap();
    let mut config = RuntimeConfig {
        server_url: format!("http://{addr}"),
        runtime_id: Some("rt_integration".into()),
        enrollment_token: Some("test-runtime-token".into()),
        master_key: [9u8; 32],
        keystore_path: dir.path().join("runtime.enc"),
        poll_interval_ms: 50,
        heartbeat_interval_ms: 15000,
        max_steps_per_event: 1000,
        max_nodes: 200,
        max_depth: 20,
        mls_content_enabled: false,
    };
    config.server_url = format!("http://{addr}");
    let mut engine = RuntimeEngine::from_config(config).unwrap();
    engine.ensure_enrolled().await.unwrap();
    assert!(engine.runtime_token().is_some());
    let runtime_token = engine.runtime_token().unwrap().to_string();

    // Deploy capsule (provisioning) and process the provisioning job.
    let (status, deployed) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({ "name": "M2 Magic", "handle": "m2-magic" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();

    let job_row = sqlx::query(
        "SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let provision_payload: Value =
        serde_json::from_str(&job_row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: job_row.get("id"),
            kind: "runtime.provision_bot".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: None,
            payload: provision_payload.clone(),
        })
        .await
        .unwrap();
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    let bot_keys = stored.keys().unwrap();
    let bot_pubkeys = bot_keys.public_keys();
    // Runtime's public keys must be registered with the server.
    let (status, me) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&stored.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{me}");
    assert_eq!(me["status"], "active");

    // Build a real encrypted capsule bundle targeting the bot's command key.
    let bundle = json!({
        "ast": {
            "schemaVersion": "1.0",
            "catalogVersion": "1.0",
            "stateSchemas": [],
            "nodes": [
                {
                    "id": "cmd-shake",
                    "type": "expose-command",
                    "config": { "name": "shake", "requiredRole": "member" },
                    "children": [{
                        "id": "reply",
                        "type": "reply-local",
                        "config": { "resultType": "text", "body": "It is certain." }
                    }]
                },
                {
                    "id": "cmd-save",
                    "type": "expose-command",
                    "config": { "name": "save-greeting" },
                    "children": [{
                        "id": "save-setting",
                        "type": "settings-write",
                        "config": { "key": "greeting", "scope": "user", "value": "Hello from runtime" }
                    }]
                }
            ]
        },
        "config": {},
        "initial_state": {},
        "migrations": []
    });
    let encrypted = serde_json::to_value(
        seal_json(&bot_pubkeys.command_pubkey, bot_proto::crypto::CASCULE_CONFIG_INFO, &bundle)
            .unwrap(),
    )
    .unwrap();
    let mut manifest = manifest(&capsule_id, "1.0.0", &["read_commands", "manage_state"], json!([
        {"key": "greeting", "type": "text", "scope": "user", "secret": false}
    ]));
    manifest["commands"] = json!([
        {"name": "shake", "description": "Shake"},
        {"name": "save-greeting", "description": "Save greeting"}
    ]);
    manifest["bot"]["encrypted"] = encrypted;
    manifest["handle"] = json!("m2-magic");
    manifest["name"] = json!("M2 Magic");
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
    grant_all(&app, &owner_token, &room_id, &capsule_id, &["read_commands", "manage_state"]).await;

    // Process activation job generated by activation.
    let activation_row = sqlx::query(
        "SELECT id, capsule_version_id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.activate_capsule_version' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_optional(&pool)
    .await
    .unwrap();
    if let Some(row) = activation_row {
        let payload: Value = serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap();
        engine
            .handle_job(RuntimeJob {
                id: row.get("id"),
                kind: "runtime.activate_capsule_version".into(),
                bot_id: Some(bot_id.clone()),
                capsule_version_id: row.get("capsule_version_id"),
                payload,
            })
            .await
            .unwrap();
    } else {
        // No active runtime was assigned? Activation still creates job; assert should have run.
        panic!("activation job missing");
    }

    // Invoke command encrypted to the bot command key.
    let command_payload = json!({ "action": "shake", "args": { "question": "Will it work?" } });
    let command_env = seal_json(&bot_pubkeys.command_pubkey, COMMAND_INFO, &command_payload).unwrap();
    let command_ct = b64(&serde_json::to_vec(&command_env).unwrap());
    let (status, cmd) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands"),
        Some(&owner_token),
        Some(json!({
            "bot_id": bot_id,
            "ciphertext": command_ct,
            "request_id": "m2-req-1",
            "action": "shake",
            "origin": { "capsule_id": capsule_id, "capsule_version": "1.0.0", "surface_id": "main", "action": "shake" }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{cmd}");
    let command_id = cmd["command_id"].as_str().unwrap().to_string();

    // Runtime sync: verify signature, decrypt command, execute AST, submit encrypted result.
    let processed = engine.sync_bot_events(&bot_id).await.unwrap();
    assert!(processed >= 1, "runtime should process events");
    assert!(
        engine.keystore.data().bots.get(&bot_id).unwrap().event_cursor >= 1,
        "runtime should advance cursor"
    );
    assert!(engine.dead_letters.is_empty());

    // Owner fetches and decrypts the durable result.
    let (status, fetched) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/commands/{command_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{fetched}");
    assert_eq!(fetched["state"], "completed", "{fetched}");
    let result_b64 = fetched["result_ciphertext"].as_str().unwrap();
    let result_bytes = URL_SAFE_NO_PAD.decode(result_b64).unwrap();
    let envelope: SealedEnvelope = serde_json::from_slice(&result_bytes).unwrap();
    let result_json: Value = open_json(&user_secret, USER_MESSAGE_INFO, &envelope).unwrap();
    assert_eq!(result_json["schemaVersion"], "1.0");
    assert_eq!(result_json["kind"], "command_result");
    assert_eq!(result_json["resultType"], "text");
    assert_eq!(result_json["body"], "It is certain.");

    // Runtime-assisted non-secret user setting write stores both bot and user-readable ciphertexts.
    let save_payload = json!({ "action": "save-greeting", "args": {} });
    let save_env = seal_json(&bot_pubkeys.command_pubkey, COMMAND_INFO, &save_payload).unwrap();
    let (status, save_cmd) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands"),
        Some(&owner_token),
        Some(json!({
            "bot_id": bot_id,
            "ciphertext": b64(&serde_json::to_vec(&save_env).unwrap()),
            "request_id": "m2-save-greeting",
            "action": "save-greeting"
        })),
    ).await;
    assert_eq!(status, StatusCode::CREATED, "{save_cmd}");
    let save_id = save_cmd["command_id"].as_str().unwrap().to_string();
    engine.sync_bot_events(&bot_id).await.unwrap();
    let _ = save_id;
    let (status, user_settings) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/bots/{bot_id}/settings"),
        Some(&owner_token),
        None,
    ).await;
    assert_eq!(status, StatusCode::OK, "{user_settings}");
    let greeting = user_settings["settings"].as_array().unwrap().iter().find(|s| s["key"] == "greeting").unwrap();
    let value_str = greeting["value"].as_str().expect("client ciphertext present");
    let client_envelope: SealedEnvelope = serde_json::from_str(value_str).unwrap();
    let decrypted: Value = open_json(&user_secret, SETTINGS_INFO, &client_envelope).unwrap();
    assert_eq!(decrypted, "Hello from runtime");

    // Server DB stores only ciphertext, while runtime keystore is encrypted at rest.
    let raw = std::fs::read_to_string(&engine.config.keystore_path).unwrap();
    assert!(!raw.contains(&stored.bot_token));
    assert!(!raw.contains("It is certain."));
    let stored_result: Vec<u8> = sqlx::query_scalar(
        "SELECT result_ciphertext FROM bot_commands WHERE id = ?",
    )
    .bind(&command_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(!stored_result.windows(13).any(|w| w == b"It is certain."));

    // Runtime key rotation preserves state seed and swaps active keys/token.
    let old_token = engine.keystore.data().bots.get(&bot_id).unwrap().bot_token.clone();
    let old_state_seed = engine.keystore.data().bots.get(&bot_id).unwrap().state_secret().unwrap();
    let new_version = engine.rotate_bot_keys(&bot_id).await.unwrap();
    assert_eq!(new_version, 2);
    let updated_bot = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert_ne!(updated_bot.bot_token, old_token);
    assert_eq!(updated_bot.state_secret().unwrap(), old_state_seed);
    assert_eq!(updated_bot.key_bundle_version, 2);
    let rotated_pub = updated_bot.keys().unwrap().public_keys();
    let (status, kt) = request_json(&app, Method::GET, &format!("/api/v1/kt/bot/{bot_id}"), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{kt}");
    let active = kt["keys"].as_array().unwrap().iter().find(|k| k["active"] == true).unwrap();
    assert_eq!(active["bot_command_pubkey"], rotated_pub.command_pubkey);
    let me = engine.api.bot_me(&updated_bot.bot_token).await.unwrap();
    assert_eq!(me["bot_id"], bot_id);

    // Enroll response stored signing key id; runtime used runtime token from keystore.
    assert!(engine.keystore.data().server_signing_key.is_some());
    assert_eq!(engine.keystore.data().runtime_token.as_deref(), Some(runtime_token.as_str()));
}
