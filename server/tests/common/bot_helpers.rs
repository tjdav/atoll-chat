#![allow(dead_code)]

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use tower::ServiceExt;

pub struct BotKeys {
    pub identity_seed: [u8; 32],
    pub command_seed: [u8; 32],
    pub mls_seed: [u8; 32],
    pub identity_pub: String,
    pub command_pub: String,
    pub mls_pub: String,
}

impl BotKeys {
    pub fn generate(seed_byte: u8) -> Self {
        let mut identity_seed = [0u8; 32];
        let mut command_seed = [0u8; 32];
        let mut mls_seed = [0u8; 32];
        for i in 0..32 {
            identity_seed[i] = seed_byte.wrapping_add(i as u8);
            command_seed[i] = seed_byte.wrapping_add(64).wrapping_add(i as u8);
            mls_seed[i] = seed_byte.wrapping_add(128).wrapping_add(i as u8);
        }
        let identity_pub =
            URL_SAFE_NO_PAD.encode(SigningKey::from_bytes(&identity_seed).verifying_key().as_bytes());
        let command_pub = URL_SAFE_NO_PAD.encode(x25519_pub(&command_seed));
        let mls_pub = URL_SAFE_NO_PAD.encode(SigningKey::from_bytes(&mls_seed).verifying_key().as_bytes());
        Self {
            identity_seed,
            command_seed,
            mls_seed,
            identity_pub,
            command_pub,
            mls_pub,
        }
    }

    pub fn sign(&self, message: &[u8]) -> String {
        let key = SigningKey::from_bytes(&self.identity_seed);
        URL_SAFE_NO_PAD.encode(key.sign(message).to_bytes())
    }

    pub fn sign_message(&self, room_id: &str, ciphertext: &[u8]) -> String {
        let mut out = b"atoll-bot-message-v1\0".to_vec();
        out.extend_from_slice(room_id.as_bytes());
        out.push(0);
        out.extend_from_slice(ciphertext);
        self.sign(&out)
    }
}

fn x25519_pub(seed: &[u8; 32]) -> [u8; 32] {
    let secret = x25519_dalek::StaticSecret::from(*seed);
    *x25519_dalek::PublicKey::from(&secret).as_bytes()
}

pub async fn setup_bot_app() -> (Router, SqlitePool) {
    let (app, pool, _) = super::setup_test_app_with_custom_config(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.max_asset_bytes = 1_000_000;
        cfg.bot.max_state_bytes_per_bot = 100_000;
        cfg.bot.max_state_keys_per_bot = 100;
        cfg.bot.max_timers_per_bot = 20;
    })
    .await;
    (app, pool)
}

pub async fn request_json(
    app: &Router,
    method: Method,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let req = if let Some(body) = body {
        builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).to_string()))
    };
    (status, value)
}

pub async fn register_and_login(app: &Router, username: &str) -> (String, String) {
    let user_id = super::register_user(app, username, "Password123!", None).await;
    let client_id = format!("client_{username}_123456");
    let (status, login) = super::login_user(app, username, "Password123!", &client_id, None).await;
    assert_eq!(status, StatusCode::OK, "login failed for {username}: {login}");
    let token = login["session_token"].as_str().unwrap().to_string();
    (user_id, token)
}

