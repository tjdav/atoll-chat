//! Per-bot Wire CoreCrypto MLS state and content decryption helpers.

use crate::keystore::StoredBot;
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use core_crypto::mls::conversation::WelcomeMessage;
use core_crypto::{
    CipherSuite, ClientId, CommitBundle, ConversationId, CoreCrypto, Credential,
    CredentialFindFilters, CredentialRef, CredentialType, Database, DatabaseKey,
    DecryptedMessage, HistorySecret, MlsTransport, TransportData,
};
use hkdf::Hkdf;
use rand::RngCore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use uuid::Uuid;

/// CoreCrypto MLS 128-bit cipher suite id (`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`).
pub const ATOLL_MLS_CIPHERSUITE_ID: i64 = 1;
pub const KEY_PACKAGE_TARGET: u64 = 1;

#[derive(Debug, thiserror::Error)]
pub enum MlsError {
    #[error("mls io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("mls database error: {0}")]
    Database(String),
    #[error("mls operation failed: {0}")]
    Core(String),
    #[error("mls serialization error: {0}")]
    Codec(String),
    #[error("mls group not found for room {0}")]
    GroupMissing(String),
    #[error("mls domain is required when MLS content is enabled")]
    MissingDomain,
    #[error("invalid mls database key")]
    InvalidDatabaseKey,
    #[error("invalid mls key package response")]
    InvalidKeyPackage,
    #[error("mls key package server cap exceeded")]
    KeyPackageCap,
}

fn core_err<E: std::fmt::Debug>(err: E) -> MlsError {
    MlsError::Core(format!("{err:?}"))
}

pub fn bot_client_id(bot_id: &str) -> String {
    format!("bot-{bot_id}")
}

/// Deterministic UUID v4-compatible mapping matching the browser CoreCrypto engine.
pub fn client_uuid(value: &str) -> Uuid {
    if let Ok(uuid) = Uuid::parse_str(value) {
        return uuid;
    }
    let mut digest: [u8; 32] = Sha256::digest(value.as_bytes()).into();
    digest[6] = (digest[6] & 0x0f) | 0x40;
    digest[8] = (digest[8] & 0x3f) | 0x80;
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    Uuid::from_bytes(bytes)
}

/// FNV-1a 64-bit client/device id mapping matching `deviceIdForClientId`.
pub fn device_id_for_client_id(client_id: &str) -> u64 {
    let mut device_id = 0u64;
    for byte in client_id.as_bytes() {
        device_id = device_id.wrapping_mul(0x100000001b3) ^ (*byte as u64);
    }
    device_id
}

pub fn derive_room_history_key(rmk: &[u8]) -> Result<[u8; 32], MlsError> {
    if rmk.len() != 32 {
        return Err(MlsError::Codec("invalid RMK length".into()));
    }
    let hk = Hkdf::<Sha256>::new(None, rmk);
    let mut out = [0u8; 32];
    hk.expand(b"room-history-v1", &mut out)
        .map_err(|_| MlsError::Codec("room history key derivation failed".into()))?;
    Ok(out)
}

pub fn decode_base64_any(value: &str) -> Result<Vec<u8>, MlsError> {
    let trimmed = value.trim();
    URL_SAFE_NO_PAD
        .decode(trimmed)
        .or_else(|_| STANDARD.decode(trimmed))
        .or_else(|_| {
            let mut padded = trimmed.replace('-', "+").replace('_', "/");
            let pad = (4 - padded.len() % 4) % 4;
            padded.push_str(&"=".repeat(pad));
            STANDARD.decode(padded)
        })
        .map_err(|_| MlsError::Codec("invalid base64".into()))
}

