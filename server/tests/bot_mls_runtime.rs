mod common;

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use axum::Router;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use bot_proto::crypto::{open_json, seal_json, SealedEnvelope, CASCULE_CONFIG_INFO};
use bot_runtime::config::RuntimeConfig;
use bot_runtime::engine::RuntimeEngine;
use bot_runtime::mls::{
    bot_client_id, derive_room_history_key, mls_database_path, remove_database,
};
use bot_runtime::server_api::RuntimeJob;
use common::bot_helpers::*;
use core_crypto::mls::conversation::ConversationId;
use core_crypto::{
    CipherSuite, ClientId, CommitBundle, ConversationConfiguration, CoreCrypto, Credential,
    Database, HistorySecret, KeyPackageIn, MlsTransport, TransportData,
};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};
use std::sync::{Arc, Mutex};
use tls_codec::Deserialize as _;
use uuid::Uuid;

async fn setup_mls_env() -> (Router, SqlitePool) {
    let (app, pool, _) = common::setup_test_app_with_custom_config(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.max_asset_bytes = 1_000_000;
        cfg.bot.max_state_bytes_per_bot = 100_000;
        cfg.bot.max_state_keys_per_bot = 100;
        cfg.bot.max_timers_per_bot = 20;
        cfg.bot.mls_content_enabled = true;
        cfg.bot.mls_domain = Some("chat.example.com".to_string());
        cfg.bot.max_events_per_minute = 600;
    })
    .await;
    (app, pool)
}

async fn start_server(app: &Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = app.clone();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}")
}

fn runtime_config(base_url: &str, dir: &tempfile::TempDir) -> RuntimeConfig {
    RuntimeConfig {
        server_url: base_url.to_string(),
        runtime_id: Some("rt_mls_integration".into()),
        enrollment_token: Some("test-runtime-token".into()),
        master_key: [13u8; 32],
        keystore_path: dir.path().join("runtime.keystore.enc"),
        poll_interval_ms: 50,
        heartbeat_interval_ms: 15000,
        max_steps_per_event: 1000,
        max_nodes: 200,
        max_depth: 20,
        mls_content_enabled: true,
    }
}

