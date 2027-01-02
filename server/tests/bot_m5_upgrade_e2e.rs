mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bot_proto::crypto::{
    open_json, seal_json, COMMAND_INFO, CASCULE_CONFIG_INFO, USER_MESSAGE_INFO,
};
use bot_runtime::config::RuntimeConfig;
use bot_runtime::engine::RuntimeEngine;
use bot_runtime::server_api::RuntimeJob;
use common::bot_helpers::*;
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn capsule_bundle(reply: &str, schema_version: i64, migrations: Value) -> Value {
    json!({
        "ast": {
            "schemaVersion": "1.0",
            "catalogVersion": "1.0",
            "stateSchemas": [{ "namespace": "ns", "version": schema_version }],
            "nodes": [{
                "id": "cmd-shake",
                "type": "expose-command",
                "config": { "name": "shake" },
                "children": [{
                    "id": "reply",
                    "type": "reply-local",
                    "config": { "resultType": "text", "body": reply }
                }]
            }]
        },
        "config": {},
        "initial_state": if schema_version == 1 { json!({ "ns": { "greeting": "hello" } }) } else { json!({}) },
        "migrations": migrations
    })
}

async fn create_version_with_bundle(
    app: &axum::Router,
    owner_token: &str,
    capsule_id: &str,
    version: &str,
    capabilities: &[&str],
    command_pubkey: &str,
    bundle: Value,
) -> (StatusCode, Value) {
    let encrypted = serde_json::to_value(
        seal_json(command_pubkey, CASCULE_CONFIG_INFO, &bundle).unwrap(),
    )
    .unwrap();
    let mut manifest = manifest(capsule_id, version, capabilities, json!([]));
    manifest["bot"]["encrypted"] = encrypted;
    manifest["handle"] = json!("upgrade-bot");
    manifest["name"] = json!("Upgrade Bot");
    request_json(
        app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions"),
        Some(owner_token),
        Some(manifest),
    )
    .await
}

async fn activate_version(
    app: &axum::Router,
    owner_token: &str,
    capsule_id: &str,
    version: &str,
) -> (StatusCode, Value) {
    request_json(
        app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions/{version}/activate"),
        Some(owner_token),
        None,
    )
    .await
}

async fn process_latest_activation_job(
    engine: &mut RuntimeEngine,
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<(), String> {
    let row = sqlx::query(
        "SELECT id, capsule_version_id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.activate_capsule_version' ORDER BY rowid DESC LIMIT 1",
    )
    .bind(bot_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    let payload: Value =
        serde_json::from_str(&row.get::<String, _>("payload_json")).map_err(|e| e.to_string())?;
    engine
        .handle_job(RuntimeJob {
            id: row.get("id"),
            kind: "runtime.activate_capsule_version".into(),
            bot_id: Some(bot_id.to_string()),
            capsule_version_id: row.get("capsule_version_id"),
            payload,
        })
        .await
        .map_err(|e| e.to_string())
}

async fn invoke_shake_and_result(
    app: &axum::Router,
    engine: &mut RuntimeEngine,
    owner_token: &str,
    room_id: &str,
    bot_id: &str,
    bot_command_pubkey: &str,
    user_secret: &x25519_dalek::StaticSecret,
    request_id: &str,
) -> Result<(StatusCode, Value), String> {
    let payload = json!({ "action": "shake" });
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
            "action": "shake"
        })),
    )
    .await;
    if status != StatusCode::CREATED {
        return Ok((status, cmd));
    }
    let command_id = cmd["command_id"].as_str().unwrap().to_string();
    engine.sync_bot_events(bot_id).await.map_err(|e| e.to_string())?;
    let (status, fetched) = request_json(
        app,
        Method::GET,
        &format!("/api/v1/users/me/commands/{command_id}"),
        Some(owner_token),
        None,
    )
    .await;
    if status != StatusCode::OK || fetched["state"] != "completed" {
        return Ok((status, fetched));
    }
    let result_env: bot_proto::crypto::SealedEnvelope = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(fetched["result_ciphertext"].as_str().unwrap())
            .unwrap(),
    )
    .map_err(|e| e.to_string())?;
    let body: Value = open_json(user_secret, USER_MESSAGE_INFO, &result_env).unwrap();
    Ok((status, body))
}