fn sanitize_path_component(value: &str) -> String {
    value
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Per-bot encrypted CoreCrypto database path under the runtime data directory
/// derived from the keystore's parent directory.
pub fn mls_database_path(keystore_path: &Path, bot_id: &str) -> PathBuf {
    let parent = keystore_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    parent
        .join("mls")
        .join(format!("{}.sqlite3", sanitize_path_component(bot_id)))
}

#[derive(Debug)]
struct BotMlsTransport;

#[async_trait::async_trait]
impl MlsTransport for BotMlsTransport {
    async fn send_commit_bundle(&self, _commit_bundle: CommitBundle) -> core_crypto::Result<()> {
        Err(core_crypto::Error::MlsTransportNotProvided)
    }

    async fn prepare_for_transport(
        &self,
        _secret: &HistorySecret,
    ) -> core_crypto::Result<TransportData> {
        Err(core_crypto::Error::MlsTransportNotProvided)
    }
}

#[derive(Debug)]
pub enum MlsDecryptOutcome {
    Application {
        plaintext: Vec<u8>,
        sender_client_id: String,
    },
    Commit {
        is_active: bool,
    },
    Proposal,
}

#[derive(Debug, Clone)]
pub enum MlsStreamDecrypt {
    Text(String),
    Commit { is_active: bool },
    Proposal,
}

pub struct BotMls {
    pub bot_id: String,
    pub domain: String,
    pub client_id_string: String,
    pub database_path: PathBuf,
    core: Arc<CoreCrypto>,
    credential_ref: CredentialRef,
}

impl std::fmt::Debug for BotMls {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BotMls")
            .field("bot_id", &self.bot_id)
            .field("domain", &self.domain)
            .field("database_path", &self.database_path)
            .finish_non_exhaustive()
    }
}

impl BotMls {
    pub async fn open(
        bot_id: &str,
        domain: &str,
        database_path: &Path,
        database_key: &[u8; 32],
    ) -> Result<Self, MlsError> {
        if domain.trim().is_empty() {
            return Err(MlsError::MissingDomain);
        }
        if let Some(parent) = database_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let key = DatabaseKey::try_from(&database_key[..])
            .map_err(|e| MlsError::Database(format!("{e:?}")))?;
        let path_str = database_path
            .to_str()
            .ok_or_else(|| MlsError::Codec("invalid mls database path".into()))?;
        let database = Database::open(path_str, &key)
            .await
            .map_err(|e| MlsError::Database(format!("{e:?}")))?;
        let core = CoreCrypto::new(database);
        let client_id_string = bot_client_id(bot_id);
        let client_id = ClientId::new(
            client_uuid(bot_id),
            device_id_for_client_id(&client_id_string),
            domain,
        );

        let init_tx = core.new_transaction().await.map_err(core_err)?;
        init_tx
            .mls_init(client_id.clone(), Arc::new(BotMlsTransport))
            .await
            .map_err(core_err)?;
        init_tx.finish().await.map_err(core_err)?;

        let database_view = core.database();
        let filters = CredentialFindFilters::builder()
            .client_id(&client_id)
            .credential_type(CredentialType::Basic)
            .build();
        let credentials = CredentialRef::find(&database_view, filters)
            .await
            .map_err(core_err)?;
        let credential_ref = if let Some(existing) = credentials.into_iter().next() {
            existing
        } else {
            let tx = core.new_transaction().await.map_err(core_err)?;
            let credential = Credential::basic(CipherSuite::default(), client_id.clone())
                .map_err(core_err)?;
            let credential_ref = tx.add_credential(credential).await.map_err(core_err)?;
            tx.finish().await.map_err(core_err)?;
            credential_ref
        };

        Ok(Self {
            bot_id: bot_id.to_string(),
            domain: domain.to_string(),
            client_id_string,
            database_path: database_path.to_path_buf(),
            core,
            credential_ref,
        })
    }

    pub async fn generate_key_package(&self) -> Result<Vec<u8>, MlsError> {
        let tx = self.core.new_transaction().await.map_err(core_err)?;
        let result = async {
            let key_package = tx
                .generate_key_package(&self.credential_ref, None)
                .await
                .map_err(core_err)?;
            use tls_codec::Serialize as _;
            key_package
                .tls_serialize_detached()
                .map_err(|e| MlsError::Codec(format!("{e:?}")))
        }
        .await;
        match result {
            Ok(bytes) => {
                tx.finish().await.map_err(core_err)?;
                Ok(bytes)
            }
            Err(err) => {
                let _ = tx.abort().await;
                Err(err)
            }
        }
    }