async fn provision_runtime_bot(
    app: &Router,
    pool: &SqlitePool,
    engine: &mut RuntimeEngine,
    owner_token: &str,
    name: &str,
) -> (String, String) {
    let (status, deployed) = request_json(
        app,
        axum::http::Method::POST,
        "/api/v1/capsules",
        Some(owner_token),
        Some(json!({
            "name": name,
            "handle": format!("mls-{}", name.to_lowercase().replace(' ', "-"))
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();
    let handle = deployed["handle"].as_str().unwrap().to_string();

    let job_row = sqlx::query(
        "SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(pool)
    .await
    .unwrap();
    let payload: Value = serde_json::from_str(&job_row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: job_row.get("id"),
            kind: "runtime.provision_bot".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: None,
            payload,
        })
        .await
        .unwrap();
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    let pubkeys = stored.keys().unwrap().public_keys();
    let bundle = json!({
        "ast": {
            "schemaVersion": "1.0",
            "catalogVersion": "1.0",
            "stateSchemas": [],
            "nodes": []
        },
        "config": {},
        "initial_state": {},
        "migrations": []
    });
    let encrypted = serde_json::to_value(
        seal_json(&pubkeys.command_pubkey, CASCULE_CONFIG_INFO, &bundle).unwrap(),
    )
    .unwrap();
    let mut manifest = manifest(
        &capsule_id,
        "1.0.0",
        &["read_commands", "read_content", "read_history"],
        json!([]),
    );
    manifest["name"] = json!(name);
    manifest["handle"] = json!(handle);
    manifest["commands"] = json!([]);
    manifest["bot"]["encrypted"] = encrypted;
    let (status, version) = request_json(
        app,
        axum::http::Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions"),
        Some(owner_token),
        Some(manifest),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{version}");
    let (status, activated) = request_json(
        app,
        axum::http::Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions/1.0.0/activate"),
        Some(owner_token),
        None,
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK, "{activated}");
    (capsule_id, bot_id)
}

#[derive(Debug, Default)]
struct CaptureTransport {
    latest: Mutex<Option<CommitBundle>>,
}

impl CaptureTransport {
    fn take(&self) -> CommitBundle {
        self.latest
            .lock()
            .unwrap()
            .take()
            .expect("captured commit bundle")
    }
}

#[async_trait::async_trait]
impl MlsTransport for CaptureTransport {
    async fn send_commit_bundle(&self, commit_bundle: CommitBundle) -> core_crypto::Result<()> {
        *self.latest.lock().unwrap() = Some(commit_bundle);
        Ok(())
    }

    async fn prepare_for_transport(
        &self,
        _secret: &HistorySecret,
    ) -> core_crypto::Result<TransportData> {
        Err(core_crypto::Error::MlsTransportNotProvided)
    }
}

struct HumanMls {
    core: Arc<CoreCrypto>,
    conversation_id: ConversationId,
    transport: Arc<CaptureTransport>,
    pub epoch: i64,
}

impl HumanMls {
    async fn create(room_id: &str) -> Self {
        let core = CoreCrypto::new(Database::open_in_memory().unwrap());
        let transport = Arc::new(CaptureTransport::default());
        let client_id = ClientId::new(Uuid::new_v4(), 1, "chat.example.com");
        let conversation_id = ConversationId::from(room_id.as_bytes().to_vec());
        let tx = core.new_transaction().await.unwrap();
        tx.mls_init(client_id.clone(), transport.clone())
            .await
            .unwrap();
        let credential = Credential::basic(CipherSuite::default(), client_id).unwrap();
        let credential_ref = tx.add_credential(credential).await.unwrap();
        tx.new_conversation(
            &conversation_id,
            &credential_ref,
            ConversationConfiguration::default(),
        )
        .await
        .unwrap();
        tx.finish().await.unwrap();
        Self {
            core,
            conversation_id,
            transport,
            epoch: 0,
        }
    }

    async fn add_bot(&mut self, key_package_data_b64: &str) -> (Vec<u8>, Vec<u8>) {
        let bytes = STANDARD.decode(key_package_data_b64).unwrap();
        let key_package = KeyPackageIn::tls_deserialize_exact(&bytes).unwrap();
        let tx = self.core.new_transaction().await.unwrap();
        let mut conversation = tx.conversation(&self.conversation_id).await.unwrap();
        conversation.add_members(vec![key_package]).await.unwrap();
        tx.finish().await.unwrap();
        let bundle = self.transport.take();
        let (welcome, commit, _) = bundle.to_bytes_triple().unwrap();
        self.epoch += 1;
        (welcome.expect("welcome").serialize().unwrap(), commit)
    }

    async fn encrypt(&self, plaintext: &str) -> Vec<u8> {
        let tx = self.core.new_transaction().await.unwrap();
        let mut conversation = tx.conversation(&self.conversation_id).await.unwrap();
        let ciphertext = conversation
            .encrypt_message(plaintext.as_bytes())
            .await
            .unwrap();
        tx.finish().await.unwrap();
        ciphertext
    }

    async fn update_commit(&mut self) -> Vec<u8> {
        let tx = self.core.new_transaction().await.unwrap();
        let mut conversation = tx.conversation(&self.conversation_id).await.unwrap();
        conversation.update_key_material().await.unwrap();
        tx.finish().await.unwrap();
        let bundle = self.transport.take();
        let (welcome, commit, _) = bundle.to_bytes_triple().unwrap();
        assert!(welcome.is_none());
        self.epoch += 1;
        commit
    }
}

async fn post_wire(
    app: &Router,
    owner_token: &str,
    owner_client: &str,
    room_id: &str,
    epoch: i64,
    content_type: &str,
    ciphertext: &[u8],
) -> Value {
    let (status, body) = request_json(
        app,
        axum::http::Method::POST,
        &format!("/api/v1/rooms/{room_id}/messages"),
        Some(owner_token),
        Some(json!({
            "sender_client_id": owner_client,
            "epoch": epoch,
            "content_type": content_type,
            "ciphertext": STANDARD.encode(ciphertext),
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{body}");
    body
}

fn atv2_history_envelope(
    mls_ciphertext: &[u8],
    plaintext: &str,
    room_id: &str,
    history_key: &[u8; 32],
) -> Vec<u8> {
    let iv = [9u8; 12];
    let cipher = Aes256Gcm::new_from_slice(history_key).unwrap();
    let aad = format!("room-history:{room_id}");
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: plaintext.as_bytes(),
                aad: aad.as_bytes(),
            },
        )
        .unwrap();
    let payload = json!({
        "v": 2,
        "m": STANDARD.encode(mls_ciphertext),
        "h": {
            "iv": URL_SAFE_NO_PAD.encode(iv),
            "ct": URL_SAFE_NO_PAD.encode(ct),
        }
    });
    [b"ATV2:".as_slice(), payload.to_string().as_bytes()].concat()
}

#[tokio::test]
async fn runtime_mls_join_content_commit_room_key_history_self_repair_and_revocation() {
    let (app, pool) = setup_mls_env().await;
    let base_url = start_server(&app).await;
    let dir = tempfile::tempdir().unwrap();
    let config = runtime_config(&base_url, &dir);
    let mut engine = RuntimeEngine::from_config(config.clone()).unwrap();
    engine.ensure_enrolled().await.unwrap();

    let (_owner_id, owner_token) = register_and_login(&app, "mlsruntimeowner").await;
    let owner_client = "client_mlsruntimeowner_123456";
    let room_id = create_room(&app, &owner_token).await;
    let (capsule_id, bot_id) =
        provision_runtime_bot(&app, &pool, &mut engine, &owner_token, "Content Bot").await;
    let grant = grant_all(
        &app,
        &owner_token,
        &room_id,
        &capsule_id,
        &["read_commands", "read_content", "read_history"],
    )
    .await;
    assert_eq!(grant["mls_state"], "none");
    assert_eq!(grant["mls_detail"], "awaiting-key-package");

    // Human MLS group starts at epoch 0. Post a grant-time message wrapped in
    // an ATV2 history copy; the bot cannot decrypt it until it has both joined
    // and cached the derived room-history key from an MLS room-key message.
    let mut human = HumanMls::create(&room_id).await;
    let rmk = [42u8; 32];
    let rmk_b64 = URL_SAFE_NO_PAD.encode(rmk);
    let history_key = derive_room_history_key(&rmk).unwrap();
    let early_mls = human.encrypt("grant-time secret").await;
    let early_envelope = atv2_history_envelope(
        &early_mls,
        "grant-time secret",
        &room_id,
        &history_key,
    );
    let early_posted = post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        0,
        "application",
        &early_envelope,
    )
    .await;
    let early_message_id = early_posted["message_id"].as_str().unwrap().to_string();

    // Before MLS readiness history-read returns normalized metadata with
    // decrypted:false and schedules reconciliation via self-repair.
    let history_before = engine
        .history_read_for_bot(&bot_id, &room_id, 50, json!({}))
        .await
        .unwrap();
    let rows_before = history_before.as_array().unwrap();
    assert_eq!(rows_before.len(), 1, "{history_before}");
    assert_eq!(rows_before[0]["messageId"], early_message_id);
    assert_eq!(rows_before[0]["decrypted"], false);
    assert!(rows_before[0]["text"].is_null());
    let membership = sqlx::query(
        "SELECT state, failure_count, repair_requested FROM bot_mls_memberships WHERE room_id = ? AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(membership.get::<String, _>("state"), "key-package-ready");
    assert!(membership.get::<i64, _>("failure_count") >= 1);
    assert_eq!(membership.get::<i64, _>("repair_requested"), 1);

    // Runtime uploads a normal KeyPackage; server claims it for a repair
    // pending-add and the runtime replenishes one unconsumed spare.
    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    assert!(outcome.enabled);
    assert!(outcome.key_package_uploaded);
    let unconsumed_kp: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM key_packages WHERE bot_id = ? AND consumed = 0 AND is_last_resort = 0",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(unconsumed_kp, 1);
    let (_, pending) = request_json(
        &app,
        axum::http::Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    let pending_rows = pending["pending_adds"].as_array().unwrap();
    assert_eq!(pending_rows.len(), 1, "{pending}");
    assert_eq!(pending_rows[0]["target_bot_id"], bot_id);
    assert_eq!(pending_rows[0]["repair"], true);
    let pending_add_id = pending_rows[0]["id"].as_str().unwrap().to_string();
    let key_package_data = pending_rows[0]["key_package_data"]
        .as_str()
        .unwrap()
        .to_string();

    // Human commits the bot add, posts the commit, then stores the Welcome.
    let (welcome_bytes, commit_bytes) = human.add_bot(&key_package_data).await;
    let commit_post = post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        0,
        "commit",
        &commit_bytes,
    )
    .await;
    assert_eq!(commit_post["new_epoch"], 1);
    let (status, welcome_resp) = request_json(
        &app,
        axum::http::Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots/{bot_id}/welcome"),
        Some(&owner_token),
        Some(json!({
            "welcome_data": STANDARD.encode(&welcome_bytes),
            "client_id": bot_client_id(&bot_id),
            "pending_add_id": pending_add_id,
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{welcome_resp}");
    assert_eq!(welcome_resp["mls_state"], "welcome-ready");

    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    assert!(outcome.joined_rooms.contains(&room_id));
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert!(stored.mls_joined_rooms.contains(&room_id));
    assert!(stored.content_cursors.is_empty());
    let (_, grant_view) = request_json(
        &app,
        axum::http::Method::GET,
        &format!("/api/v1/rooms/{room_id}/bots/{bot_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(grant_view["mls_state"], "joined");
    assert!(engine.keystore.data().bots[&bot_id]
        .mls_database_key
        .is_some());
    let db_path = mls_database_path(&config.keystore_path, &bot_id);
    assert!(db_path.exists());
    let raw_db = std::fs::read(&db_path).unwrap();
    assert!(!raw_db.starts_with(b"SQLite format 3"));

    // Content stream decrypts a new application message and persists only the
    // opaque cursor.
    let app1 = human.encrypt("hello bot").await;
    let app1_posted = post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        human.epoch,
        "application",
        &app1,
    )
    .await;
    let app1_id = app1_posted["message_id"].as_str().unwrap().to_string();
    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    let decrypted = outcome
        .decrypted
        .iter()
        .find(|m| m.message_id == app1_id)
        .expect("decrypted application message");
    assert_eq!(decrypted.text.as_deref(), Some("hello bot"));
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert_eq!(
        stored.content_cursors.get(&room_id).map(String::as_str),
        Some(app1_id.as_str())
    );
    let raw_keystore = std::fs::read_to_string(&config.keystore_path).unwrap();
    assert!(!raw_keystore.contains("hello bot"));

    // A commit advances the bot's CoreCrypto group, then the next epoch's
    // message decrypts through the persisted cursor.
    let commit_bytes = human.update_commit().await;
    let commit_post = post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        human.epoch - 1,
        "commit",
        &commit_bytes,
    )
    .await;
    let commit_id = commit_post["message_id"].as_str().unwrap().to_string();
    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    assert!(outcome.decrypted.is_empty());
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert_eq!(
        stored.content_cursors.get(&room_id).map(String::as_str),
        Some(commit_id.as_str())
    );
    let app2 = human.encrypt("after commit").await;
    let app2_posted = post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        human.epoch,
        "application",
        &app2,
    )
    .await;
    let app2_id = app2_posted["message_id"].as_str().unwrap().to_string();
    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    let decrypted = outcome
        .decrypted
        .iter()
        .find(|m| m.message_id == app2_id)
        .expect("decrypted post-commit message");
    assert_eq!(decrypted.text.as_deref(), Some("after commit"));

    // Sharing the room key derives and caches only room_history_key (never
    // the RMK itself).
    let room_key_plaintext = json!({
        "type": "room-key",
        "version": 1,
        "rmk": rmk_b64,
    })
    .to_string();
    let room_key_mls = human.encrypt(&room_key_plaintext).await;
    let room_key_ct =
        atv2_history_envelope(&room_key_mls, &room_key_plaintext, &room_id, &history_key);
    post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        human.epoch,
        "application",
        &room_key_ct,
    )
    .await;
    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    assert!(outcome.decrypted.is_empty());
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert_eq!(
        stored.room_history_keys.get(&room_id),
        Some(&URL_SAFE_NO_PAD.encode(history_key))
    );
    let raw_keystore = std::fs::read_to_string(&config.keystore_path).unwrap();
    assert!(!raw_keystore.contains(&rmk_b64));
    assert!(!raw_keystore.contains("grant-time secret"));

    // History-read after MLS readiness decrypts the grant-time ATV2 history
    // copy and recognizes the room-key row.
    let history_after = engine
        .history_read_for_bot(&bot_id, &room_id, 50, json!({}))
        .await
        .unwrap();
    let rows_after = history_after.as_array().unwrap();
    let early = rows_after
        .iter()
        .find(|row| row["messageId"] == early_message_id)
        .expect("grant-time message in history");
    assert_eq!(early["decrypted"], true, "{early}");
    assert_eq!(early["text"], "grant-time secret");
    assert_eq!(early["content"], "grant-time secret");
    let room_key_row = rows_after
        .iter()
        .find(|row| row["contentType"] == "room-key")
        .expect("room-key row in history");
    assert_eq!(room_key_row["decrypted"], true);
    assert!(room_key_row["text"].is_null());

    // Revocation blocks content endpoints and runtime wipes the local group,
    // cursor and derived room-history key immediately.
    let (status, revoked) = request_json(
        &app,
        axum::http::Method::DELETE,
        &format!("/api/v1/rooms/{room_id}/bots/{bot_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{revoked}");
    let (status, blocked) = request_json(
        &app,
        axum::http::Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/content"),
        Some(&stored.bot_token),
        None,
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::FORBIDDEN, "{blocked}");
    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    assert!(outcome.revoked_rooms.contains(&room_id));
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert!(stored.mls_joined_rooms.is_empty());
    assert!(stored.content_cursors.is_empty());
    assert!(stored.room_history_keys.is_empty());
    let membership = sqlx::query(
        "SELECT state FROM bot_mls_memberships WHERE room_id = ? AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(membership.get::<String, _>("state"), "pending-remove");
}

#[tokio::test]
async fn runtime_mls_self_repair_missing_local_group_and_key_rotation_reset() {
    let (app, pool) = setup_mls_env().await;
    let base_url = start_server(&app).await;
    let dir = tempfile::tempdir().unwrap();
    let config = runtime_config(&base_url, &dir);
    let mut engine = RuntimeEngine::from_config(config.clone()).unwrap();
    engine.ensure_enrolled().await.unwrap();
    let (_owner_id, owner_token) = register_and_login(&app, "mlsrotowner").await;
    let owner_client = "client_mlsrotowner_123456";
    let room_id = create_room(&app, &owner_token).await;
    let (capsule_id, bot_id) =
        provision_runtime_bot(&app, &pool, &mut engine, &owner_token, "Rotate Bot").await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &capsule_id,
        &["read_commands", "read_content", "read_history"],
    )
    .await;

    // Initial package upload + join.
    engine.sync_bot_mls(&bot_id).await.unwrap();
    let (_, pending) = request_json(
        &app,
        axum::http::Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    let add_id = pending["pending_adds"][0]["id"].as_str().unwrap().to_string();
    let kp_data = pending["pending_adds"][0]["key_package_data"]
        .as_str()
        .unwrap()
        .to_string();
    let mut human = HumanMls::create(&room_id).await;
    let (welcome_bytes, commit_bytes) = human.add_bot(&kp_data).await;
    post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        0,
        "commit",
        &commit_bytes,
    )
    .await;
    let (status, welcome_resp) = request_json(
        &app,
        axum::http::Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots/{bot_id}/welcome"),
        Some(&owner_token),
        Some(json!({
            "welcome_data": STANDARD.encode(&welcome_bytes),
            "client_id": bot_client_id(&bot_id),
            "pending_add_id": add_id,
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{welcome_resp}");
    engine.sync_bot_mls(&bot_id).await.unwrap();
    assert!(engine.keystore.data().bots[&bot_id]
        .mls_joined_rooms
        .contains(&room_id));

    // Simulate lost local CoreCrypto database: a restarted runtime sees the
    // server state as joined but has no local group and queues self-repair.
    let old_db_key = engine.keystore.data().bots[&bot_id]
        .mls_database_key
        .clone()
        .unwrap();
    let db_path = mls_database_path(&config.keystore_path, &bot_id);
    drop(engine);
    remove_database(&db_path);
    let mut engine = RuntimeEngine::from_config(config.clone()).unwrap();
    let outcome = engine.sync_bot_mls(&bot_id).await.unwrap();
    assert!(outcome.repaired_rooms.contains(&room_id));
    let membership = sqlx::query(
        "SELECT state, failure_count, last_error, repair_requested FROM bot_mls_memberships WHERE room_id = ? AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(membership.get::<String, _>("state"), "pending-add");
    assert!(membership.get::<i64, _>("failure_count") >= 1);
    assert_eq!(membership.get::<String, _>("last_error"), "local_group_missing");
    let repair_add: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL AND repair = 1",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(repair_add, 1);
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert!(stored.mls_joined_rooms.is_empty());
    assert!(stored.content_cursors.is_empty());
    assert!(stored.room_history_keys.is_empty());

    // A second active room plus bot key rotation resets the CoreCrypto
    // credential/KeyPackage while keeping the stable client id and queuing a
    // repair pending-add.
    let room2 = create_room(&app, &owner_token).await;
    grant_all(
        &app,
        &owner_token,
        &room2,
        &capsule_id,
        &["read_commands", "read_content"],
    )
    .await;
    engine.sync_bot_mls(&bot_id).await.unwrap();
    let current_db_key = engine.keystore.data().bots[&bot_id]
        .mls_database_key
        .clone()
        .unwrap();
    let version = engine.rotate_bot_keys(&bot_id).await.unwrap();
    assert_eq!(version, 2);
    engine.sync_bot_mls(&bot_id).await.unwrap();
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert_ne!(stored.mls_database_key.as_deref(), Some(current_db_key.as_str()));
    assert_ne!(stored.mls_database_key.as_deref(), Some(old_db_key.as_str()));
    assert!(stored.mls_joined_rooms.is_empty());
    assert!(stored.content_cursors.is_empty());
    assert!(stored.room_history_keys.is_empty());
    assert!(db_path.exists());
    let pending_room2 = sqlx::query(
        "SELECT target_client_id, repair FROM pending_mls_adds WHERE room_id = ? AND target_bot_id = ? AND consumed_at IS NULL ORDER BY queued_at ASC LIMIT 1",
    )
    .bind(&room2)
    .bind(&bot_id)
    .fetch_optional(&pool)
    .await
    .unwrap()
    .expect("repair pending add after rotation");
    assert_eq!(
        pending_room2.get::<String, _>("target_client_id"),
        bot_client_id(&bot_id)
    );
    assert_eq!(pending_room2.get::<i64, _>("repair"), 1);
    let spare: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM key_packages WHERE bot_id = ? AND consumed = 0 AND is_last_resort = 0",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(spare, 1);
}

#[tokio::test]
async fn keyword_alert_recipe_mls_decrypt_match_reply_and_revoke_e2e() {
    let engine_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let engine_addr = engine_listener.local_addr().unwrap();
    let mut engine_cfg = bobtail_engine::config::EngineConfig::test_default();
    engine_cfg.service_token = Some("engine-secret".into());
    let engine_app = bobtail_engine::router(engine_cfg);
    tokio::spawn(async move {
        let _ = axum::serve(engine_listener, engine_app).await;
    });
    let engine_url = format!("http://{engine_addr}");

    let (app, pool, _) = common::setup_test_app_with_custom_config({
        let engine_url = engine_url.clone();
        move |cfg| {
            cfg.bot.bots_enabled = true;
            cfg.bot.capsules_enabled = true;
            cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
            cfg.bot.engine_available = true;
            cfg.bot.engine_url = Some(engine_url.clone());
            cfg.bot.engine_service_token = Some("engine-secret".into());
            cfg.bot.max_asset_bytes = 1_000_000;
            cfg.bot.max_state_bytes_per_bot = 100_000;
            cfg.bot.max_state_keys_per_bot = 100;
            cfg.bot.max_timers_per_bot = 20;
            cfg.bot.mls_content_enabled = true;
            cfg.bot.mls_domain = Some("chat.example.com".to_string());
            cfg.bot.max_events_per_minute = 600;
        }
    })
    .await;
    let base_url = start_server(&app).await;
    let dir = tempfile::tempdir().unwrap();
    let config = runtime_config(&base_url, &dir);
    let mut engine = RuntimeEngine::from_config(config.clone()).unwrap();
    engine.ensure_enrolled().await.unwrap();

    let (_owner_id, owner_token) = register_and_login(&app, "keywordalertowner").await;
    let owner_client = "client_keywordalertowner_123456";
    let room_id = create_room(&app, &owner_token).await;

    // The recipe requires both slots; missing slots asks for them.
    let (status, needs_slots) = request_json(
        &app,
        axum::http::Method::POST,
        "/api/v1/capsules/build/compose",
        Some(&owner_token),
        Some(json!({ "intent": "keyword alert", "recipeId": "keyword-alert" })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK, "{needs_slots}");
    assert_eq!(needs_slots["kind"], "needs_slots", "{needs_slots}");
    let missing: Vec<&str> = needs_slots["slots"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|slot| slot["name"].as_str())
        .collect();
    assert!(missing.contains(&"keyword"));
    assert!(missing.contains(&"reply"));

    let (status, matched) = request_json(
        &app,
        axum::http::Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({ "intent": "keyword alert", "locale": "en-US" })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK, "{matched}");
    assert_eq!(matched["recipeId"], "keyword-alert");

    // French catalog metadata is available for the keyword recipe.
    let (status, catalog) = request_json(
        &app,
        axum::http::Method::GET,
        "/api/v1/capsules/build/catalog?locale=fr",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK, "{catalog}");
    let keyword_meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|recipe| recipe["id"] == "keyword-alert")
        .expect("keyword-alert in localized catalog");
    assert_eq!(keyword_meta["label"], "Alerte mot-clé");

    let slots = json!({
        "keyword": "ProjectX",
        "reply": "Alert: ProjectX was mentioned."
    });
    let (status, composed) = request_json(
        &app,
        axum::http::Method::POST,
        "/api/v1/capsules/build/compose",
        Some(&owner_token),
        Some(json!({
            "intent": "keyword alert",
            "recipeId": "keyword-alert",
            "slots": slots
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition", "{composed}");
    assert_eq!(composed["recipeId"], "keyword-alert");
    let draft_id = composed["draftId"].as_str().unwrap().to_string();
    assert_eq!(
        composed["recipe"]["handlers"]["message"]["config"]["pattern"],
        "ProjectX"
    );
    assert_eq!(
        composed["recipe"]["handlers"]["message"]["config"]["filters"]["senderType"],
        "user"
    );
    assert_eq!(
        composed["recipe"]["handlers"]["message"]["children"][0]["config"]["replyTo"],
        "{{ctx.event.payload.messageId}}"
    );

    let (status, deployed) = request_json(
        &app,
        axum::http::Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({
            "name": "Keyword Alert",
            "handle": "keyword-alert",
            "draft_id": draft_id
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();

    let job_row = sqlx::query(
        "SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let payload: Value = serde_json::from_str(&job_row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: job_row.get("id"),
            kind: "runtime.provision_bot".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: None,
            payload,
        })
        .await
        .unwrap();

    let (status, compiled) = request_json(
        &app,
        axum::http::Method::POST,
        "/api/v1/capsules/build/compile",
        Some(&owner_token),
        Some(json!({
            "recipeId": "keyword-alert",
            "slots": slots,
            "capsuleId": capsule_id,
            "handle": "keyword-alert",
            "name": "Keyword Alert"
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK, "{compiled}");
    assert_eq!(compiled["kind"], "compiled", "{compiled}");
    let manifest = compiled["manifest"].clone();
    let (status, version_resp) = request_json(
        &app,
        axum::http::Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions"),
        Some(&owner_token),
        Some(manifest),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{version_resp}");
    let (status, activated) = request_json(
        &app,
        axum::http::Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions/1.0.0/activate"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK, "{activated}");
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

    let grant = grant_all(
        &app,
        &owner_token,
        &room_id,
        &capsule_id,
        &["read_content", "post_message"],
    )
    .await;
    assert_eq!(grant["mls_state"], "none");

    // Runtime uploads a KeyPackage; the human adds the bot over CoreCrypto MLS.
    engine.sync_bot_mls(&bot_id).await.unwrap();
    let (_, pending) = request_json(
        &app,
        axum::http::Method::GET,
        &format!("/api/v1/rooms/{room_id}/pending-adds"),
        Some(&owner_token),
        None,
    )
    .await;
    let add_id = pending["pending_adds"][0]["id"].as_str().unwrap().to_string();
    let kp_data = pending["pending_adds"][0]["key_package_data"]
        .as_str()
        .unwrap()
        .to_string();
    let mut human = HumanMls::create(&room_id).await;
    let (welcome_bytes, commit_bytes) = human.add_bot(&kp_data).await;
    post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        0,
        "commit",
        &commit_bytes,
    )
    .await;
    let (status, welcome_resp) = request_json(
        &app,
        axum::http::Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots/{bot_id}/welcome"),
        Some(&owner_token),
        Some(json!({
            "welcome_data": STANDARD.encode(&welcome_bytes),
            "client_id": bot_client_id(&bot_id),
            "pending_add_id": add_id,
        })),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::CREATED, "{welcome_resp}");
    engine.sync_bot_mls(&bot_id).await.unwrap();

    // Matching human message triggers an MLS-decrypted watch-pattern match and
    // a plain-text reply attached to the triggering message.
    let trigger_text = "Please deploy ProjectX now";
    let trigger_ct = human.encrypt(trigger_text).await;
    let trigger_post = post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        human.epoch,
        "application",
        &trigger_ct,
    )
    .await;
    let trigger_id = trigger_post["message_id"].as_str().unwrap().to_string();
    engine.sync_bot_events(&bot_id).await.unwrap();

    let reply_row = sqlx::query(
        "SELECT id, content_type, reply_to, ciphertext FROM room_messages WHERE room_id = ? AND sender_type = 'bot' AND bot_id = ? ORDER BY created_at DESC, seq DESC LIMIT 1",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(reply_row.get::<String, _>("reply_to"), trigger_id);
    assert_eq!(reply_row.get::<String, _>("content_type"), "application");
    let reply_id: String = reply_row.get("id");
    let reply_ciphertext: Vec<u8> = reply_row.get("ciphertext");
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    let bot_secret = stored.keys().unwrap().command_secret();
    let reply_envelope: SealedEnvelope =
        serde_json::from_slice(&reply_ciphertext).expect("bot reply envelope");
    let reply_payload: Value =
        open_json(&bot_secret, b"bot-room-message-v1", &reply_envelope).unwrap();
    assert_eq!(reply_payload["text"], "Alert: ProjectX was mentioned.");
    assert_eq!(reply_payload["contentType"], "text");

    // Literal matching is case-sensitive: lowercase does not trigger a reply.
    let lower_ct = human.encrypt("deploy projectx now").await;
    post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        human.epoch,
        "application",
        &lower_ct,
    )
    .await;
    engine.sync_bot_mls(&bot_id).await.unwrap();
    let bot_messages: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM room_messages WHERE room_id = ? AND sender_type = 'bot' AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(bot_messages, 1);

    // A bot-author message with matching text is ignored by senderType=user.
    let other_ct = human.encrypt("ProjectX from another bot").await;
    let (epoch, sequence): (i64, i64) =
        sqlx::query_as("SELECT epoch, sequence FROM room_epochs WHERE room_id = ?")
            .bind(&room_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    let next_seq = sequence + 1;
    sqlx::query(
        "INSERT INTO room_messages (id, room_id, sender_user_id, sender_client_id, sender_type, bot_id, epoch, seq, content_type, ciphertext, created_at) VALUES ('msg_other_bot', ?, (SELECT id FROM users LIMIT 1), 'client_other_bot_123', 'bot', NULL, ?, ?, 'application', ?, CURRENT_TIMESTAMP)",
    )
    .bind(&room_id)
    .bind(epoch)
    .bind(next_seq)
    .bind(&other_ct)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE room_epochs SET sequence = ? WHERE room_id = ?")
        .bind(next_seq)
        .bind(&room_id)
        .execute(&pool)
        .await
        .unwrap();
    engine.sync_bot_mls(&bot_id).await.unwrap();
    let bot_messages: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM room_messages WHERE room_id = ? AND sender_type = 'bot' AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(bot_messages, 1);

    // Server storage and metadata events contain no plaintext.
    let all_ciphertexts: Vec<Vec<u8>> =
        sqlx::query_scalar("SELECT ciphertext FROM room_messages WHERE room_id = ?")
            .bind(&room_id)
            .fetch_all(&pool)
            .await
            .unwrap();
    for ciphertext in &all_ciphertexts {
        assert!(!ciphertext
            .windows("ProjectX".len())
            .any(|window| window == b"ProjectX"));
        assert!(!ciphertext
            .windows("Alert:".len())
            .any(|window| window == b"Alert:"));
    }
    let events: Vec<String> =
        sqlx::query_scalar("SELECT envelope_json FROM bot_events WHERE bot_id = ?")
            .bind(&bot_id)
            .fetch_all(&pool)
            .await
            .unwrap();
    for event in events {
        assert!(!event.contains("ProjectX"));
        assert!(!event.contains("Alert: ProjectX"));
    }

    // Revocation blocks content and wipes local MLS state; further matching
    // messages are neither decrypted nor answered.
    let (status, _) = request_json(
        &app,
        axum::http::Method::DELETE,
        &format!("/api/v1/rooms/{room_id}/bots/{bot_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT);
    engine.sync_bot_mls(&bot_id).await.unwrap();
    let stored = engine.keystore.data().bots.get(&bot_id).unwrap().clone();
    assert!(stored.mls_joined_rooms.is_empty());
    assert!(stored.content_cursors.is_empty());
    let (status, blocked) = request_json(
        &app,
        axum::http::Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/content"),
        Some(&stored.bot_token),
        None,
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::FORBIDDEN, "{blocked}");
    let after_revoke_ct = human.encrypt("ProjectX after revoke").await;
    post_wire(
        &app,
        &owner_token,
        owner_client,
        &room_id,
        human.epoch,
        "application",
        &after_revoke_ct,
    )
    .await;
    engine.sync_bot_events(&bot_id).await.unwrap();
    let latest_bot_ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM room_messages WHERE room_id = ? AND sender_type = 'bot' AND bot_id = ? ORDER BY created_at DESC, seq DESC",
    )
    .bind(&room_id)
    .bind(&bot_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(latest_bot_ids, vec![reply_id]);
}
