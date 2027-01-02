use crate::ast::AstNode;
use crate::capsule::{load_capsule, CapsuleBundle};
use crate::config::RuntimeConfig;
use crate::crypto::{
    decrypt_from_user, decrypt_state_json_with_seed, encrypt_state_json_with_seed, open_command_payload,
};
use crate::interpreter::{
    default_context, render_value, CommandInvocation, ExecError, Host, Interpreter, RunOutcome,
};
use crate::keystore::{encode_seed, EncryptedKeystore, KeystoreError, StoredBot};
use crate::keys::BotKeys;
use crate::mls::{
    bot_client_id, decode_base64_any, decode_plaintext, mls_database_path, remove_database,
    MlsBotRuntime, MlsDecodedMessage, MlsError, MlsStreamDecrypt, MlsSyncOutcome,
    ATOLL_MLS_CIPHERSUITE_ID, KEY_PACKAGE_TARGET,
};
use crate::runtime_host::RuntimeHost;
use crate::server_api::{ApiError, ControlMessage, RuntimeJob, ServerApi};
use crate::watch::{watch_pattern_matches, WatchMessage};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use bot_proto::crypto::SealedEnvelope;
use bot_proto::signing::SignedEventEnvelope;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

pub const RUNTIME_VERSION: &str = "0.2.0";
pub const SUPPORTED_CATALOG_VERSION: &str = "1.0";

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("keystore error: {0}")]
    Keystore(#[from] KeystoreError),
    #[error("server API error: {0}")]
    Api(#[from] ApiError),
    #[error("missing configuration: {0}")]
    MissingConfig(&'static str),
    #[error("cache/load error: {0}")]
    Cache(String),
    #[error("event execution error: {0}")]
    Execution(String),
    #[error("websocket error: {0}")]
    WebSocket(String),
    #[error("mls error: {0}")]
    Mls(#[from] MlsError),
}

#[derive(Debug, Clone)]
struct GrantMlsState {
    room_id: String,
    active: bool,
    read_content: bool,
    mls_state: String,
}

fn grant_mls_enabled(me: &Value) -> Option<bool> {
    me.get("mls_content_enabled")
        .or_else(|| me.get("mlsContentEnabled"))
        .and_then(Value::as_bool)
}

fn grant_mls_domain(me: &Value) -> Option<String> {
    me.get("mls_domain")
        .or_else(|| me.get("mlsDomain"))
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn parse_active_grant_scopes(me: &Value) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    let Some(grants) = me.get("grants").and_then(Value::as_array) else {
        return out;
    };
    for grant in grants {
        if grant.get("status").and_then(Value::as_str) != Some("active") {
            continue;
        }
        let Some(room_id) = grant.get("roomId").and_then(Value::as_str) else {
            continue;
        };
        let scopes = grant
            .get("scopes")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        out.entry(room_id.to_string()).or_insert(scopes);
    }
    out
}

fn parse_grant_mls_states(me: &Value) -> Vec<GrantMlsState> {
    let mut out = Vec::new();
    let Some(grants) = me.get("grants").and_then(Value::as_array) else {
        return out;
    };
    for grant in grants {
        let Some(room_id) = grant.get("roomId").and_then(Value::as_str) else {
            continue;
        };
        let active = grant.get("status").and_then(Value::as_str) == Some("active");
        let read_content = grant
            .get("scopes")
            .and_then(Value::as_array)
            .map(|scopes| scopes.iter().any(|s| s.as_str() == Some("read_content")))
            .unwrap_or(false);
        let mls_state = grant
            .get("mlsState")
            .and_then(Value::as_str)
            .unwrap_or("none")
            .to_string();
        out.push(GrantMlsState {
            room_id: room_id.to_string(),
            active,
            read_content,
            mls_state,
        });
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredContinuation {
    pub correlation_key: String,
    pub kind: String,
    pub node_id: String,
    pub room_id: String,
    pub vars: serde_json::Map<String, Value>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub actor: Option<Value>,
    #[serde(default)]
    pub command: Option<CommandInvocation>,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub locale: Option<String>,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
}

pub struct RuntimeEngine {
    pub config: RuntimeConfig,
    pub api: ServerApi,
    pub keystore: EncryptedKeystore,
    pub capsules: HashMap<String, CapsuleBundle>,
    pub dead_letters: Vec<String>,
    failures: HashMap<String, u32>,
    mls_runtimes: HashMap<String, std::sync::Arc<tokio::sync::Mutex<MlsBotRuntime>>>,
}

impl RuntimeEngine {
    pub fn new(config: RuntimeConfig, api: ServerApi, keystore: EncryptedKeystore) -> Self {
        Self {
            config,
            api,
            keystore,
            capsules: HashMap::new(),
            dead_letters: Vec::new(),
            failures: HashMap::new(),
            mls_runtimes: HashMap::new(),
        }
    }

    pub fn from_config(config: RuntimeConfig) -> Result<Self, RuntimeError> {
        let api = ServerApi::new(&config.server_url);
        let keystore =
            EncryptedKeystore::load_or_create(&config.keystore_path, config.master_key)?;
        Ok(Self::new(config, api, keystore))
    }

    pub async fn ensure_enrolled(&mut self) -> Result<(), RuntimeError> {
        if self.keystore.data().runtime_token.is_some() {
            return Ok(());
        }
        let token = self
            .config
            .enrollment_token
            .clone()
            .ok_or(RuntimeError::MissingConfig("enrollment_token"))?;
        let resp = self
            .api
            .enroll(&token, self.config.runtime_id.as_deref())
            .await?;
        let data = self.keystore.data_mut();
        data.runtime_id = Some(resp.runtime_id);
        data.runtime_token = Some(resp.runtime_token);
        data.server_signing_key = Some(resp.server_signing_key);
        data.server_signing_key_id = Some(resp.server_signing_key_id);
        self.keystore.save()?;
        Ok(())
    }

    pub fn runtime_token(&self) -> Option<&str> {
        self.keystore.data().runtime_token.as_deref()
    }

    pub fn server_signing_key(&self) -> Option<&str> {
        self.keystore.data().server_signing_key.as_deref()
    }

    /// For tests that inject a server key directly.
    pub fn set_server_signing_key(&mut self, key: String) {
        self.keystore.data_mut().server_signing_key = Some(key);
    }

    pub async fn handle_job(&mut self, job: RuntimeJob) -> Result<(), RuntimeError> {
        let runtime_token = self
            .keystore
            .data()
            .runtime_token
            .clone()
            .ok_or(RuntimeError::MissingConfig("runtime_token"))?;
        match job.kind.as_str() {
            "runtime.provision_bot" => {
                let bot_id = job
                    .bot_id
                    .clone()
                    .or_else(|| job.payload.get("botId").and_then(Value::as_str).map(str::to_string))
                    .ok_or(RuntimeError::MissingConfig("job.bot_id"))?;
                let capsule_id = job
                    .payload
                    .get("capsuleId")
                    .or_else(|| job.payload.get("capsule_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let nonce = job
                    .payload
                    .get("nonce")
                    .and_then(Value::as_str)
                    .ok_or(RuntimeError::MissingConfig("job.nonce"))?
                    .to_string();
                let keys = BotKeys::generate();
                let pubkeys = keys.public_keys();
                let proof = keys.sign(nonce.as_bytes());
                let mls_content_enabled = job
                    .payload
                    .get("mlsContentEnabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let mls_domain = job
                    .payload
                    .get("mlsDomain")
                    .and_then(Value::as_str)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty());
                let resp = self
                    .api
                    .submit_bot_keys(
                        &runtime_token,
                        &bot_id,
                        &json!({
                            "bot_identity_pubkey": pubkeys.identity_pubkey,
                            "bot_command_pubkey": pubkeys.command_pubkey,
                            "proof": proof,
                            "version": 1
                        }),
                    )
                    .await?;
                self.remove_bot_mls_storage(&bot_id)?;
                self.keystore.put_bot(StoredBot {
                    bot_id: bot_id.clone(),
                    capsule_id,
                    identity_seed: encode_seed(&keys.identity_seed),
                    command_seed: encode_seed(&keys.command_seed),
                    bot_token: resp.bot_token,
                    active_version_id: None,
                    active_version: None,
                    event_cursor: 0,
                    dedupe_event_ids: Vec::new(),
                    continuation_json: None,
                    state_seed: Some(encode_seed(&keys.command_seed)),
                    key_bundle_version: 1,
                    mls_domain,
                    mls_content_enabled,
                    ..Default::default()
                })?;
                let _ = self.api.ack_job(&runtime_token, &job.id).await;
                Ok(())
            }
            "runtime.activate_capsule_version" => {
                let bot_id = job
                    .bot_id
                    .clone()
                    .or_else(|| job.payload.get("botId").and_then(Value::as_str).map(str::to_string))
                    .ok_or(RuntimeError::MissingConfig("job.bot_id"))?;
                let version_id = job
                    .capsule_version_id
                    .clone()
                    .or_else(|| job.payload.get("versionId").and_then(Value::as_str).map(str::to_string));
                let version = job
                    .payload
                    .get("version")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .ok_or(RuntimeError::MissingConfig("job.version"))?;
                let bot = self
                    .keystore
                    .data()
                    .bots
                    .get(&bot_id)
                    .cloned()
                    .ok_or(RuntimeError::MissingConfig("bot"))?;
                let (bundle, _ast) = self.fetch_capsule_for_bot_version(&bot, &version).await?;
                let previous_version = bot.active_version.clone();
                if let Some(previous) = previous_version.as_deref() {
                    if previous != version {
                        let (old_bundle, _) =
                            self.fetch_capsule_for_bot_version(&bot, previous).await?;
                        self.apply_migrations(&bot, &old_bundle, &bundle, &version)
                            .await?;
                    }
                } else {
                    self.seed_initial_state(&bot, &bundle).await?;
                }
                self.capsules.insert(version.clone(), bundle);
                let mls_content_enabled = job
                    .payload
                    .get("mlsContentEnabled")
                    .and_then(Value::as_bool);
                let mls_domain = job
                    .payload
                    .get("mlsDomain")
                    .and_then(Value::as_str)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty());
                if let Some(stored) = self.keystore.data_mut().bots.get_mut(&bot_id) {
                    stored.active_version_id = version_id;
                    stored.active_version = Some(version);
                    if let Some(enabled) = mls_content_enabled {
                        stored.mls_content_enabled = enabled;
                    }
                    if mls_domain.is_some() {
                        stored.mls_domain = mls_domain;
                    }
                    self.keystore.save()?;
                }
                let _ = self.api.ack_job(&runtime_token, &job.id).await;
                Ok(())
            }
            "runtime.revoke_bot" => {
                if let Some(bot_id) = job.bot_id.clone() {
                    self.remove_bot_mls_storage(&bot_id)?;
                    self.keystore.remove_bot(&bot_id)?;
                    self.capsules.remove(&bot_id);
                }
                let _ = self.api.ack_job(&runtime_token, &job.id).await;
                Ok(())
            }
            _ => {
                let _ = self.api.ack_job(&runtime_token, &job.id).await;
                Ok(())
            }
        }
    }


    /// Rotate the bot's identity/command keys while preserving its stable
    /// state-encryption seed, and replace its bot API credential.
    pub async fn rotate_bot_keys(&mut self, bot_id: &str) -> Result<u64, RuntimeError> {
        let runtime_token = self
            .keystore
            .data()
            .runtime_token
            .clone()
            .ok_or(RuntimeError::MissingConfig("runtime_token"))?;
        let mut bot = self
            .keystore
            .data()
            .bots
            .get(bot_id)
            .cloned()
            .ok_or(RuntimeError::MissingConfig("bot"))?;
        let old_keys = bot.keys()?;
        let next_version = bot.key_bundle_version.max(1) + 1;
        let new_keys = BotKeys::generate();
        let pubkeys = new_keys.public_keys();
        let challenge = format!("atoll-bot-key-rotate-v1\0{bot_id}\0{next_version}");
        let proof = new_keys.sign(challenge.as_bytes());
        let resp = self
            .api
            .rotate_bot_keys(
                &runtime_token,
                bot_id,
                &json!({
                    "bot_identity_pubkey": pubkeys.identity_pubkey,
                    "bot_command_pubkey": pubkeys.command_pubkey,
                    "proof": proof,
                    "version": next_version
                }),
            )
            .await?;
        if bot.state_seed.is_none() {
            bot.state_seed = Some(encode_seed(&old_keys.command_seed));
        }
        bot.identity_seed = encode_seed(&new_keys.identity_seed);
        bot.command_seed = encode_seed(&new_keys.command_seed);
        bot.bot_token = resp.bot_token;
        bot.key_bundle_version = resp.version;
        self.keystore.put_bot(bot)?;
        // MLS key rotation keeps the stable CoreCrypto client id but rotates
        // credential/KeyPackage material, so all local groups/cached history
        // keys are reset. Server-side repair pending-adds are already queued.
        self.remove_bot_mls_storage(bot_id)?;
        if self.config.mls_content_enabled {
            if let Err(err) = self.sync_bot_mls(bot_id).await {
                eprintln!("bot runtime mls key rotation sync failed for {bot_id}: {err}");
            }
        }
        Ok(resp.version)
    }

    fn remove_bot_mls_storage(&mut self, bot_id: &str) -> Result<(), RuntimeError> {
        self.mls_runtimes.remove(bot_id);
        let path = mls_database_path(&self.config.keystore_path, bot_id);
        remove_database(&path);
        if let Some(stored) = self.keystore.data_mut().bots.get_mut(bot_id) {
            stored.mls_database_key = None;
            stored.mls_joined_rooms.clear();
            stored.content_cursors.clear();
            stored.room_history_keys.clear();
            stored.mls_processed_welcomes.clear();
        }
        self.keystore.save()?;
        Ok(())
    }

    async fn ensure_mls_runtime(
        &mut self,
        bot_id: &str,
        bot: &StoredBot,
    ) -> Result<std::sync::Arc<tokio::sync::Mutex<MlsBotRuntime>>, RuntimeError> {
        if let Some(existing) = self.mls_runtimes.get(bot_id).cloned() {
            {
                let mut ctx = existing.lock().await;
                ctx.server_enabled = bot.mls_content_enabled;
                if let Some(domain) = bot.mls_domain.as_deref() {
                    if ctx
                        .domain
                        .as_deref()
                        .is_some_and(|current| current != domain)
                    {
                        ctx.reset_storage();
                    }
                    ctx.domain = Some(domain.to_string());
                }
            }
            return Ok(existing);
        }
        let runtime = MlsBotRuntime::from_stored(
            bot_id,
            &self.config.keystore_path,
            bot,
        )?;
        let arc = std::sync::Arc::new(tokio::sync::Mutex::new(runtime));
        self.mls_runtimes.insert(bot_id.to_string(), arc.clone());
        Ok(arc)
    }

    async fn flush_mls_runtime(&mut self, bot_id: &str) -> Result<(), RuntimeError> {
        let Some(ctx_arc) = self.mls_runtimes.get(bot_id).cloned() else {
            return Ok(());
        };
        let ctx = ctx_arc.lock().await;
        if let Some(stored) = self.keystore.data_mut().bots.get_mut(bot_id) {
            ctx.apply_to(stored);
        }
        drop(ctx);
        self.keystore.save()?;
        Ok(())
    }

    async fn maintain_bot_key_package(
        &self,
        bot_id: &str,
        token: &str,
        ctx_arc: &std::sync::Arc<tokio::sync::Mutex<MlsBotRuntime>>,
        outcome: &mut MlsSyncOutcome,
    ) -> Result<(), RuntimeError> {
        for _ in 0..2 {
            let count = self.api.bot_keypackages_count(token).await?;
            let total = count.get("total").and_then(Value::as_u64).unwrap_or(0);
            if total >= KEY_PACKAGE_TARGET {
                break;
            }
            let key_package = {
                let mut ctx = ctx_arc.lock().await;
                let client = ctx.client().await?;
                client.generate_key_package().await?
            };
            if key_package.is_empty() {
                return Err(MlsError::InvalidKeyPackage.into());
            }
            let payload = json!({
                "packages": [{
                    "client_id": bot_client_id(bot_id),
                    "cipher_suite": ATOLL_MLS_CIPHERSUITE_ID,
                    "key_package_data": STANDARD.encode(&key_package),
                    "is_last_resort": false
                }]
            });
            let response = self.api.upload_bot_keypackages(token, payload).await?;
            outcome.key_package_uploaded = true;
            let remaining = response
                .get("unconsumed_count")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            if remaining >= KEY_PACKAGE_TARGET {
                break;
            }
        }
        Ok(())
    }

    async fn drain_room_content(
        &self,
        token: &str,
        room_id: &str,
        ctx_arc: &std::sync::Arc<tokio::sync::Mutex<MlsBotRuntime>>,
        outcome: &mut MlsSyncOutcome,
    ) -> Result<(), RuntimeError> {
        let mut pages = 0usize;
        loop {
            pages += 1;
            if pages > 100 {
                break;
            }
            let after = {
                let ctx = ctx_arc.lock().await;
                ctx.content_cursors.get(room_id).cloned()
            };
            let page = match self
                .api
                .bot_content(token, room_id, after.as_deref(), 100)
                .await
            {
                Ok(value) => value,
                Err(ApiError::Server { status: 403, .. })
                | Err(ApiError::Server { status: 409, .. }) => return Ok(()),
                Err(err) => return Err(err.into()),
            };
            let messages = page
                .get("messages")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if messages.is_empty() {
                break;
            }
            let mut stop = false;
            let mut failure: Option<MlsError> = None;
            {
                let mut ctx = ctx_arc.lock().await;
                for message in &messages {
                    let id = message
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if id.is_empty() {
                        continue;
                    }
                    let content_type = message
                        .get("content_type")
                        .and_then(Value::as_str)
                        .unwrap_or("application");
                    let ciphertext = message
                        .get("ciphertext")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let bytes = match decode_base64_any(ciphertext) {
                        Ok(bytes) => bytes,
                        Err(err) => {
                            failure = Some(err);
                            break;
                        }
                    };
                    match ctx
                        .decrypt_stream_message(room_id, content_type, &bytes)
                        .await
                    {
                        Ok(MlsStreamDecrypt::Commit { is_active }) => {
                            if !is_active {
                                outcome.removed_rooms.push(room_id.to_string());
                                stop = true;
                                break;
                            }
                        }
                        Ok(MlsStreamDecrypt::Proposal) => {}
                        Ok(MlsStreamDecrypt::Text(text)) => {
                            let decoded = decode_plaintext(text.as_bytes());
                            if let Some(rmk_b64) = decoded.room_key_rmk {
                                if let Ok(rmk) = decode_base64_any(&rmk_b64) {
                                    let _ = ctx.cache_room_history_key_from_rmk(room_id, &rmk);
                                }
                            } else {
                                let attachments = decoded
                                    .attachments
                                    .or_else(|| {
                                        message
                                            .get("attachment_ids")
                                            .filter(|value| !value.is_null())
                                            .cloned()
                                    });
                                outcome.decrypted.push(MlsDecodedMessage {
                                    message_id: id.clone(),
                                    room_id: room_id.to_string(),
                                    sender_type: message
                                        .get("sender_type")
                                        .and_then(Value::as_str)
                                        .unwrap_or("user")
                                        .to_string(),
                                    sender_id: message
                                        .get("sender_id")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string(),
                                    sender_client_id: message
                                        .get("sender_client_id")
                                        .and_then(Value::as_str)
                                        .map(str::to_string),
                                    bot_id: message
                                        .get("bot_id")
                                        .and_then(Value::as_str)
                                        .map(str::to_string),
                                    content_type: content_type.to_string(),
                                    text: decoded.text,
                                    attachments,
                                    epoch: message
                                        .get("epoch")
                                        .and_then(Value::as_i64)
                                        .unwrap_or(0),
                                    seq: message
                                        .get("seq")
                                        .and_then(Value::as_i64)
                                        .unwrap_or(0),
                                    timestamp: message
                                        .get("created_at")
                                        .and_then(Value::as_str)
                                        .map(str::to_string),
                                    reply_to: message
                                        .get("reply_to")
                                        .and_then(Value::as_str)
                                        .map(str::to_string),
                                });
                            }
                        }
                        Err(err) => {
                            failure = Some(err);
                            break;
                        }
                    }
                    ctx.content_cursors.insert(room_id.to_string(), id);
                }
            }
            if let Some(err) = failure {
                let detail: String = format!("content_decrypt_failed: {err}")
                    .chars()
                    .take(256)
                    .collect();
                let _ = self
                    .api
                    .request_bot_self_repair(token, room_id, &detail)
                    .await;
                if !outcome.repaired_rooms.iter().any(|room| room == room_id) {
                    outcome.repaired_rooms.push(room_id.to_string());
                }
                return Ok(());
            }
            if stop {
                return Ok(());
            }
            let has_more = page
                .get("has_more")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !has_more {
                break;
            }
        }
        Ok(())
    }

    async fn sync_bot_mls_inner(&mut self, bot_id: &str) -> Result<MlsSyncOutcome, RuntimeError> {
        let mut bot = self
            .keystore
            .data()
            .bots
            .get(bot_id)
            .cloned()
            .ok_or(RuntimeError::MissingConfig("bot"))?;
        let token = bot.bot_token.clone();
        if token.is_empty() {
            return Ok(MlsSyncOutcome::default());
        }
        let me = self.api.bot_me(&token).await?;
        let server_enabled = grant_mls_enabled(&me).unwrap_or(false);
        let server_domain = grant_mls_domain(&me);
        bot.mls_content_enabled = server_enabled;
        if let Some(domain) = server_domain.as_deref() {
            bot.mls_domain = Some(domain.to_string());
        }
        if let Some(stored) = self.keystore.data_mut().bots.get_mut(bot_id) {
            stored.mls_content_enabled = bot.mls_content_enabled;
            stored.mls_domain = bot.mls_domain.clone();
        }
        self.keystore.save()?;
        if !server_enabled {
            return Ok(MlsSyncOutcome::default());
        }
        let domain = bot
            .mls_domain
            .clone()
            .ok_or(MlsError::MissingDomain)?;
        let ctx_arc = self.ensure_mls_runtime(bot_id, &bot).await?;
        {
            let mut ctx = ctx_arc.lock().await;
            if ctx
                .domain
                .as_deref()
                .is_some_and(|current| current != domain)
            {
                ctx.reset_storage();
            }
            ctx.server_enabled = true;
            ctx.domain = Some(domain);
        }
        let grants = parse_grant_mls_states(&me);
        let mut outcome = MlsSyncOutcome {
            enabled: true,
            ..Default::default()
        };

        // Reconcile revocations / read_content removal and stale membership
        // generations. A revoked room's cached history key is wiped immediately.
        {
            let mut ctx = ctx_arc.lock().await;
            let mut local_rooms: HashSet<String> = HashSet::new();
            local_rooms.extend(ctx.joined_rooms.iter().cloned());
            local_rooms.extend(ctx.content_cursors.keys().cloned());
            local_rooms.extend(ctx.room_history_keys.keys().cloned());
            let mut local_rooms: Vec<String> = local_rooms.into_iter().collect();
            local_rooms.sort();
            for room_id in local_rooms {
                let grant = grants.iter().find(|g| g.room_id == room_id);
                let allowed = grant
                    .map(|g| g.active && g.read_content)
                    .unwrap_or(false);
                if !allowed {
                    if let Ok(client) = ctx.client().await {
                        let _ = client.wipe_room(&room_id).await;
                    }
                    ctx.clear_room_state(&room_id);
                    outcome.revoked_rooms.push(room_id);
                } else if ctx.joined_rooms.contains(&room_id) {
                    if let Some(grant) = grant {
                        if matches!(
                            grant.mls_state.as_str(),
                            "none" | "key-package-ready" | "pending-add" | "removed"
                        ) {
                            if let Ok(client) = ctx.client().await {
                                let _ = client.wipe_room(&room_id).await;
                            }
                            ctx.clear_room_state(&room_id);
                        }
                    }
                }
            }
        }

        self.maintain_bot_key_package(bot_id, &token, &ctx_arc, &mut outcome)
            .await?;

        // Process pending bot Welcomes.
        let welcome_list = self.api.list_bot_welcomes(&token).await?;
        let welcome_items = welcome_list
            .get("welcomes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for item in welcome_items {
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if id.is_empty() {
                continue;
            }
            let recipient = item
                .get("recipient_client_id")
                .and_then(Value::as_str)
                .unwrap_or("");
            if recipient != bot_client_id(bot_id) {
                continue;
            }
            let detail = match self.api.get_bot_welcome(&token, &id).await {
                Ok(detail) => detail,
                Err(_) => continue,
            };
            let room_id = detail
                .get("room_id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if room_id.is_empty() {
                continue;
            }
            let allowed = grants
                .iter()
                .find(|g| g.room_id == room_id)
                .map(|g| g.active && g.read_content)
                .unwrap_or(false);
            if !allowed {
                continue;
            }
            let welcome_b64 = detail
                .get("welcome_data")
                .and_then(Value::as_str)
                .unwrap_or("");
            let welcome_bytes = decode_base64_any(welcome_b64)?;
            {
                let mut ctx = ctx_arc.lock().await;
                let client = ctx.client().await?;
                let exists = client.conversation_exists(&room_id).await?;
                let already_processed = ctx.processed_welcomes.contains(&id);
                if !(already_processed && exists) {
                    ctx.process_welcome(&room_id, &welcome_bytes).await?;
                    ctx.mark_welcome_processed(&id);
                    if !outcome.joined_rooms.iter().any(|room| room == &room_id) {
                        outcome.joined_rooms.push(room_id.clone());
                    }
                }
            }
            match self.api.consume_bot_welcome(&token, &id).await {
                Ok(_) => {}
                Err(ApiError::Server { status: 404, .. })
                | Err(ApiError::Server { status: 409, .. }) => {}
                Err(err) => return Err(err.into()),
            }
        }

        self.maintain_bot_key_package(bot_id, &token, &ctx_arc, &mut outcome)
            .await?;

        // Drain content streams for active read_content rooms that are joined
        // locally (including rooms joined in this cycle).
        let active_rooms: Vec<String> = grants
            .iter()
            .filter(|g| g.active && g.read_content)
            .map(|g| g.room_id.clone())
            .collect();
        for room_id in active_rooms {
            let joined = {
                let ctx = ctx_arc.lock().await;
                ctx.joined_rooms.contains(&room_id)
            };
            if joined {
                self.drain_room_content(&token, &room_id, &ctx_arc, &mut outcome)
                    .await?;
            }
        }

        // Self-repair rooms the server believes are joined while local group
        // state is missing, and surface repeated failures through server health.
        for grant in grants
            .iter()
            .filter(|g| g.active && g.read_content && g.mls_state == "joined")
        {
            if outcome.joined_rooms.iter().any(|room| room == &grant.room_id) {
                continue;
            }
            let needs_repair = {
                let mut ctx = ctx_arc.lock().await;
                let local_joined = ctx.joined_rooms.contains(&grant.room_id);
                if !local_joined {
                    true
                } else {
                    match ctx.client().await {
                        Ok(client) => !client
                            .conversation_exists(&grant.room_id)
                            .await
                            .unwrap_or(false),
                        Err(_) => true,
                    }
                }
            };
            if needs_repair {
                let _ = self
                    .api
                    .request_bot_self_repair(
                        &token,
                        &grant.room_id,
                        "local_group_missing",
                    )
                    .await;
                if !outcome.repaired_rooms.iter().any(|room| room == &grant.room_id) {
                    outcome.repaired_rooms.push(grant.room_id.clone());
                }
                let mut ctx = ctx_arc.lock().await;
                ctx.clear_room_state(&grant.room_id);
            }
        }

        self.maintain_bot_key_package(bot_id, &token, &ctx_arc, &mut outcome)
            .await?;
        Ok(outcome)
    }

    /// Runs the runtime's bot MLS reconciliation: key package maintenance,
    /// Welcome join/consume, content catch-up and self-repair.
    pub async fn sync_bot_mls(&mut self, bot_id: &str) -> Result<MlsSyncOutcome, RuntimeError> {
        if !self.config.mls_content_enabled {
            return Ok(MlsSyncOutcome::default());
        }
        let result = self.sync_bot_mls_inner(bot_id).await;
        let flush = self.flush_mls_runtime(bot_id).await;
        match (result, flush) {
            (Err(err), _) => Err(err),
            (Ok(outcome), Err(err)) => {
                let _ = outcome;
                Err(err)
            }
            (Ok(outcome), Ok(())) => {
                if !outcome.decrypted.is_empty() {
                    if let Err(err) = self
                        .process_decrypted_messages(bot_id, &outcome.decrypted)
                        .await
                    {
                        eprintln!(
                            "bot runtime watch-pattern dispatch failed for {bot_id}: {err}"
                        );
                    }
                }
                Ok(outcome)
            }
        }
    }

    async fn process_decrypted_messages(
        &mut self,
        bot_id: &str,
        messages: &[MlsDecodedMessage],
    ) -> Result<usize, RuntimeError> {
        if messages.is_empty() {
            return Ok(0);
        }
        let mut bot = self
            .keystore
            .data()
            .bots
            .get(bot_id)
            .cloned()
            .ok_or(RuntimeError::MissingConfig("bot"))?;
        let me = self.api.bot_me(&bot.bot_token).await?;
        if let Some(version) = me
            .get("active_version")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
        {
            bot.active_version = Some(version.to_string());
        }
        let Some(version) = bot.active_version.clone() else {
            return Ok(0);
        };
        let scopes_by_room = parse_active_grant_scopes(&me);
        let owner_user_id = me
            .get("owner_user_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let (bundle, ast) = self
            .load_capsule_for_bot_version(&bot, Some(version.as_str()))
            .await?;
        let keys = bot.keys()?;
        let state_seed = bot.state_secret()?;
        let mls_runtime = self.mls_runtimes.get(bot_id).cloned();
        let mut processed = 0usize;
        let mut stored_continuation: Option<String> = None;
        'messages: for decoded in messages {
            let room_scopes = scopes_by_room
                .get(&decoded.room_id)
                .cloned()
                .unwrap_or_default();
            if !room_scopes.iter().any(|scope| scope == "read_content") {
                continue;
            }
            let watch_message = WatchMessage::from_decoded(decoded);
            let actor = if decoded.sender_type == "bot" {
                json!({
                    "kind": "bot",
                    "id": decoded.sender_id,
                    "roles": [],
                    "chain": []
                })
            } else {
                json!({
                    "kind": "user",
                    "id": decoded.sender_id,
                    "roles": [],
                    "chain": []
                })
            };
            let event_value = watch_message.event_value(bot_id, &actor);
            let bot_meta = json!({
                "id": bot.bot_id,
                "capsule_id": bot.capsule_id,
                "handle": "",
                "version": version,
                "config": bundle.config
            });
            for node in &ast.nodes {
                if node.kind != "watch-pattern" || node.disabled || node.children.is_empty() {
                    continue;
                }
                let mut ctx = default_context(
                    bot_meta.clone(),
                    event_value.clone(),
                    actor.clone(),
                    decoded.room_id.clone(),
                    None,
                    None,
                    None,
                );
                ctx.granted_capabilities = Some(room_scopes.clone());
                let rendered_config = render_value(&node.config, &ctx.template_root());
                let Some(matched) =
                    watch_pattern_matches(&rendered_config, &watch_message)
                else {
                    continue;
                };
                ctx.vars.insert("match".to_string(), json!(matched));
                ctx.vars.insert(
                    "message".to_string(),
                    event_value
                        .get("payload")
                        .cloned()
                        .unwrap_or(Value::Null),
                );
                let host = RuntimeHost {
                    api: self.api.clone(),
                    bot_token: bot.bot_token.clone(),
                    bot_id: bot.bot_id.clone(),
                    capsule_id: bot.capsule_id.clone(),
                    version: version.clone(),
                    keys: keys.clone(),
                    state_seed,
                    owner_user_id: owner_user_id.clone(),
                    actor_user_id: decoded.sender_id.clone(),
                    room_id: decoded.room_id.clone(),
                    surface_sequences: std::sync::Mutex::new(HashMap::new()),
                    user_key_cache: std::sync::Mutex::new(HashMap::new()),
                    forced_scope: None,
                    mls_runtime: mls_runtime.clone(),
                };
                let mut interpreter = Interpreter::new(self.config.max_steps_per_event);
                match interpreter
                    .run_nodes(&node.children, &mut ctx, &host, false)
                    .await
                {
                    Ok(outcome) => {
                        processed += 1;
                        if let Some(susp) = outcome.suspended {
                            let cont = StoredContinuation {
                                correlation_key: susp.correlation_key,
                                kind: susp.kind,
                                node_id: susp.node_id,
                                room_id: decoded.room_id.clone(),
                                vars: ctx.vars.clone(),
                                version: Some(version.clone()),
                                actor: Some(actor.clone()),
                                command: None,
                                request_id: None,
                                locale: None,
                                timezone: None,
                                session_id: None,
                            };
                            stored_continuation = Some(
                                serde_json::to_string(&cont).map_err(|e| {
                                    RuntimeError::Execution(e.to_string())
                                })?,
                            );
                            break 'messages;
                        }
                    }
                    Err(err) => {
                        eprintln!(
                            "watch-pattern execution failed for {bot_id} room {}: {err}",
                            decoded.room_id
                        );
                    }
                }
            }
        }
        if stored_continuation.is_some() || bot.active_version.is_some() {
            if let Some(stored) = self.keystore.data_mut().bots.get_mut(bot_id) {
                stored.active_version = bot.active_version.clone();
                if let Some(cont) = stored_continuation {
                    stored.continuation_json = Some(cont);
                }
            }
            self.keystore.save()?;
        }
        Ok(processed)
    }

    /// Engine-side history read used by integration tests and background
    /// reconciliation. Same normalized shape as the runtime `history-read`
    /// primitive, including MLS/ATV2 decryption and repair scheduling.
    pub async fn history_read_for_bot(
        &mut self,
        bot_id: &str,
        room_id: &str,
        limit: i64,
        filters: Value,
    ) -> Result<Value, RuntimeError> {
        let mut bot = self
            .keystore
            .data()
            .bots
            .get(bot_id)
            .cloned()
            .ok_or(RuntimeError::MissingConfig("bot"))?;
        if self.config.mls_content_enabled {
            if let Ok(me) = self.api.bot_me(&bot.bot_token).await {
                if let Some(enabled) = grant_mls_enabled(&me) {
                    bot.mls_content_enabled = enabled;
                }
                if let Some(domain) = grant_mls_domain(&me) {
                    bot.mls_domain = Some(domain);
                }
                if let Some(stored) = self.keystore.data_mut().bots.get_mut(bot_id) {
                    stored.mls_content_enabled = bot.mls_content_enabled;
                    stored.mls_domain = bot.mls_domain.clone();
                }
                self.keystore.save()?;
            }
        }
        let ctx_arc = if self.config.mls_content_enabled
            && bot.mls_content_enabled
            && bot.mls_domain.is_some()
        {
            Some(self.ensure_mls_runtime(bot_id, &bot).await?)
        } else {
            None
        };
        let keys = bot.keys()?;
        let value = self
            .api
            .bot_history(&bot.bot_token, room_id, limit, &filters)
            .await?;
        let rows = value.as_array().cloned().unwrap_or_default();
        let (out, needs_repair) = crate::runtime_host::normalize_history_rows(
            &keys,
            room_id,
            &rows,
            ctx_arc.as_ref(),
        )
        .await;
        if needs_repair {
            let _ = self
                .api
                .request_bot_self_repair(
                    &bot.bot_token,
                    room_id,
                    "history_decrypt_failed",
                )
                .await;
        }
        self.flush_mls_runtime(bot_id).await?;
        Ok(Value::Array(out))
    }

    pub async fn sync_once(&mut self) -> Result<(), RuntimeError> {
        let bot_ids: Vec<String> = self.keystore.data().bots.keys().cloned().collect();
        for bot_id in bot_ids {
            let _ = self.sync_bot_events(&bot_id).await;
        }
        Ok(())
    }

    pub async fn sync_bot_events(&mut self, bot_id: &str) -> Result<usize, RuntimeError> {
        let mut bot = match self.keystore.data().bots.get(bot_id).cloned() {
            Some(b) => b,
            None => return Ok(0),
        };
        if bot.active_version.is_none() {
            if let Ok(me) = self.api.bot_me(&bot.bot_token).await {
                bot.active_version = me
                    .get("active_version")
                    .and_then(Value::as_str)
                    .map(str::to_string);
            }
        }
        let events = self
            .api
            .get_events(&bot.bot_token, bot.event_cursor, 100)
            .await?;
        if events.events.is_empty() {
            if self.config.mls_content_enabled {
                let _ = self.sync_bot_mls(bot_id).await;
            }
            return Ok(0);
        }
        let server_key = self
            .server_signing_key()
            .ok_or(RuntimeError::MissingConfig("server_signing_key"))?
            .to_string();
        let mut processed_seq = bot.event_cursor;
        let mut count = 0usize;
        for envelope in events.events {
            if bot.event_cursor >= envelope.seq as i64 {
                continue;
            }
            if bot.dedupe_event_ids.iter().any(|id| id == &envelope.event_id) {
                processed_seq = processed_seq.max(envelope.seq as i64);
                continue;
            }
            // Signature verification MUST precede execution.
            if bot_proto::signing::verify_envelope(&envelope, &server_key).is_err() {
                // Invalid/tampered envelope is dropped and reported, then skipped.
                processed_seq = processed_seq.max(envelope.seq as i64);
                continue;
            }
            match self.process_event(&mut bot, &envelope).await {
                Ok(()) => {
                    self.failures.remove(&format!("{bot_id}:{}", envelope.event_id));
                    bot.dedupe_event_ids.push(envelope.event_id.clone());
                    if bot.dedupe_event_ids.len() > 256 {
                        let drain = bot.dedupe_event_ids.len() - 256;
                        bot.dedupe_event_ids.drain(0..drain);
                    }
                    processed_seq = processed_seq.max(envelope.seq as i64);
                    count += 1;
                    // Reset consecutive-failure tracking server-side on success.
                    let _ = self
                        .api
                        .report_event_outcome(
                            &bot.bot_token,
                            &json!({
                                "event_id": envelope.event_id,
                                "event_seq": envelope.seq,
                                "outcome": "processed",
                                "attempts": 1
                            }),
                        )
                        .await;
                }
                Err(err) => {
                    let key = format!("{bot_id}:{}", envelope.event_id);
                    let attempts = {
                        let counter = self.failures.entry(key.clone()).or_insert(0);
                        *counter += 1;
                        *counter
                    };
                    let dead_letter = attempts >= 3;
                    if dead_letter {
                        // Bounded retry exhausted: dead-letter and advance to avoid
                        // permanently blocking the bot's event stream.
                        if !self.dead_letters.contains(&envelope.event_id) {
                            self.dead_letters.push(envelope.event_id.clone());
                        }
                        self.failures.remove(&key);
                        processed_seq = processed_seq.max(envelope.seq as i64);
                    }
                    let (error_code, message) = runtime_failure_details(&err);
                    let outcome = if dead_letter { "dead_letter" } else { "failed" };
                    let response = self
                        .api
                        .report_event_outcome(
                            &bot.bot_token,
                            &json!({
                                "event_id": envelope.event_id,
                                "event_seq": envelope.seq,
                                "outcome": outcome,
                                "attempts": attempts,
                                "error_code": error_code,
                                "message": message
                            }),
                        )
                        .await
                        .ok();
                    let auto_suspended = response
                        .as_ref()
                        .and_then(|v| v.get("autoSuspended"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if !dead_letter || auto_suspended {
                        break;
                    }
                }
            }
        }
        if processed_seq > bot.event_cursor {
            if let Some(stored) = self.keystore.data_mut().bots.get_mut(bot_id) {
                stored.event_cursor = processed_seq;
                stored.dedupe_event_ids = bot.dedupe_event_ids.clone();
                stored.active_version = bot.active_version.clone();
                stored.continuation_json = bot.continuation_json.clone();
            }
            self.keystore.save()?;
            let _ = self.api.ack_events(&bot.bot_token, processed_seq).await;
        }
        if self.config.mls_content_enabled {
            let _ = self.flush_mls_runtime(bot_id).await;
            let _ = self.sync_bot_mls(bot_id).await;
        }
        Ok(count)
    }

    async fn fetch_capsule_for_bot_version(
        &self,
        bot: &StoredBot,
        version: &str,
    ) -> Result<(CapsuleBundle, crate::ast::BotAst), RuntimeError> {
        let bundle_value = self
            .api
            .bot_bundle(&bot.bot_token, &bot.capsule_id, version)
            .await?;
        let min_runtime = bundle_value
            .get("minRuntimeVersion")
            .and_then(Value::as_str)
            .unwrap_or("0.1.0");
        let min_catalog = bundle_value
            .get("minCatalogVersion")
            .and_then(Value::as_str)
            .unwrap_or("1.0");
        let encrypted = bundle_value.get("encrypted").cloned().unwrap_or(Value::Null);
        let keys = bot.keys()?;
        load_capsule(
            &encrypted,
            &keys,
            min_runtime,
            min_catalog,
            RUNTIME_VERSION,
            SUPPORTED_CATALOG_VERSION,
            self.config.max_nodes,
            self.config.max_depth,
        )
        .map_err(|e| RuntimeError::Cache(e.to_string()))
    }

    async fn load_capsule_for_bot_version(
        &mut self,
        bot: &StoredBot,
        pinned_version: Option<&str>,
    ) -> Result<(CapsuleBundle, crate::ast::BotAst), RuntimeError> {
        let version = pinned_version
            .map(str::to_string)
            .or_else(|| bot.active_version.clone())
            .ok_or(RuntimeError::MissingConfig("active_version"))?;
        let (bundle, ast) = self.fetch_capsule_for_bot_version(bot, &version).await?;
        self.capsules.insert(version, bundle.clone());
        Ok((bundle, ast))
    }

    fn state_schema_versions(bundle: &CapsuleBundle) -> Result<HashMap<String, i64>, RuntimeError> {
        let mut out = HashMap::new();
        if let Some(items) = bundle.ast.get("stateSchemas").and_then(Value::as_array) {
            for item in items {
                let namespace = item
                    .get("namespace")
                    .and_then(Value::as_str)
                    .ok_or_else(|| RuntimeError::Execution("invalid state schema".into()))?;
                let version = item
                    .get("version")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| RuntimeError::Execution("invalid state schema version".into()))?;
                out.insert(namespace.to_string(), version);
            }
        }
        Ok(out)
    }

    async fn seed_initial_state(
        &self,
        bot: &StoredBot,
        bundle: &CapsuleBundle,
    ) -> Result<(), RuntimeError> {
        let entries = parse_initial_state_entries(&bundle.initial_state)?;
        if entries.is_empty() {
            return Ok(());
        }
        let state_seed = bot.state_secret()?;
        for (scope, namespace, key, value) in entries {
            let ciphertext = encrypt_state_json_with_seed(&state_seed, &bot.bot_id, &value)
                .map_err(|e| RuntimeError::Execution(e.to_string()))?;
            if scope == "bot" {
                self.api
                    .state_activate_put(&bot.bot_token, &namespace, &key, &ciphertext)
                    .await?;
            } else {
                self.api
                    .state_put(&bot.bot_token, &scope, &namespace, &key, &ciphertext, None, None)
                    .await?;
            }
        }
        Ok(())
    }

    async fn snapshot_partition(
        &self,
        bot: &StoredBot,
        scope: &str,
        namespace: &str,
    ) -> Result<HashMap<String, Value>, RuntimeError> {
        let state_seed = bot.state_secret()?;
        let value = self
            .api
            .state_list(&bot.bot_token, scope, namespace, None, 500)
            .await?;
        let mut backup = HashMap::new();
        if let Some(records) = value.get("records").and_then(Value::as_array) {
            for record in records {
                let key = record
                    .get("key")
                    .and_then(Value::as_str)
                    .ok_or_else(|| RuntimeError::Execution("state record missing key".into()))?;
                let ciphertext = record
                    .get("value_ciphertext")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let decrypted =
                    decrypt_state_json_with_seed(&state_seed, &bot.bot_id, ciphertext)
                        .map_err(|e| RuntimeError::Execution(e.to_string()))?;
                backup.insert(key.to_string(), decrypted);
            }
        }
        Ok(backup)
    }

    async fn restore_partition(
        &self,
        bot: &StoredBot,
        scope: &str,
        namespace: &str,
        backup: &HashMap<String, Value>,
    ) -> Result<(), RuntimeError> {
        let current = self.snapshot_partition(bot, scope, namespace).await?;
        for key in current.keys() {
            if !backup.contains_key(key) {
                let _ = self
                    .api
                    .state_delete(&bot.bot_token, scope, namespace, key, None)
                    .await;
            }
        }
        let state_seed = bot.state_secret()?;
        for (key, value) in backup {
            let ciphertext = encrypt_state_json_with_seed(&state_seed, &bot.bot_id, value)
                .map_err(|e| RuntimeError::Execution(e.to_string()))?;
            let _ = self
                .api
                .state_put(&bot.bot_token, scope, namespace, key, &ciphertext, None, None)
                .await;
        }
        Ok(())
    }

    async fn run_migration_step(
        &self,
        bot: &StoredBot,
        scope: &str,
        version: &str,
        migration: &Value,
    ) -> Result<(), RuntimeError> {
        let steps = migration
            .get("steps")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let synthetic = json!({
            "schemaVersion": "1.0",
            "catalogVersion": "1.0",
            "nodes": [{
                "id": "migration_root",
                "type": "expose-command",
                "config": { "name": "migration" },
                "children": steps
            }]
        });
        let ast = crate::ast::parse_ast(&synthetic, self.config.max_nodes, self.config.max_depth)
            .map_err(|e| RuntimeError::Execution(e.to_string()))?;
        let steps_nodes = ast
            .nodes
            .first()
            .map(|n| n.children.clone())
            .unwrap_or_default();
        let keys = bot.keys()?;
        let state_seed = bot.state_secret()?;
        let room_id = scope
            .strip_prefix("room/")
            .map(str::to_string)
            .or_else(|| {
                scope
                    .strip_prefix("user-room/")
                    .and_then(|rest| rest.split_once('/').map(|(_, r)| r.to_string()))
            })
            .unwrap_or_default();
        let actor_id = scope
            .strip_prefix("user/")
            .map(str::to_string)
            .or_else(|| {
                scope
                    .strip_prefix("user-room/")
                    .and_then(|rest| rest.split_once('/').map(|(u, _)| u.to_string()))
            })
            .unwrap_or_default();
        let host = RuntimeHost {
            api: self.api.clone(),
            bot_token: bot.bot_token.clone(),
            bot_id: bot.bot_id.clone(),
            capsule_id: bot.capsule_id.clone(),
            version: version.to_string(),
            keys,
            state_seed,
            owner_user_id: String::new(),
            actor_user_id: actor_id,
            room_id,
            surface_sequences: std::sync::Mutex::new(HashMap::new()),
            user_key_cache: std::sync::Mutex::new(HashMap::new()),
            forced_scope: Some(scope.to_string()),
            mls_runtime: None,
        };
        let mut ctx = default_context(
            json!({}),
            json!({}),
            json!({"kind": "schedule", "id": "migration", "roles": []}),
            host.room_id.clone(),
            None,
            None,
            None,
        );
        let mut interpreter = Interpreter::new(self.config.max_steps_per_event);
        interpreter
            .run_nodes(&steps_nodes, &mut ctx, &host, false)
            .await
            .map_err(|e| RuntimeError::Execution(e.to_string()))?;
        Ok(())
    }

    async fn apply_migrations(
        &self,
        bot: &StoredBot,
        old_bundle: &CapsuleBundle,
        new_bundle: &CapsuleBundle,
        new_version: &str,
    ) -> Result<(), RuntimeError> {
        let old_versions = Self::state_schema_versions(old_bundle)?;
        let new_versions = Self::state_schema_versions(new_bundle)?;
        let mut namespaces: Vec<String> = new_versions.keys().cloned().collect();
        namespaces.sort();
        let migrations = new_bundle
            .migrations
            .as_slice();
        for namespace in namespaces {
            let new_version_num = new_versions[&namespace];
            let old_version_num = old_versions.get(&namespace).copied().unwrap_or(1);
            if new_version_num < old_version_num {
                return Err(RuntimeError::Execution(format!(
                    "state schema downgrade for {namespace}: {old_version_num}->{new_version_num}"
                )));
            }
            if new_version_num == old_version_num {
                continue;
            }
            let mut chain: Vec<Value> = Vec::new();
            let mut current = old_version_num;
            while current < new_version_num {
                let next = migrations.iter().find(|m| {
                    m.get("namespace").and_then(Value::as_str) == Some(namespace.as_str())
                        && m.get("fromVersion").and_then(Value::as_i64) == Some(current)
                        && m.get("toVersion")
                            .and_then(Value::as_i64)
                            .map(|to| to > current && to <= new_version_num)
                            .unwrap_or(false)
                });
                match next {
                    Some(m) => {
                        current = m.get("toVersion").and_then(Value::as_i64).unwrap();
                        chain.push(m.clone());
                    }
                    None => {
                        return Err(RuntimeError::Execution(format!(
                            "missing state migration for {namespace} at version {current}"
                        )))
                    }
                }
            }
            let mut partitions = self.api.state_partitions(&bot.bot_token, &namespace).await?;
            if partitions.is_empty() {
                partitions.push("bot".to_string());
            }
            partitions.sort();
            partitions.dedup();
            for migration in &chain {
                let from = migration
                    .get("fromVersion")
                    .and_then(Value::as_i64)
                    .unwrap_or(old_version_num);
                let to = migration
                    .get("toVersion")
                    .and_then(Value::as_i64)
                    .unwrap_or(new_version_num);
                let mut backups = HashMap::new();
                for partition in &partitions {
                    backups.insert(
                        partition.clone(),
                        self.snapshot_partition(bot, partition, &namespace).await?,
                    );
                }
                let mut failure: Option<RuntimeError> = None;
                for partition in &partitions {
                    if let Err(err) = self
                        .run_migration_step(bot, partition, new_version, migration)
                        .await
                    {
                        failure = Some(err);
                        break;
                    }
                    if let Err(err) = self
                        .api
                        .state_migrate(&bot.bot_token, partition, &namespace, from, to)
                        .await
                    {
                        failure = Some(RuntimeError::Api(err));
                        break;
                    }
                }
                if let Some(err) = failure {
                    for (partition, backup) in &backups {
                        let _ = self
                            .restore_partition(bot, partition, &namespace, backup)
                            .await;
                    }
                    return Err(err);
                }
            }
        }
        Ok(())
    }

    async fn process_event(
        &mut self,
        bot: &mut StoredBot,
        envelope: &SignedEventEnvelope,
    ) -> Result<(), RuntimeError> {
        let raw_event_type = envelope.event_type.as_str();
        let raw_payload = &envelope.payload;
        let mut pinned_version: Option<String> = None;
        let mut resume_cont: Option<StoredContinuation> = None;
        if matches!(
            raw_event_type,
            "bot.operator_response" | "operator.queue.expired" | "bot.ack_received" | "bot.ack_timeout"
        ) {
            if let Some(cont_raw) = bot.continuation_json.as_deref() {
                if let Ok(cont) = serde_json::from_str::<StoredContinuation>(cont_raw) {
                    let kind_matches = if matches!(
                        raw_event_type,
                        "bot.operator_response" | "operator.queue.expired"
                    ) {
                        cont.kind == "operator_queue"
                    } else {
                        cont.kind == "await_ack"
                    };
                    let correlation_matches = if cont.kind == "operator_queue" {
                        let request_id = raw_payload
                            .get("requestId")
                            .or_else(|| raw_payload.get("queueId"))
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        cont.correlation_key == request_id || request_id.is_empty()
                    } else {
                        raw_payload
                            .get("correlationKey")
                            .and_then(Value::as_str)
                            .map(|key| cont.correlation_key == key)
                            .unwrap_or(true)
                    };
                    if kind_matches && correlation_matches {
                        pinned_version = cont.version.clone();
                        resume_cont = Some(cont);
                    }
                }
            }
        }
        let version = pinned_version
            .clone()
            .or_else(|| bot.active_version.clone())
            .unwrap_or_default();
        let (bundle, ast) = self
            .load_capsule_for_bot_version(bot, Some(version.as_str()))
            .await?;
        let keys = bot.keys()?;
        let state_seed = bot.state_secret()?;
        let mut event_value = serde_json::to_value(envelope).unwrap_or(Value::Null);
        if raw_event_type == "bot.webhook_received" {
            if let Some(body_b64) = raw_payload.get("bodyCiphertext").and_then(Value::as_str) {
                if let Ok(bytes) = URL_SAFE_NO_PAD.decode(body_b64) {
                    event_value["payload"]["body"] =
                        json!(String::from_utf8_lossy(&bytes).to_string());
                }
            }
        }
        let actor = resume_cont
            .as_ref()
            .and_then(|cont| cont.actor.clone())
            .unwrap_or_else(|| serde_json::to_value(&envelope.context.actor).unwrap_or(Value::Null));
        let actor_user_id = actor
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| envelope.context.actor.id.clone());
        let room_id = resume_cont
            .as_ref()
            .map(|cont| cont.room_id.clone())
            .filter(|r| !r.is_empty())
            .unwrap_or_else(|| envelope.context.room_id.clone());
        let bot_me = self.api.bot_me(&bot.bot_token).await.ok();
        if let Some(me) = bot_me.as_ref() {
            let enabled = grant_mls_enabled(me);
            let domain = grant_mls_domain(me);
            let mut changed = false;
            if let Some(enabled) = enabled {
                if bot.mls_content_enabled != enabled {
                    bot.mls_content_enabled = enabled;
                    changed = true;
                }
            }
            if let Some(domain) = domain {
                if bot.mls_domain.as_deref() != Some(domain.as_str()) {
                    bot.mls_domain = Some(domain);
                    changed = true;
                }
            }
            if changed {
                if let Some(stored) = self.keystore.data_mut().bots.get_mut(&bot.bot_id) {
                    stored.mls_content_enabled = bot.mls_content_enabled;
                    stored.mls_domain = bot.mls_domain.clone();
                }
                self.keystore.save()?;
            }
        }
        let mls_runtime = if self.config.mls_content_enabled
            && bot.mls_content_enabled
            && bot.mls_domain.is_some()
        {
            Some(self.ensure_mls_runtime(&bot.bot_id, bot).await?)
        } else {
            None
        };
        let owner_user_id = bot_me
            .as_ref()
            .and_then(|v| v.get("owner_user_id").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        let granted_capabilities = bot_me.as_ref().map(|v| {
            let grants = v
                .get("grants")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let selected = grants
                .iter()
                .find(|grant| {
                    grant.get("status").and_then(Value::as_str) == Some("active")
                        && grant.get("roomId").and_then(Value::as_str) == Some(room_id.as_str())
                })
                .or_else(|| {
                    grants
                        .iter()
                        .find(|grant| grant.get("status").and_then(Value::as_str) == Some("active"))
                });
            selected
                .and_then(|grant| grant.get("scopes").and_then(Value::as_array))
                .map(|scopes| {
                    scopes
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default()
        });
        let bot_meta = json!({
            "id": bot.bot_id,
            "capsule_id": bot.capsule_id,
            "handle": "",
            "version": version,
            "config": bundle.config
        });

        let host = RuntimeHost {
            api: self.api.clone(),
            bot_token: bot.bot_token.clone(),
            bot_id: bot.bot_id.clone(),
            capsule_id: bot.capsule_id.clone(),
            version: version.clone(),
            keys,
            state_seed,
            owner_user_id,
            actor_user_id,
            room_id: room_id.clone(),
            surface_sequences: std::sync::Mutex::new(HashMap::new()),
            user_key_cache: std::sync::Mutex::new(HashMap::new()),
            forced_scope: None,
            mls_runtime,
        };

        let mut ctx = default_context(
            bot_meta,
            event_value.clone(),
            actor,
            room_id.clone(),
            resume_cont.as_ref().and_then(|cont| cont.command.clone()),
            resume_cont
                .as_ref()
                .and_then(|cont| cont.locale.clone())
                .or_else(|| envelope.context.locale.clone()),
            resume_cont
                .as_ref()
                .and_then(|cont| cont.timezone.clone())
                .or_else(|| envelope.context.timezone.clone()),
        );
        ctx.session_id = resume_cont
            .as_ref()
            .and_then(|cont| cont.session_id.clone())
            .or_else(|| envelope.context.session_id.clone());
        ctx.request_id = resume_cont
            .as_ref()
            .and_then(|cont| cont.request_id.clone())
            .or_else(|| envelope.context.request_id.clone());
        if let Some(cont) = &resume_cont {
            ctx.vars = cont.vars.clone();
        }
        ctx.granted_capabilities = granted_capabilities;

        let event_type = raw_event_type;
        let payload = raw_payload;
        let mut roots: Vec<AstNode> = Vec::new();

        match event_type {
            "bot.command_invoked" => {
                let command_id = payload
                    .get("commandId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let ct_b64 = payload
                    .get("ciphertext")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let ct_bytes = URL_SAFE_NO_PAD
                    .decode(ct_b64)
                    .map_err(|_| RuntimeError::Execution("invalid command ciphertext".into()))?;
                let envelope_json: Value = serde_json::from_slice(&ct_bytes)
                    .map_err(|_| RuntimeError::Execution("command ciphertext not JSON envelope".into()))?;
                let sealed: SealedEnvelope = serde_json::from_value(envelope_json)
                    .map_err(|_| RuntimeError::Execution("invalid command envelope".into()))?;
                let command_payload = open_command_payload(&host.keys, &sealed)
                    .map_err(|e| RuntimeError::Execution(e.to_string()))?;
                let action = command_payload
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let args = command_payload.get("args").cloned().unwrap_or(json!({}));
                ctx.command = Some(CommandInvocation {
                    command_id: command_id.clone(),
                    action: action.clone(),
                    args,
                });
                ctx.request_id = Some(command_id.clone());
                let _ = host.api.ack_command(&host.bot_token, &command_id).await;
                for node in &ast.nodes {
                    if node.kind != "expose-command" {
                        continue;
                    }
                    let declared = node
                        .config
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !declared.is_empty() && declared != action {
                        continue;
                    }
                    let required_role = node
                        .config
                        .get("requiredRole")
                        .and_then(Value::as_str);
                    if let Some(required) = required_role {
                        let roles: Vec<String> = ctx
                            .actor
                            .get("roles")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(Value::as_str)
                                    .map(str::to_string)
                                    .collect()
                            })
                            .unwrap_or_default();
                        let role_ok = match required {
                            "owner" => roles.iter().any(|r| r == "owner"),
                            "admin" => roles.iter().any(|r| r == "owner" || r == "admin"),
                            "member" => roles.iter().any(|r| matches!(r.as_str(), "owner" | "admin" | "moderator" | "member")),
                            _ => false,
                        };
                        if !role_ok {
                            return Err(RuntimeError::Execution(format!(
                                "capability denied: role {required} required"
                            )));
                        }
                    }
                    if let Some(invocable) = node.config.get("invocableBy").and_then(Value::as_array) {
                        let actor_kind = ctx
                            .actor
                            .get("kind")
                            .and_then(Value::as_str)
                            .unwrap_or("user");
                        if !invocable.iter().any(|v| v.as_str() == Some(actor_kind))
                            && !invocable.iter().any(|v| v.as_str() == Some("user") && actor_kind == "user")
                        {
                            return Err(RuntimeError::Execution(
                                "capability denied: invocableBy".into(),
                            ));
                        }
                    }
                    roots.push(node.clone());
                }
            }
            "bot.timer_fired" => {
                let timer_id = payload.get("timerId").and_then(Value::as_str).unwrap_or("");
                let timer_name = payload.get("name").and_then(Value::as_str).unwrap_or("");
                for node in &ast.nodes {
                    if !matches!(node.kind.as_str(), "on-timer" | "schedule-task") {
                        continue;
                    }
                    let declared = node
                        .config
                        .get("name")
                        .or_else(|| node.config.get("timerId"))
                        .and_then(Value::as_str);
                    if declared.is_none()
                        || declared == Some(timer_id)
                        || declared == Some(timer_name)
                    {
                        roots.push(node.clone());
                    }
                }
            }
            "bot.webhook_received" => {
                let hook_id = payload.get("hookId").and_then(Value::as_str).unwrap_or("");
                for node in &ast.nodes {
                    if node.kind != "webhook-receive" {
                        continue;
                    }
                    let declared = node
                        .config
                        .get("hookId")
                        .or_else(|| node.config.get("name"))
                        .and_then(Value::as_str);
                    if declared.is_none() || declared == Some("*") || declared == Some(hook_id) {
                        roots.push(node.clone());
                    }
                }
            }
            "bot.operator_response" | "operator.queue.expired" => {
                let request_id = payload
                    .get("requestId")
                    .or_else(|| payload.get("queueId"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(cont_raw) = bot.continuation_json.clone() {
                    if let Ok(cont) = serde_json::from_str::<StoredContinuation>(&cont_raw) {
                        if cont.kind == "operator_queue"
                            && (cont.correlation_key == request_id || request_id.is_empty())
                        {
                            ctx.vars = cont.vars.clone();
                            if event_type == "bot.operator_response" {
                                if let Some(resp_b64) = payload.get("responseCiphertext").and_then(Value::as_str) {
                                    if let Ok(bytes) = URL_SAFE_NO_PAD.decode(resp_b64) {
                                        if let Ok(env) = serde_json::from_slice::<SealedEnvelope>(&bytes) {
                                            if let Ok(decrypted) = decrypt_from_user(&host.keys, b"bot-operator-response-v1", &env) {
                                                ctx.vars.insert("operator_response".into(), decrypted);
                                            }
                                        }
                                    }
                                }
                                ctx.vars.insert("operator_response_meta".into(), payload.clone());
                            }
                            if let Some(node) = find_node(&ast.nodes, &cont.node_id) {
                                let port = if event_type == "bot.operator_response" {
                                    "on_response"
                                } else {
                                    "on_timeout"
                                };
                                if let Some(nodes) = node.ports.get(port) {
                                    roots.push(AstNode {
                                        id: format!("{}_resume", node.id),
                                        kind: "expose-command".into(),
                                        config: json!({}),
                                        children: nodes.clone(),
                                        ports: HashMap::new(),
                                        disabled: false,
                                    });
                                }
                            }
                            bot.continuation_json = None;
                        }
                    }
                }
            }
            "bot.ack_received" | "bot.ack_timeout" => {
                let corr = payload
                    .get("correlationKey")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(cont_raw) = bot.continuation_json.clone() {
                    if let Ok(cont) = serde_json::from_str::<StoredContinuation>(&cont_raw) {
                        if cont.kind == "await_ack" && cont.correlation_key == corr {
                            ctx.vars = cont.vars.clone();
                            ctx.vars.insert("ack".into(), payload.clone());
                            if let Some(node) = find_node(&ast.nodes, &cont.node_id) {
                                let port = if event_type == "bot.ack_received" {
                                    "on_received"
                                } else {
                                    "on_timeout"
                                };
                                if let Some(nodes) = node.ports.get(port) {
                                    roots.push(AstNode {
                                        id: format!("{}_resume", node.id),
                                        kind: "expose-command".into(),
                                        config: json!({}),
                                        children: nodes.clone(),
                                        ports: HashMap::new(),
                                        disabled: false,
                                    });
                                }
                            }
                            bot.continuation_json = None;
                        }
                    }
                }
            }
            "room.message" | "bot.message" => {
                let can_read_content = ctx
                    .granted_capabilities
                    .as_ref()
                    .map(|caps| caps.iter().any(|cap| cap == "read_content"))
                    .unwrap_or(false);
                if can_read_content {
                    let watch_message =
                        WatchMessage::from_event_payload(&room_id, payload, &ctx.actor);
                    for node in &ast.nodes {
                        if node.kind != "watch-pattern" || node.disabled {
                            continue;
                        }
                        let rendered_config =
                            render_value(&node.config, &ctx.template_root());
                        if let Some(matched) =
                            watch_pattern_matches(&rendered_config, &watch_message)
                        {
                            ctx.vars.insert("match".to_string(), json!(matched));
                            roots.push(node.clone());
                        }
                    }
                }
            }
            "bot.grant_added" => {
                let can_schedule = payload
                    .get("scopes")
                    .and_then(Value::as_array)
                    .map(|scopes| scopes.iter().any(|s| s.as_str() == Some("manage_schedules")))
                    .unwrap_or(false);
                if can_schedule {
                    for node in &ast.nodes {
                        if node.kind == "schedule-task" {
                            let _ = host.create_timer(node.config.clone()).await;
                        }
                    }
                }
            }
            "bot.session_event" => {
                let event_name = payload
                    .get("event")
                    .or_else(|| payload.get("type"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                for node in &ast.nodes {
                    if node.kind != "session-event" {
                        continue;
                    }
                    let applies = match node.config.get("events").and_then(Value::as_array) {
                        Some(list) if !list.is_empty() => {
                            list.iter().any(|v| v.as_str() == Some(event_name))
                        }
                        _ => true,
                    };
                    if applies {
                        roots.push(node.clone());
                    }
                }
            }
            _ if event_type.starts_with("room.") => {
                for node in &ast.nodes {
                    if matches_room_event(node, event_type) {
                        roots.push(node.clone());
                    }
                }
            }
            _ => {}
        }

        let mut interpreter = Interpreter::new(self.config.max_steps_per_event);
        let mut final_suspended: Option<crate::interpreter::Suspension> = None;
        for root in roots {
            let nodes = if matches!(
                root.kind.as_str(),
                "expose-command"
                    | "on-timer"
                    | "schedule-task"
                    | "webhook-receive"
                    | "watch-pattern"
                    | "session-event"
                        | "room-event"
            ) {
                if root.kind == "schedule-task" && root.children.is_empty() {
                    continue;
                }
                root.children
            } else if root.id.ends_with("_resume") {
                root.children
            } else {
                vec![root]
            };
            if nodes.is_empty() {
                continue;
            }
            let outcome: RunOutcome = interpreter
                .run_nodes(&nodes, &mut ctx, &host, false)
                .await
                .map_err(|e: ExecError| RuntimeError::Execution(e.to_string()))?;
            if let Some(suspension) = outcome.suspended {
                final_suspended = Some(suspension);
                break;
            }
        }
        if let Some(susp) = final_suspended {
            let cont = StoredContinuation {
                correlation_key: susp.correlation_key,
                kind: susp.kind,
                node_id: susp.node_id,
                room_id,
                vars: ctx.vars.clone(),
                version: Some(version.clone()),
                actor: Some(ctx.actor.clone()),
                command: ctx.command.clone(),
                request_id: ctx.request_id.clone(),
                locale: ctx.locale.clone(),
                timezone: ctx.timezone.clone(),
                session_id: ctx.session_id.clone(),
            };
            bot.continuation_json = Some(
                serde_json::to_string(&cont).map_err(|e| RuntimeError::Execution(e.to_string()))?,
            );
        }
        // Add operator_response handling marker import usage.
        let _ = &host;
        Ok(())
    }

    pub async fn run_forever(&mut self) -> Result<(), RuntimeError> {
        loop {
            if let Err(e) = self.ensure_enrolled().await {
                eprintln!("runtime enroll failed: {e}");
                tokio::time::sleep(Duration::from_secs(3)).await;
                continue;
            }
            let runtime_token = self.runtime_token().unwrap_or_default().to_string();
            if runtime_token.is_empty() {
                tokio::time::sleep(Duration::from_secs(3)).await;
                continue;
            }
            if let Err(e) = self.control_and_poll_loop().await {
                eprintln!("runtime control loop disconnected: {e}");
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }

    async fn control_and_poll_loop(&mut self) -> Result<(), RuntimeError> {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let runtime_token = self
            .runtime_token()
            .ok_or(RuntimeError::MissingConfig("runtime_token"))?
            .to_string();
        let ws_base = self
            .config
            .server_url
            .replacen("https://", "wss://", 1)
            .replacen("http://", "ws://", 1);
        let url = format!("{ws_base}/api/v1/runtime/control");
        let mut request = url
            .as_str()
            .into_client_request()
            .map_err(|e| RuntimeError::WebSocket(e.to_string()))?;
        request.headers_mut().insert(
            "Authorization",
            format!("Bearer {runtime_token}")
                .parse()
                .map_err(|_| RuntimeError::WebSocket("invalid auth header".into()))?,
        );
        let (ws_stream, _) = tokio_tungstenite::connect_async(request)
            .await
            .map_err(|e| RuntimeError::WebSocket(e.to_string()))?;
        let (mut write, mut read) = ws_stream.split();
        let mut poll_interval = tokio::time::interval(Duration::from_millis(self.config.poll_interval_ms.max(50)));
        let mut heartbeat_interval =
            tokio::time::interval(Duration::from_millis(self.config.heartbeat_interval_ms.max(1000)));
        loop {
            tokio::select! {
                msg = read.next() => {
                    match msg {
                        Some(Ok(tokio_tungstenite::tungstenite::Message::Text(text))) => {
                            if let Ok(control) = serde_json::from_str::<ControlMessage>(&text) {
                                if control.kind == "job" {
                                    if let Some(job) = control.job {
                                        let job_id = job.id.clone();
                                        if let Err(e) = self.handle_job(job).await {
                                            eprintln!("runtime job failed: {e}");
                                        }
                                        let _ = write
                                            .send(tokio_tungstenite::tungstenite::Message::Text(
                                                json!({"type":"ack","jobId": job_id}).to_string().into(),
                                            ))
                                            .await;
                                    }
                                }
                            }
                        }
                        Some(Ok(tokio_tungstenite::tungstenite::Message::Close(_))) | None => {
                            return Err(RuntimeError::WebSocket("control channel closed".into()));
                        }
                        Some(Err(e)) => return Err(RuntimeError::WebSocket(e.to_string())),
                        _ => {}
                    }
                }
                _ = poll_interval.tick() => {
                    let _ = self.sync_once().await;
                }
                _ = heartbeat_interval.tick() => {
                    let token = self.runtime_token().unwrap_or_default().to_string();
                    if !token.is_empty() {
                        let _ = self.api.heartbeat(
                            &token,
                            json!({
                                "version": RUNTIME_VERSION,
                                "activeBots": self.keystore.data().bots.len(),
                                "deadLetters": self.dead_letters.len()
                            }),
                        ).await;
                    }
                }
            }
        }
    }
}

fn parse_initial_state_entries(
    value: &Value,
) -> Result<Vec<(String, String, String, Value)>, RuntimeError> {
    if value.is_null() {
        return Ok(Vec::new());
    }
    let obj = value
        .as_object()
        .ok_or_else(|| RuntimeError::Execution("initial_state must be an object".into()))?;
    if obj.is_empty() {
        return Ok(Vec::new());
    }
    if let Some(entries) = obj.get("entries") {
        let arr = entries
            .as_array()
            .ok_or_else(|| RuntimeError::Execution("initial_state.entries must be an array".into()))?;
        let mut out = Vec::new();
        for entry in arr {
            let namespace = entry
                .get("namespace")
                .and_then(Value::as_str)
                .ok_or_else(|| RuntimeError::Execution("initial_state entry missing namespace".into()))?
                .to_string();
            let key = entry
                .get("key")
                .and_then(Value::as_str)
                .ok_or_else(|| RuntimeError::Execution("initial_state entry missing key".into()))?
                .to_string();
            let scope = entry
                .get("scope")
                .or_else(|| entry.get("scopeKind"))
                .and_then(Value::as_str)
                .unwrap_or("bot")
                .to_string();
            let scope = if scope.contains('/') || scope == "bot" {
                scope
            } else {
                let id = entry
                    .get("scopeId")
                    .or_else(|| entry.get("scope_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if id.is_empty() {
                    scope
                } else {
                    format!("{scope}/{id}")
                }
            };
            let val = entry.get("value").cloned().unwrap_or(Value::Null);
            out.push((scope, namespace, key, val));
        }
        return Ok(out);
    }
    let mut out = Vec::new();
    for (namespace, body) in obj {
        let map = body.as_object().ok_or_else(|| {
            RuntimeError::Execution(format!(
                "initial_state namespace {namespace} must be an object of key/value pairs"
            ))
        })?;
        let (scope, entries_obj) = if let Some(keys) = map.get("keys").and_then(Value::as_object) {
            let scope_kind = map
                .get("scope")
                .or_else(|| map.get("scopeKind"))
                .and_then(Value::as_str)
                .unwrap_or("bot");
            let scope = if scope_kind == "bot" {
                "bot".to_string()
            } else {
                let sid = map
                    .get("scopeId")
                    .or_else(|| map.get("scope_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if sid.is_empty() {
                    scope_kind.to_string()
                } else {
                    format!("{scope_kind}/{sid}")
                }
            };
            (scope, keys)
        } else {
            ("bot".to_string(), map)
        };
        for (key, val) in entries_obj {
            out.push((scope.clone(), namespace.clone(), key.clone(), val.clone()));
        }
    }
    Ok(out)
}

fn runtime_failure_details(err: &RuntimeError) -> (&'static str, String) {
    let code = match err {
        RuntimeError::Keystore(_) => "keystore_error",
        RuntimeError::Api(_) => "server_api_error",
        RuntimeError::MissingConfig(_) => "missing_config",
        RuntimeError::Cache(_) => "cache_error",
        RuntimeError::Execution(_) => "execution_error",
        RuntimeError::WebSocket(_) => "websocket_error",
        RuntimeError::Mls(_) => "mls_error",
    };
    (code, err.to_string().chars().take(512).collect())
}

fn matches_room_event(node: &AstNode, event_type: &str) -> bool {
    if node.kind != "room-event" {
        return false;
    }
    let event_name = event_type.strip_prefix("room.").unwrap_or(event_type);
    match node.config.get("events").and_then(Value::as_array) {
        Some(list) if !list.is_empty() => list.iter().any(|value| {
            value.as_str() == Some(event_name) || value.as_str() == Some(event_type)
        }),
        _ => true,
    }
}

fn find_node<'a>(nodes: &'a [AstNode], id: &str) -> Option<&'a AstNode> {
    for node in nodes {
        if node.id == id {
            return Some(node);
        }
        if let Some(found) = find_node(&node.children, id) {
            return Some(found);
        }
        for children in node.ports.values() {
            if let Some(found) = find_node(children, id) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::BotKeys;
    use serde_json::json;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn continuation_serializes_correlation_and_vars() {
        let cont = StoredContinuation {
            correlation_key: "req-1".into(),
            kind: "operator_queue".into(),
            node_id: "q".into(),
            room_id: "room_1".into(),
            vars: serde_json::Map::new(),
            version: Some("1.0.0".into()),
            actor: Some(json!({"kind":"user","id":"u1","roles":["owner"]})),
            command: Some(CommandInvocation { command_id: "cmd_1".into(), action: "ask".into(), args: json!({}) }),
            request_id: Some("cmd_1".into()),
            locale: None,
            timezone: None,
            session_id: None,
        };
        let raw = serde_json::to_string(&cont).unwrap();
        let parsed: StoredContinuation = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.correlation_key, "req-1");
    }

    #[tokio::test]
    async fn verifies_signature_and_drops_tampered_event() {
        let mock = MockServer::start().await;
        let runtime_seed = BotKeys::generate();
        let server_seed = BotKeys::generate();
        let server_pub = server_seed.public_keys().identity_pubkey;
        let bot_pub = runtime_seed.public_keys();
        let nonce = "nonce-1";
        let proof = runtime_seed.sign(nonce.as_bytes());

        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/bots/bot_1/keys"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "bot_id": "bot_1", "version": 1, "status": "active", "bot_token": "bot-token"
            })))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/jobs/ack"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/bots/me/events/ack"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"acked_seq": 1})))
            .mount(&mock)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v1/bots/me/events"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "events": [{
                    "schemaVersion": "1.0",
                    "eventId": "evt_tampered",
                    "seq": 1,
                    "botId": "bot_1",
                    "type": "bot.command_invoked",
                    "createdAt": "2026-12-30T12:00:00Z",
                    "createdAtMs": 1790000000000i64,
                    "context": {
                        "actor": {"kind":"user","id":"u1","roles":["member"],"chain":[]},
                        "roomId": "room_1"
                    },
                    "payload": {},
                    "signature": {"alg":"ed25519","keyId":"server-signing-key-1","value":"AAAA"}
                }],
                "cursor": 1,
                "acked_seq": 0
            })))
            .mount(&mock)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let config = RuntimeConfig {
            server_url: mock.uri(),
            runtime_id: Some("rt_test".into()),
            enrollment_token: Some("tok".into()),
            master_key: [3u8; 32],
            keystore_path: dir.path().join("ks.enc"),
            poll_interval_ms: 50,
            heartbeat_interval_ms: 1000,
            max_steps_per_event: 100,
            max_nodes: 100,
            max_depth: 10,
            mls_content_enabled: false,
        };
        let mut engine = RuntimeEngine::from_config(config).unwrap();
        engine.keystore.data_mut().runtime_token = Some("rt-token".into());
        engine.set_server_signing_key(server_pub.clone());
        let job = RuntimeJob {
            id: "job_1".into(),
            kind: "runtime.provision_bot".into(),
            bot_id: Some("bot_1".into()),
            capsule_version_id: None,
            payload: json!({"botId":"bot_1","capsuleId":"cap_1","nonce": nonce}),
        };
        engine.handle_job(job).await.unwrap();
        let _ = (&server_pub, &bot_pub, proof);
        assert_eq!(engine.keystore.data().bots["bot_1"].capsule_id, "cap_1");
        assert_eq!(engine.keystore.data().bots["bot_1"].bot_token, "bot-token");

        // Tampered event is dropped (not executed) and cursor advances safely.
        let processed = engine.sync_bot_events("bot_1").await.unwrap();
        assert_eq!(processed, 0);
        assert_eq!(engine.keystore.data().bots["bot_1"].event_cursor, 1);
        assert!(engine.dead_letters.is_empty());
    }

    #[tokio::test]
    async fn failed_events_are_reported_and_dead_lettered_after_bounded_retries() {
        let mock = MockServer::start().await;
        let runtime_seed = BotKeys::generate();
        let server_seed = BotKeys::generate();
        let server_pub = server_seed.public_keys().identity_pubkey;
        let nonce = "nonce-failure";

        let mut envelope: SignedEventEnvelope = serde_json::from_value(json!({
            "schemaVersion": "1.0",
            "eventId": "evt_fail_1",
            "seq": 1,
            "botId": "bot_1",
            "type": "bot.command_invoked",
            "createdAt": "2026-12-30T12:00:00Z",
            "createdAtMs": 1790000000000i64,
            "context": {
                "actor": {"kind": "user", "id": "u1", "roles": ["member"], "chain": []},
                "roomId": "room_1"
            },
            "payload": {"commandId": "cmd_1", "ciphertext": "not-base64"},
            "signature": {"alg": "ed25519", "keyId": "server-signing-key-1", "value": ""}
        }))
        .unwrap();
        let signing_bytes = bot_proto::signing::canonical_signing_bytes(&envelope).unwrap();
        envelope.signature.value = server_seed.sign(&signing_bytes);

        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/bots/bot_1/keys"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "bot_id": "bot_1", "version": 1, "status": "active", "bot_token": "bot-token"
            })))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/jobs/ack"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
            .mount(&mock)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v1/bots/me/events"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "events": [serde_json::to_value(&envelope).unwrap()],
                "cursor": 1,
                "acked_seq": 0
            })))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/bots/me/events/outcome"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "botId": "bot_1",
                "autoSuspended": false,
                "consecutiveFailures": 1
            })))
            .mount(&mock)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let config = RuntimeConfig {
            server_url: mock.uri(),
            runtime_id: Some("rt_test".into()),
            enrollment_token: Some("tok".into()),
            master_key: [7u8; 32],
            keystore_path: dir.path().join("ks.enc"),
            poll_interval_ms: 50,
            heartbeat_interval_ms: 1000,
            max_steps_per_event: 100,
            max_nodes: 100,
            max_depth: 10,
            mls_content_enabled: false,
        };
        let mut engine = RuntimeEngine::from_config(config).unwrap();
        engine.keystore.data_mut().runtime_token = Some("rt-token".into());
        engine.set_server_signing_key(server_pub);
        engine
            .handle_job(RuntimeJob {
                id: "job_fail".into(),
                kind: "runtime.provision_bot".into(),
                bot_id: Some("bot_1".into()),
                capsule_version_id: None,
                payload: json!({"botId": "bot_1", "capsuleId": "cap_1", "nonce": nonce}),
            })
            .await
            .unwrap();

        for _ in 0..3 {
            let processed = engine.sync_bot_events("bot_1").await.unwrap();
            assert_eq!(processed, 0);
        }
        assert_eq!(engine.dead_letters, vec!["evt_fail_1".to_string()]);
        assert_eq!(engine.keystore.data().bots["bot_1"].event_cursor, 1);

        let requests = mock.received_requests().await.unwrap();
        let outcomes: Vec<Value> = requests
            .iter()
            .filter(|r| r.url.path() == "/api/v1/bots/me/events/outcome")
            .map(|r| serde_json::from_slice(&r.body).unwrap())
            .collect();
        assert_eq!(outcomes.len(), 3, "{outcomes:?}");
        assert_eq!(outcomes[0]["outcome"], "failed");
        assert_eq!(outcomes[0]["attempts"], 1);
        assert_eq!(outcomes[1]["outcome"], "failed");
        assert_eq!(outcomes[1]["attempts"], 2);
        assert_eq!(outcomes[2]["outcome"], "dead_letter");
        assert_eq!(outcomes[2]["attempts"], 3);
        assert_eq!(outcomes[2]["event_id"], "evt_fail_1");
        let _ = runtime_seed;
    }

    #[tokio::test]
    async fn activation_decrypts_validates_and_seeds_initial_state() {
        let mock = MockServer::start().await;
        let nonce = "nonce-activate";
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/bots/bot_1/keys"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "bot_id": "bot_1", "version": 1, "status": "active", "bot_token": "bot-token"
            })))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/jobs/ack"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
            .mount(&mock)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let config = RuntimeConfig {
            server_url: mock.uri(),
            runtime_id: Some("rt_test".into()),
            enrollment_token: Some("tok".into()),
            master_key: [11u8; 32],
            keystore_path: dir.path().join("ks.enc"),
            poll_interval_ms: 50,
            heartbeat_interval_ms: 1000,
            max_steps_per_event: 100,
            max_nodes: 100,
            max_depth: 10,
            mls_content_enabled: false,
        };
        let mut engine = RuntimeEngine::from_config(config).unwrap();
        engine.keystore.data_mut().runtime_token = Some("rt-token".into());
        engine
            .handle_job(RuntimeJob {
                id: "job_provision".into(),
                kind: "runtime.provision_bot".into(),
                bot_id: Some("bot_1".into()),
                capsule_version_id: None,
                payload: json!({"botId": "bot_1", "capsuleId": "cap_1", "nonce": nonce}),
            })
            .await
            .unwrap();
        let stored = engine.keystore.data().bots["bot_1"].clone();
        let pubkey = stored.keys().unwrap().public_keys().command_pubkey;
        let bundle = json!({
            "ast": {
                "schemaVersion": "1.0",
                "catalogVersion": "1.0",
                "stateSchemas": [{"namespace": "ns", "version": 1}],
                "nodes": [{"id": "cmd", "type": "expose-command", "config": {"name": "shake"}}]
            },
            "config": {},
            "initial_state": {"ns": {"greeting": "hello"}},
            "migrations": []
        });
        let encrypted = serde_json::to_value(
            bot_proto::crypto::seal_json(&pubkey, bot_proto::crypto::CASCULE_CONFIG_INFO, &bundle).unwrap(),
        )
        .unwrap();
        Mock::given(method("GET"))
            .and(path("/api/v1/capsules/cap_1/versions/1.0.0/bot-bundle"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "minRuntimeVersion": "0.1.0",
                "minCatalogVersion": "1.0",
                "encrypted": encrypted
            })))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/bots/me/state/activate"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"key": "greeting"})))
            .mount(&mock)
            .await;

        engine
            .handle_job(RuntimeJob {
                id: "job_activate".into(),
                kind: "runtime.activate_capsule_version".into(),
                bot_id: Some("bot_1".into()),
                capsule_version_id: Some("ver_1".into()),
                payload: json!({"botId": "bot_1", "version": "1.0.0", "versionId": "ver_1"}),
            })
            .await
            .unwrap();
        let activated = engine.keystore.data().bots["bot_1"].clone();
        assert_eq!(activated.active_version.as_deref(), Some("1.0.0"));
        let requests = mock.received_requests().await.unwrap();
        let put = requests
            .iter()
            .find(|r| {
                r.method == reqwest::Method::POST
                    && r.url.path() == "/api/v1/bots/me/state/activate"
            })
            .expect("initial state activate write");
        let body: Value = serde_json::from_slice(&put.body).unwrap();
        let ct = body["value_ciphertext"].as_str().unwrap();
        let seed = activated.state_secret().unwrap();
        let value = decrypt_state_json_with_seed(&seed, "bot_1", ct).unwrap();
        assert_eq!(value, json!("hello"));
    }

    #[tokio::test]
    async fn activation_runs_migration_and_keeps_old_version_on_failure() {
        let mock = MockServer::start().await;
        let nonce = "nonce-migrate";
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/bots/bot_1/keys"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "bot_id": "bot_1", "version": 1, "status": "active", "bot_token": "bot-token"
            })))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/jobs/ack"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"ok": true})))
            .mount(&mock)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let config = RuntimeConfig {
            server_url: mock.uri(),
            runtime_id: Some("rt_test".into()),
            enrollment_token: Some("tok".into()),
            master_key: [12u8; 32],
            keystore_path: dir.path().join("ks.enc"),
            poll_interval_ms: 50,
            heartbeat_interval_ms: 1000,
            max_steps_per_event: 100,
            max_nodes: 100,
            max_depth: 10,
            mls_content_enabled: false,
        };
        let mut engine = RuntimeEngine::from_config(config).unwrap();
        engine.keystore.data_mut().runtime_token = Some("rt-token".into());
        engine
            .handle_job(RuntimeJob {
                id: "job_provision".into(),
                kind: "runtime.provision_bot".into(),
                bot_id: Some("bot_1".into()),
                capsule_version_id: None,
                payload: json!({"botId": "bot_1", "capsuleId": "cap_1", "nonce": nonce}),
            })
            .await
            .unwrap();
        let pubkey = engine.keystore.data().bots["bot_1"]
            .keys()
            .unwrap()
            .public_keys()
            .command_pubkey;
        let bundle_v1 = json!({
            "ast": {
                "schemaVersion": "1.0",
                "catalogVersion": "1.0",
                "stateSchemas": [{"namespace": "ns", "version": 1}],
                "nodes": [{"id": "cmd", "type": "expose-command", "config": {"name": "shake"}}]
            },
            "config": {}, "initial_state": {}, "migrations": []
        });
        let bundle_v2 = json!({
            "ast": {
                "schemaVersion": "1.0",
                "catalogVersion": "1.0",
                "stateSchemas": [{"namespace": "ns", "version": 2}],
                "nodes": [{"id": "cmd", "type": "expose-command", "config": {"name": "shake"}}]
            },
            "config": {}, "initial_state": {},
            "migrations": [{
                "namespace": "ns", "fromVersion": 1, "toVersion": 2,
                "steps": [{
                    "id": "migrate_key",
                    "type": "keyed-store",
                    "config": {"op": "put", "scope": "bot", "namespace": "ns", "key": "migrated", "value": "done"}
                }]
            }]
        });
        let bundle_v2_bad = json!({
            "ast": {
                "schemaVersion": "1.0",
                "catalogVersion": "1.0",
                "stateSchemas": [{"namespace": "ns", "version": 3}],
                "nodes": [{"id": "cmd", "type": "expose-command", "config": {"name": "shake"}}]
            },
            "config": {}, "initial_state": {},
            "migrations": [{
                "namespace": "ns", "fromVersion": 2, "toVersion": 3,
                "steps": [{
                    "id": "bad_step",
                    "type": "keyed-store",
                    "config": {"op": "bogus", "scope": "bot", "namespace": "ns", "key": "migrated"}
                }]
            }]
        });
        for (version, bundle) in [
            ("1.0.0", bundle_v1),
            ("2.0.0", bundle_v2),
            ("3.0.0", bundle_v2_bad),
        ] {
            let encrypted = serde_json::to_value(
                bot_proto::crypto::seal_json(&pubkey, bot_proto::crypto::CASCULE_CONFIG_INFO, &bundle).unwrap(),
            )
            .unwrap();
            Mock::given(method("GET"))
                .and(path(format!("/api/v1/capsules/cap_1/versions/{version}/bot-bundle")))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "minRuntimeVersion": "0.1.0",
                    "minCatalogVersion": "1.0",
                    "encrypted": encrypted
                })))
                .mount(&mock)
                .await;
        }
        Mock::given(method("GET"))
            .and(path("/api/v1/bots/me/state/partitions/ns"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"partitions": ["bot"]})))
            .mount(&mock)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v1/bots/me/state/bot/ns"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"records": []})))
            .mount(&mock)
            .await;
        Mock::given(method("PUT"))
            .and(path("/api/v1/bots/me/state/bot/ns/migrated"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"key": "migrated"})))
            .mount(&mock)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/bots/me/state/migrate"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"status": "completed"})))
            .mount(&mock)
            .await;

        for (version, version_id) in [("1.0.0", "ver_1"), ("2.0.0", "ver_2")] {
            engine
                .handle_job(RuntimeJob {
                    id: format!("activate-{version}"),
                    kind: "runtime.activate_capsule_version".into(),
                    bot_id: Some("bot_1".into()),
                    capsule_version_id: Some(version_id.into()),
                    payload: json!({"botId": "bot_1", "version": version, "versionId": version_id}),
                })
                .await
                .unwrap();
        }
        assert_eq!(
            engine.keystore.data().bots["bot_1"].active_version.as_deref(),
            Some("2.0.0")
        );
        let requests = mock.received_requests().await.unwrap();
        let migrate = requests
            .iter()
            .find(|r| r.url.path() == "/api/v1/bots/me/state/migrate" && r.method == reqwest::Method::POST)
            .expect("state migrate call");
        let migrate_body: Value = serde_json::from_slice(&migrate.body).unwrap();
        assert_eq!(migrate_body["scope"], "bot");
        assert_eq!(migrate_body["namespace"], "ns");
        assert_eq!(migrate_body["from_version"], 1);
        assert_eq!(migrate_body["to_version"], 2);

        // Invalid migration rolls back and leaves version 2 active.
        let err = engine
            .handle_job(RuntimeJob {
                id: "activate-3.0.0".into(),
                kind: "runtime.activate_capsule_version".into(),
                bot_id: Some("bot_1".into()),
                capsule_version_id: Some("ver_3".into()),
                payload: json!({"botId": "bot_1", "version": "3.0.0", "versionId": "ver_3"}),
            })
            .await;
        assert!(err.is_err());
        assert_eq!(
            engine.keystore.data().bots["bot_1"].active_version.as_deref(),
            Some("2.0.0")
        );
    }

    #[test]
    fn room_event_trigger_matches_configured_events() {
        let node = crate::ast::AstNode {
            id: "welcome".into(),
            kind: "room-event".into(),
            config: json!({"events": ["member_added"]}),
            children: vec![],
            ports: HashMap::new(),
            disabled: false,
        };
        assert!(matches_room_event(&node, "room.member_added"));
        assert!(!matches_room_event(&node, "room.member_removed"));
        let all_events = crate::ast::AstNode {
            id: "all".into(),
            kind: "room-event".into(),
            config: json!({}),
            children: vec![],
            ports: HashMap::new(),
            disabled: false,
        };
        assert!(matches_room_event(&all_events, "room.topic_changed"));
        let non_trigger = crate::ast::AstNode {
            id: "other".into(),
            kind: "post-response".into(),
            config: json!({}),
            children: vec![],
            ports: HashMap::new(),
            disabled: false,
        };
        assert!(!matches_room_event(&non_trigger, "room.member_added"));
    }
}