    pub async fn process_welcome(&self, welcome_bytes: &[u8]) -> Result<Vec<u8>, MlsError> {
        let welcome = WelcomeMessage::try_from(welcome_bytes).map_err(core_err)?;
        let tx = self.core.new_transaction().await.map_err(core_err)?;
        let result = tx.process_welcome_message(welcome).await;
        match result {
            Ok(conversation_id) => {
                let bytes = conversation_id.as_ref().to_vec();
                tx.finish().await.map_err(core_err)?;
                Ok(bytes)
            }
            Err(err) => {
                let _ = tx.abort().await;
                Err(core_err(err))
            }
        }
    }

    pub async fn conversation_exists(&self, room_id: &str) -> Result<bool, MlsError> {
        let conversation_id = ConversationId::from(room_id.as_bytes().to_vec());
        let tx = self.core.new_transaction().await.map_err(core_err)?;
        let result = tx.conversation_exists(&conversation_id).await;
        match result {
            Ok(exists) => {
                tx.finish().await.map_err(core_err)?;
                Ok(exists)
            }
            Err(err) => {
                let _ = tx.abort().await;
                Err(core_err(err))
            }
        }
    }

    pub async fn wipe_room(&self, room_id: &str) -> Result<(), MlsError> {
        let conversation_id = ConversationId::from(room_id.as_bytes().to_vec());
        let tx = self.core.new_transaction().await.map_err(core_err)?;
        let result = async {
            if tx.conversation_exists(&conversation_id).await.map_err(core_err)? {
                let mut conversation = tx.conversation(&conversation_id).await.map_err(core_err)?;
                conversation.wipe().await.map_err(core_err)?;
            }
            Ok::<(), MlsError>(())
        }
        .await;
        match result {
            Ok(()) => {
                tx.finish().await.map_err(core_err)?;
                Ok(())
            }
            Err(err) => {
                let _ = tx.abort().await;
                Err(err)
            }
        }
    }

    pub async fn decrypt_message(
        &self,
        room_id: &str,
        message_bytes: &[u8],
    ) -> Result<MlsDecryptOutcome, MlsError> {
        let conversation_id = ConversationId::from(room_id.as_bytes().to_vec());
        let tx = self.core.new_transaction().await.map_err(core_err)?;
        let result = async {
            let mut conversation = tx.conversation(&conversation_id).await.map_err(core_err)?;
            let decrypted = conversation
                .decrypt_message(message_bytes)
                .await
                .map_err(core_err)?;
            let outcome = match decrypted {
                DecryptedMessage::Text(text) => MlsDecryptOutcome::Application {
                    plaintext: text.plaintext,
                    sender_client_id: text.sender_client_id.to_string(),
                },
                DecryptedMessage::Commit(commit) => MlsDecryptOutcome::Commit {
                    is_active: commit.is_active,
                },
                DecryptedMessage::Proposal(_) => MlsDecryptOutcome::Proposal,
            };
            Ok::<MlsDecryptOutcome, MlsError>(outcome)
        }
        .await;
        match result {
            Ok(outcome) => {
                tx.finish().await.map_err(core_err)?;
                Ok(outcome)
            }
            Err(err) => {
                let _ = tx.abort().await;
                Err(err)
            }
        }
    }
}

/// Delete a bot's CoreCrypto database and sidecar files.
pub fn remove_database(path: &Path) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar = PathBuf::from(format!("{}{}", path.display(), suffix));
        let _ = std::fs::remove_file(sidecar);
    }
}