pub async fn register_extra_user(
    app: &Router,
    pool: &SqlitePool,
    username: &str,
) -> (String, String) {
    let owner_id: String = sqlx::query_scalar(
        "SELECT id FROM users WHERE id IN (SELECT user_id FROM user_roles WHERE role_id = 'role_owner') ORDER BY created_at ASC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .unwrap()
    .or_else(|| None)
    .unwrap_or_else(|| String::new());
    let owner_id = if owner_id.is_empty() {
        sqlx::query_scalar::<_, String>("SELECT id FROM users ORDER BY created_at ASC LIMIT 1")
            .fetch_one(pool)
            .await
            .unwrap()
    } else {
        owner_id
    };
    let config = server::Config::test_default();
    let invite = server::invites::create_invite(
        pool,
        &owner_id,
        server::invites::CreateInviteOptions::default(),
        &config,
    )
    .await
    .unwrap();
    let user_id = super::register_user(app, username, "Password123!", Some(&invite.code)).await;
    let client_id = format!("client_{username}_123456");
    let (status, login) = super::login_user(app, username, "Password123!", &client_id, None).await;
    assert_eq!(status, StatusCode::OK, "login failed: {login}");
    (
        user_id,
        login["session_token"].as_str().unwrap().to_string(),
    )
}

pub async fn enroll_runtime(app: &Router) -> String {
    let (status, body) = request_json(
        app,
        Method::POST,
        "/api/v1/runtime/enroll",
        None,
        Some(json!({
            "runtime_id": "rt_test",
            "enrollment_token": "test-runtime-token"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "enroll failed: {body}");
    body["runtime_token"].as_str().unwrap().to_string()
}

pub async fn create_room(app: &Router, token: &str) -> String {
    let (status, body) = request_json(
        app,
        Method::POST,
        "/api/v1/rooms",
        Some(token),
        Some(json!({ "retention_days": 30, "max_file_size_bytes": 104857600 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "create room failed: {body}");
    body["id"].as_str().unwrap().to_string()
}

pub fn manifest(capsule_id: &str, version: &str, capabilities: &[&str], settings: Value) -> Value {
    json!({
        "schemaVersion": "1.0",
        "capsuleId": capsule_id,
        "version": version,
        "name": "Magic 8 Ball",
        "handle": "magic-8-ball",
        "minRuntimeVersion": "0.1.0",
        "minCatalogVersion": "1.0",
        "capabilities": capabilities,
        "commands": [{"name": "shake", "description": "Shake the ball"}],
        "settings": settings,
        "surfaces": [{"id": "main", "kind": "modal", "scope": "room", "label": "Magic 8 Ball"}],
        "actions": [{"name": "shake", "description": "Shake", "argsSchema": {}}],
        "assetSlots": [
            {"id": "slot.cover", "type": "image", "scope": "room", "maxBytes": 500000, "mimeTypes": ["image/png"]}
        ],
        "networkAllowlist": [],
        "bot": {
            "encrypted": {
                "alg": "x25519-hkdf-sha256-aes256gcm",
                "info": "bot-capsule-config-v1",
                "ephemeralPubkey": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                "nonce": "AAAAAAAAAAAAAAAA",
                "ciphertext": "opaque"
            }
        },
        "ui": {
            "componentTag": "x-magic-8-ball",
            "source": "<template><button>Ask</button></template>"
        },
        "visibility": "private"
    })
}

pub struct ProvisionedBot {
    pub capsule_id: String,
    pub bot_id: String,
    pub handle: String,
    pub bot_token: String,
    pub keys: BotKeys,
    pub version_id: String,
}

pub async fn provision_bot(
    app: &Router,
    pool: &SqlitePool,
    owner_token: &str,
    runtime_token: &str,
    name: &str,
    keys: BotKeys,
    capabilities: &[&str],
    settings: Value,
) -> ProvisionedBot {
    let (status, deployed) = request_json(
        app,
        Method::POST,
        "/api/v1/capsules",
        Some(owner_token),
        Some(json!({ "name": name, "handle": format!("bot-{name}"), "description": "test" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "deploy failed: {deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();
    let handle = deployed["handle"].as_str().unwrap().to_string();

    let payload_raw: String = sqlx::query_scalar(
        "SELECT payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(pool)
    .await
    .unwrap();
    let payload: Value = serde_json::from_str(&payload_raw).unwrap();
    let nonce = payload["nonce"].as_str().unwrap().to_string();
    let proof = keys.sign(nonce.as_bytes());
    let (status, key_resp) = request_json(
        app,
        Method::POST,
        &format!("/api/v1/runtime/bots/{bot_id}/keys"),
        Some(runtime_token),
        Some(json!({
            "bot_identity_pubkey": keys.identity_pub,
            "bot_command_pubkey": keys.command_pub,
            "bot_mls_identity_pubkey": keys.mls_pub,
            "proof": proof,
            "version": 1
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "submit keys failed: {key_resp}");
    let bot_token = key_resp["bot_token"].as_str().unwrap().to_string();

    let version = "1.0.0";
    let m = manifest(&capsule_id, version, capabilities, settings);
    let (status, version_resp) = request_json(
        app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions"),
        Some(owner_token),
        Some(m),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "create version failed: {version_resp}");
    let version_id = version_resp["id"].as_str().unwrap().to_string();
    let (status, activate_resp) = request_json(
        app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions/{version}/activate"),
        Some(owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "activate failed: {activate_resp}");

    ProvisionedBot {
        capsule_id,
        bot_id,
        handle,
        bot_token,
        keys,
        version_id,
    }
}

pub async fn grant_all(
    app: &Router,
    owner_token: &str,
    room_id: &str,
    capsule_id: &str,
    scopes: &[&str],
) -> Value {
    let (status, body) = request_json(
        app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots"),
        Some(owner_token),
        Some(json!({
            "capsule_id": capsule_id,
            "scopes": scopes
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "grant failed: {body}");
    body
}

pub const FULL_CAPABILITIES: &[&str] = &[
    "read_commands",
    "read_metadata",
    "read_content",
    "read_history",
    "post_message",
    "post_attachment",
    "post_reaction",
    "edit_message",
    "delete_message",
    "manage_state",
    "manage_schedules",
    "network_http",
    "receive_webhooks",
    "manage_surfaces",
    "manage_sessions",
    "send_direct_messages",
    "use_llm",
    "use_operator_queue",
];