#[tokio::test]
async fn capsule_upgrade_migrations_failure_pinning_and_reapproval_e2e() {
    let (app, pool, _) = common::setup_test_app_with_custom_config(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".into());
        cfg.bot.max_state_bytes_per_bot = 100_000;
        cfg.bot.max_state_keys_per_bot = 100;
    })
    .await;
    let server_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server_addr = server_listener.local_addr().unwrap();
    let server_app = app.clone();
    tokio::spawn(async move {
        let _ = axum::serve(server_listener, server_app).await;
    });

    let (_owner_id, owner_token) = register_and_login(&app, "botupgradeowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let user_secret = x25519_dalek::StaticSecret::from([41u8; 32]);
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

    let dir = tempfile::tempdir().unwrap();
    let mut engine = RuntimeEngine::from_config(RuntimeConfig {
        server_url: format!("http://{server_addr}"),
        runtime_id: Some("rt_upgrade".into()),
        enrollment_token: Some("test-runtime-token".into()),
        master_key: [43u8; 32],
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
        Some(json!({ "name": "Upgrade Bot", "handle": "upgrade-bot" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();

    let row = sqlx::query(
        "SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY rowid DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let provision_payload: Value =
        serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: row.get("id"),
            kind: "runtime.provision_bot".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: None,
            payload: provision_payload,
        })
        .await
        .unwrap();
    let command_pubkey = engine
        .keystore
        .data()
        .bots
        .get(&bot_id)
        .unwrap()
        .keys()
        .unwrap()
        .public_keys()
        .command_pubkey;

    // v1: initial activation seeds state and command returns v1 reply.
    let bundle_v1 = capsule_bundle("v1 result", 1, json!([]));
    let (status, created) = create_version_with_bundle(
        &app,
        &owner_token,
        &capsule_id,
        "1.0.0",
        &["read_commands", "manage_state"],
        &command_pubkey,
        bundle_v1,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let (status, activated) = activate_version(&app, &owner_token, &capsule_id, "1.0.0").await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &capsule_id,
        &["read_commands", "manage_state"],
    )
    .await;
    process_latest_activation_job(&mut engine, &pool, &bot_id)
        .await
        .unwrap();
    assert_eq!(
        engine.keystore.data().bots[&bot_id].active_version.as_deref(),
        Some("1.0.0")
    );
    let (status, body) = invoke_shake_and_result(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &command_pubkey,
        &user_secret,
        "upgrade-v1",
    )
    .await
    .unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["body"], "v1 result");

    // v2: migration from schema 1 to 2 runs and persists migrated state.
    let migration_v2 = json!([{
        "namespace": "ns",
        "fromVersion": 1,
        "toVersion": 2,
        "steps": [{
            "id": "migrate_ns",
            "type": "keyed-store",
            "config": {
                "op": "put",
                "scope": "bot",
                "namespace": "ns",
                "key": "migrated",
                "value": "done"
            }
        }]
    }]);
    let bundle_v2 = capsule_bundle("v2 result", 2, migration_v2);
    let (status, created) = create_version_with_bundle(
        &app,
        &owner_token,
        &capsule_id,
        "2.0.0",
        &["read_commands", "manage_state"],
        &command_pubkey,
        bundle_v2,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let (status, activated) = activate_version(&app, &owner_token, &capsule_id, "2.0.0").await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    process_latest_activation_job(&mut engine, &pool, &bot_id)
        .await
        .unwrap();
    assert_eq!(
        engine.keystore.data().bots[&bot_id].active_version.as_deref(),
        Some("2.0.0")
    );
    let migrated_schema: i64 = sqlx::query_scalar(
        "SELECT schema_version FROM bot_state WHERE bot_id = ? AND scope_kind = 'bot' AND namespace = 'ns' AND key = 'migrated'",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(migrated_schema, 2);
    let greeting_schema: i64 = sqlx::query_scalar(
        "SELECT schema_version FROM bot_state WHERE bot_id = ? AND scope_kind = 'bot' AND namespace = 'ns' AND key = 'greeting'",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(greeting_schema, 2);
    let (status, body) = invoke_shake_and_result(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &command_pubkey,
        &user_secret,
        "upgrade-v2",
    )
    .await
    .unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["body"], "v2 result");

    // v3: broken migration fails activation and runtime stays pinned on v2.
    let migration_v3 = json!([{
        "namespace": "ns",
        "fromVersion": 2,
        "toVersion": 3,
        "steps": [{
            "id": "bad_step",
            "type": "keyed-store",
            "config": { "op": "bogus", "scope": "bot", "namespace": "ns", "key": "migrated" }
        }]
    }]);
    let bundle_v3 = capsule_bundle("v3 result", 3, migration_v3);
    let (status, created) = create_version_with_bundle(
        &app,
        &owner_token,
        &capsule_id,
        "3.0.0",
        &["read_commands", "manage_state"],
        &command_pubkey,
        bundle_v3,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let (status, activated) = activate_version(&app, &owner_token, &capsule_id, "3.0.0").await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    let failed = process_latest_activation_job(&mut engine, &pool, &bot_id).await;
    assert!(failed.is_err(), "broken migration should fail activation");
    assert_eq!(
        engine.keystore.data().bots[&bot_id].active_version.as_deref(),
        Some("2.0.0"),
        "failed migration must not promote the new version"
    );
    let schema_after_failure: i64 = sqlx::query_scalar(
        "SELECT MAX(schema_version) FROM bot_state WHERE bot_id = ? AND namespace = 'ns'",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(schema_after_failure, 2);
    let (status, body) = invoke_shake_and_result(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &command_pubkey,
        &user_secret,
        "upgrade-after-failure",
    )
    .await
    .unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["body"], "v2 result");

    // v4: expanded capability requires room re-approval before commands resume.
    let bundle_v4 = capsule_bundle("v4 result", 2, json!([]));
    let (status, created) = create_version_with_bundle(
        &app,
        &owner_token,
        &capsule_id,
        "4.0.0",
        &["read_commands", "manage_state", "post_message"],
        &command_pubkey,
        bundle_v4,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let (status, activated) = activate_version(&app, &owner_token, &capsule_id, "4.0.0").await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    process_latest_activation_job(&mut engine, &pool, &bot_id)
        .await
        .unwrap();
    let grant_status: String = sqlx::query_scalar(
        "SELECT status FROM room_bot_grants WHERE room_id = ? AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(grant_status, "upgrade_pending");
    let (status, denied) = invoke_shake_and_result(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &command_pubkey,
        &user_secret,
        "upgrade-pending",
    )
    .await
    .unwrap();
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");
    let (status, reapproved) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots/{bot_id}/reapprove"),
        Some(&owner_token),
        Some(json!({ "scopes": ["read_commands", "manage_state", "post_message"] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{reapproved}");
    assert_eq!(reapproved["status"], "active");
    let (status, body) = invoke_shake_and_result(
        &app,
        &mut engine,
        &owner_token,
        &room_id,
        &bot_id,
        &command_pubkey,
        &user_secret,
        "upgrade-v4",
    )
    .await
    .unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["body"], "v4 result");
}