/// Live per-bot MLS runtime state. This wraps the CoreCrypto client and the
/// encrypted-state fields persisted on the bot's keystore record.
pub struct MlsBotRuntime {
    pub bot_id: String,
    pub database_path: PathBuf,
    pub server_enabled: bool,
    pub domain: Option<String>,
    pub database_key: Option<[u8; 32]>,
    pub joined_rooms: HashSet<String>,
    pub content_cursors: HashMap<String, String>,
    pub room_history_keys: HashMap<String, [u8; 32]>,
    pub processed_welcomes: HashSet<String>,
    client: Option<Arc<BotMls>>,
}

impl std::fmt::Debug for MlsBotRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MlsBotRuntime")
            .field("bot_id", &self.bot_id)
            .field("server_enabled", &self.server_enabled)
            .field("domain", &self.domain)
            .field("joined_rooms", &self.joined_rooms)
            .field("content_cursors", &self.content_cursors)
            .field("history_key_rooms", &self.room_history_keys.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

impl MlsBotRuntime {
    pub fn from_stored(
        bot_id: &str,
        keystore_path: &Path,
        bot: &StoredBot,
    ) -> Result<Self, MlsError> {
        let database_key = match bot.mls_database_key.as_deref() {
            Some(encoded) => {
                let bytes = decode_base64_any(encoded)?;
                if bytes.len() != 32 {
                    return Err(MlsError::InvalidDatabaseKey);
                }
                let mut key = [0u8; 32];
                key.copy_from_slice(&bytes);
                Some(key)
            }
            None => None,
        };
        let mut room_history_keys = HashMap::new();
        for (room_id, encoded) in &bot.room_history_keys {
            let bytes = decode_base64_any(encoded)?;
            if bytes.len() != 32 {
                return Err(MlsError::Codec("invalid stored room history key".into()));
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            room_history_keys.insert(room_id.clone(), key);
        }
        Ok(Self {
            bot_id: bot_id.to_string(),
            database_path: mls_database_path(keystore_path, bot_id),
            server_enabled: bot.mls_content_enabled,
            domain: bot.mls_domain.clone(),
            database_key,
            joined_rooms: bot.mls_joined_rooms.iter().cloned().collect(),
            content_cursors: bot.content_cursors.clone(),
            room_history_keys,
            processed_welcomes: bot.mls_processed_welcomes.iter().cloned().collect(),
            client: None,
        })
    }

    pub fn apply_to(&self, bot: &mut StoredBot) {
        bot.mls_content_enabled = self.server_enabled;
        bot.mls_domain = self.domain.clone();
        bot.mls_database_key = self
            .database_key
            .map(|key| URL_SAFE_NO_PAD.encode(key));
        let mut joined: Vec<String> = self.joined_rooms.iter().cloned().collect();
        joined.sort();
        bot.mls_joined_rooms = joined;
        bot.content_cursors = self.content_cursors.clone();
        bot.room_history_keys = self
            .room_history_keys
            .iter()
            .map(|(room, key)| (room.clone(), URL_SAFE_NO_PAD.encode(key)))
            .collect();
        let mut processed: Vec<String> = self.processed_welcomes.iter().cloned().collect();
        processed.sort();
        bot.mls_processed_welcomes = processed;
    }

    fn ensure_database_key(&mut self) -> [u8; 32] {
        if let Some(key) = self.database_key {
            return key;
        }
        let mut key = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut key);
        self.database_key = Some(key);
        key
    }

    pub async fn client(&mut self) -> Result<Arc<BotMls>, MlsError> {
        if let Some(client) = &self.client {
            return Ok(client.clone());
        }
        let domain = self.domain.clone().ok_or(MlsError::MissingDomain)?;
        let key = self.ensure_database_key();
        let client = Arc::new(
            BotMls::open(&self.bot_id, &domain, &self.database_path, &key).await?,
        );
        self.client = Some(client.clone());
        Ok(client)
    }

    pub fn client_if_open(&self) -> Option<Arc<BotMls>> {
        self.client.clone()
    }

    pub fn clear_room_state(&mut self, room_id: &str) {
        self.joined_rooms.remove(room_id);
        self.content_cursors.remove(room_id);
        self.room_history_keys.remove(room_id);
    }

    pub fn reset_storage(&mut self) {
        self.client = None;
        remove_database(&self.database_path);
        self.database_key = None;
        self.joined_rooms.clear();
        self.content_cursors.clear();
        self.room_history_keys.clear();
        self.processed_welcomes.clear();
    }

    pub fn mark_welcome_processed(&mut self, welcome_id: &str) {
        self.processed_welcomes.insert(welcome_id.to_string());
        if self.processed_welcomes.len() > 64 {
            let mut all: Vec<String> = self.processed_welcomes.drain().collect();
            all.sort();
            all.truncate(all.len().saturating_sub(64));
            self.processed_welcomes.extend(all);
        }
    }

    pub fn cache_room_history_key_from_rmk(&mut self, room_id: &str, rmk: &[u8]) -> Result<(), MlsError> {
        let key = derive_room_history_key(rmk)?;
        self.room_history_keys.insert(room_id.to_string(), key);
        Ok(())
    }

    pub fn history_key(&self, room_id: &str) -> Option<[u8; 32]> {
        self.room_history_keys.get(room_id).copied()
    }

    /// Decrypts an application ciphertext, trying MLS first and falling back
    /// to the ATV2 portable history copy when a derived room-history key is cached.
    pub async fn decrypt_payload(&mut self, room_id: &str, bytes: &[u8]) -> Result<String, MlsError> {
        let envelope = decode_room_envelope(bytes);
        let mls_bytes = envelope
            .as_ref()
            .map(|env| env.mls.as_slice())
            .unwrap_or(bytes);
        let client = self.client().await?;
        let has_group = client.conversation_exists(room_id).await?;
        if has_group {
            match client.decrypt_message(room_id, mls_bytes).await {
                Ok(MlsDecryptOutcome::Application { plaintext, .. }) => {
                    return String::from_utf8(plaintext)
                        .map_err(|e| MlsError::Codec(e.to_string()));
                }
                Ok(_) => {
                    return Err(MlsError::Codec(
                        "expected application message in content payload".into(),
                    ));
                }
                Err(mls_err) => {
                    if let Some(env) = envelope.as_ref() {
                        if let Some(history) = &env.history {
                            if let Some(key) = self.room_history_keys.get(room_id).copied() {
                                if let Ok(text) = decrypt_history_copy(&key, history, room_id) {
                                    return Ok(text);
                                }
                            }
                        }
                    }
                    return Err(mls_err);
                }
            }
        }
        if let Some(env) = envelope.as_ref() {
            if let Some(history) = &env.history {
                if let Some(key) = self.room_history_keys.get(room_id).copied() {
                    return decrypt_history_copy(&key, history, room_id);
                }
            }
        }
        Err(MlsError::GroupMissing(room_id.to_string()))
    }

    /// Processes one content-stream row (application/commit/proposal).
    pub async fn decrypt_stream_message(
        &mut self,
        room_id: &str,
        content_type: &str,
        bytes: &[u8],
    ) -> Result<MlsStreamDecrypt, MlsError> {
        if matches!(content_type, "commit" | "proposal") {
            let envelope = decode_room_envelope(bytes);
            let mls_bytes = envelope
                .as_ref()
                .map(|env| env.mls.as_slice())
                .unwrap_or(bytes);
            let client = self.client().await?;
            if !client.conversation_exists(room_id).await? {
                return Err(MlsError::GroupMissing(room_id.to_string()));
            }
            match client.decrypt_message(room_id, mls_bytes).await? {
                MlsDecryptOutcome::Commit { is_active } => {
                    if !is_active {
                        let _ = client.wipe_room(room_id).await;
                        self.clear_room_state(room_id);
                    }
                    Ok(MlsStreamDecrypt::Commit { is_active })
                }
                MlsDecryptOutcome::Proposal => Ok(MlsStreamDecrypt::Proposal),
                MlsDecryptOutcome::Application { .. } => Err(MlsError::Codec(
                    "unexpected application message for commit content type".into(),
                )),
            }
        } else {
            let text = self.decrypt_payload(room_id, bytes).await?;
            Ok(MlsStreamDecrypt::Text(text))
        }
    }

    /// Processes a Welcome for a room. The caller is responsible for wiping a
    /// stale local group before calling when needed.
    pub async fn process_welcome(
        &mut self,
        room_id: &str,
        welcome_bytes: &[u8],
    ) -> Result<(), MlsError> {
        let client = self.client().await?;
        if client.conversation_exists(room_id).await? {
            client.wipe_room(room_id).await?;
            self.clear_room_state(room_id);
        }
        let conversation_id = client.process_welcome(welcome_bytes).await?;
        if conversation_id != room_id.as_bytes() {
            let _ = client.wipe_room(room_id).await;
            return Err(MlsError::Codec(
                "welcome conversation id does not match room id".into(),
            ));
        }
        self.joined_rooms.insert(room_id.to_string());
        // Content cursor starts at the successful MLS join; any prior cached
        // derived key belongs to the previous membership generation.
        self.content_cursors.remove(room_id);
        self.room_history_keys.remove(room_id);
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct MlsDecodedMessage {
    pub message_id: String,
    pub room_id: String,
    pub sender_type: String,
    pub sender_id: String,
    pub sender_client_id: Option<String>,
    pub bot_id: Option<String>,
    pub content_type: String,
    pub text: Option<String>,
    pub attachments: Option<Value>,
    pub epoch: i64,
    pub seq: i64,
    pub timestamp: Option<String>,
    pub reply_to: Option<String>,
}

impl MlsDecodedMessage {
    pub fn to_value(&self) -> Value {
        json!({
            "messageId": self.message_id,
            "roomId": self.room_id,
            "senderId": self.sender_id,
            "senderType": self.sender_type,
            "senderClientId": self.sender_client_id,
            "botId": self.bot_id,
            "epoch": self.epoch,
            "seq": self.seq,
            "contentType": self.content_type,
            "timestamp": self.timestamp,
            "replyTo": self.reply_to,
            "attachments": self.attachments.clone().unwrap_or(Value::Null),
            "decrypted": true,
            "text": self.text,
            "content": self.text
        })
    }
}

#[derive(Debug, Default)]
pub struct MlsSyncOutcome {
    pub enabled: bool,
    pub key_package_uploaded: bool,
    pub joined_rooms: Vec<String>,
    pub revoked_rooms: Vec<String>,
    pub removed_rooms: Vec<String>,
    pub repaired_rooms: Vec<String>,
    pub decrypted: Vec<MlsDecodedMessage>,
}

#[derive(Debug, Clone)]
pub struct RoomEnvelope {
    pub mls: Vec<u8>,
    pub history: Option<serde_json::Value>,
}

/// Decodes the ATV2 portable room-history envelope. Raw MLS ciphertext returns `None`.
pub fn decode_room_envelope(bytes: &[u8]) -> Option<RoomEnvelope> {
    const MAGIC: &[u8] = b"ATV2:";
    if !bytes.starts_with(MAGIC) {
        return None;
    }
    let parsed: serde_json::Value = serde_json::from_slice(&bytes[MAGIC.len()..]).ok()?;
    if parsed.get("v").and_then(|v| v.as_u64()) != Some(2) {
        return None;
    }
    let mls_b64 = parsed.get("m").and_then(|v| v.as_str())?;
    let mls = decode_base64_any(mls_b64).ok()?;
    Some(RoomEnvelope {
        mls,
        history: parsed.get("h").cloned().filter(|v| !v.is_null()),
    })
}

/// Decrypts an ATV2 history copy using the cached room-history key.
pub fn decrypt_history_copy(
    room_history_key: &[u8; 32],
    history: &serde_json::Value,
    room_id: &str,
) -> Result<String, MlsError> {
    let iv_b64 = history
        .get("iv")
        .and_then(|v| v.as_str())
        .ok_or_else(|| MlsError::Codec("history copy missing iv".into()))?;
    let ct_b64 = history
        .get("ct")
        .and_then(|v| v.as_str())
        .ok_or_else(|| MlsError::Codec("history copy missing ciphertext".into()))?;
    let iv = decode_base64_any(iv_b64)?;
    if iv.len() != 12 {
        return Err(MlsError::Codec("invalid history copy iv".into()));
    }
    let ciphertext = decode_base64_any(ct_b64)?;
    let cipher = Aes256Gcm::new_from_slice(room_history_key)
        .map_err(|e| MlsError::Core(e.to_string()))?;
    let aad = format!("room-history:{room_id}");
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&iv),
            aes_gcm::aead::Payload {
                msg: &ciphertext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| MlsError::Core("history copy decryption failed".into()))?;
    String::from_utf8(plaintext).map_err(|e| MlsError::Codec(e.to_string()))
}

pub struct DecodedPlaintext {
    pub text: Option<String>,
    pub room_key_rmk: Option<String>,
    pub attachments: Option<serde_json::Value>,
}

/// Decodes client message plaintext envelopes (flat text, ATV1 envelope,
/// or room-key payload).
pub fn decode_plaintext(bytes: &[u8]) -> DecodedPlaintext {
    let text = String::from_utf8_lossy(bytes).to_string();
    const PREFIX: &str = "\u{0}atoll:1:";
    let (message_text, parsed_envelope) = if let Some(rest) = text.strip_prefix(PREFIX) {
        match serde_json::from_str::<serde_json::Value>(rest) {
            Ok(parsed) => (
                parsed
                    .get("text")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                Some(parsed),
            ),
            Err(_) => (Some(text.clone()), None),
        }
    } else {
        (Some(text.clone()), None)
    };
    if let Some(parsed) = parsed_envelope.as_ref() {
        let room_key_rmk = if parsed.get("type").and_then(|v| v.as_str()) == Some("room-key") {
            parsed
                .get("rmk")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        } else {
            None
        };
        return DecodedPlaintext {
            text: message_text,
            room_key_rmk,
            attachments: parsed.get("attachments").cloned(),
        };
    }
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&text) {
        if parsed.get("type").and_then(|v| v.as_str()) == Some("room-key") {
            return DecodedPlaintext {
                text: Some(String::new()),
                room_key_rmk: parsed.get("rmk").and_then(|v| v.as_str()).map(str::to_string),
                attachments: None,
            };
        }
    }
    DecodedPlaintext {
        text: message_text,
        room_key_rmk: None,
        attachments: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_client_identity_matches_client_mapping() {
        assert_eq!(bot_client_id("b1"), "bot-b1");
        let uuid = client_uuid("b1");
        assert_eq!(uuid.get_version_num(), 4);
        assert_eq!(uuid.to_string(), client_uuid("b1").to_string());
        assert_eq!(
            device_id_for_client_id("bot-b1"),
            device_id_for_client_id("bot-b1")
        );
        assert_ne!(device_id_for_client_id("bot-b1"), device_id_for_client_id("bot-b2"));
    }

    #[test]
    fn room_history_key_is_hkdf_v1() {
        let rmk = [9u8; 32];
        let key = derive_room_history_key(&rmk).unwrap();
        let hk = Hkdf::<Sha256>::new(None, &rmk);
        let mut expected = [0u8; 32];
        hk.expand(b"room-history-v1", &mut expected).unwrap();
        assert_eq!(key, expected);
    }

    #[test]
    fn decode_plaintext_handles_flat_text_and_envelopes() {
        let plain = decode_plaintext(b"hello");
        assert_eq!(plain.text.as_deref(), Some("hello"));
        assert!(plain.room_key_rmk.is_none());

        let wrapped = "\u{0}atoll:1:{\"text\":\"hi\",\"attachments\":[{\"id\":\"a1\"}]}";
        let decoded = decode_plaintext(wrapped.as_bytes());
        assert_eq!(decoded.text.as_deref(), Some("hi"));
        assert_eq!(decoded.attachments.unwrap()[0]["id"], "a1");

        let room_key = br#"{"type":"room-key","version":1,"rmk":"AAAA"}"#;
        let decoded = decode_plaintext(room_key);
        assert_eq!(decoded.room_key_rmk.as_deref(), Some("AAAA"));
    }

    #[test]
    fn atv2_envelope_round_trip_and_history_copy_decrypt() {
        let key = derive_room_history_key(&[5u8; 32]).unwrap();
        let iv = [1u8; 12];
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&iv),
                aes_gcm::aead::Payload {
                    msg: b"secret text",
                    aad: b"room-history:room_1",
                },
            )
            .unwrap();
        let history = json!({
            "iv": URL_SAFE_NO_PAD.encode(iv),
            "ct": URL_SAFE_NO_PAD.encode(&ct)
        });
        let inner_mls = URL_SAFE_NO_PAD.encode(b"dummy-mls");
        let envelope_bytes = [
            b"ATV2:".as_slice(),
            json!({"v": 2, "m": inner_mls, "h": history}).to_string().as_bytes(),
        ]
        .concat();
        let decoded = decode_room_envelope(&envelope_bytes).unwrap();
        assert_eq!(decoded.mls, b"dummy-mls");
        let text = decrypt_history_copy(&key, &decoded.history.unwrap(), "room_1").unwrap();
        assert_eq!(text, "secret text");
    }

    #[tokio::test]
    async fn core_crypto_database_opens_encrypted_and_reopens() {
        let dir = tempfile::tempdir().unwrap();
        let path = mls_database_path(&dir.path().join("runtime.enc"), "bot_1");
        let key = [7u8; 32];
        {
            let client = BotMls::open("bot_1", "chat.example.com", &path, &key)
                .await
                .unwrap();
            let kp = client.generate_key_package().await.unwrap();
            assert!(!kp.is_empty());
            assert!(client.conversation_exists("room_missing").await.unwrap() == false);
        }
        let raw = std::fs::read(&path).unwrap();
        assert!(!raw.starts_with(b"SQLite format 3"));
        let reopened = BotMls::open("bot_1", "chat.example.com", &path, &key)
            .await
            .unwrap();
        let second = reopened.generate_key_package().await.unwrap();
        assert!(!second.is_empty());
        assert!(BotMls::open("bot_1", "chat.example.com", &path, &[8u8; 32])
            .await
            .is_err());
    }

    #[tokio::test]
    async fn bot_runtime_persists_state_and_clears_history_key() {
        let dir = tempfile::tempdir().unwrap();
        let keystore_path = dir.path().join("runtime.enc");
        let bot = StoredBot {
            bot_id: "bot_1".into(),
            mls_domain: Some("chat.example.com".into()),
            mls_content_enabled: true,
            ..Default::default()
        };
        let mut runtime =
            MlsBotRuntime::from_stored("bot_1", &keystore_path, &bot).unwrap();
        runtime
            .cache_room_history_key_from_rmk("room_1", &[4u8; 32])
            .unwrap();
        let client = runtime.client().await.unwrap();
        assert!(runtime.database_key.is_some());
        assert_eq!(
            client.database_path,
            mls_database_path(&keystore_path, "bot_1")
        );
        let mut stored = bot;
        runtime.apply_to(&mut stored);
        assert!(stored.mls_database_key.is_some());
        assert!(stored.room_history_keys.contains_key("room_1"));
        assert!(stored.content_cursors.is_empty());

        let mut restored =
            MlsBotRuntime::from_stored("bot_1", &keystore_path, &stored).unwrap();
        assert_eq!(restored.history_key("room_1"), runtime.history_key("room_1"));
        restored.clear_room_state("room_1");
        assert!(restored.history_key("room_1").is_none());
    }
}
