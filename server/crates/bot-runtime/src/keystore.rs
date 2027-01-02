use crate::keys::BotKeys;
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use hkdf::Hkdf;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StoredBot {
    pub bot_id: String,
    pub capsule_id: String,
    pub identity_seed: String,
    pub command_seed: String,
    pub bot_token: String,
    pub active_version_id: Option<String>,
    pub active_version: Option<String>,
    pub event_cursor: i64,
    pub dedupe_event_ids: Vec<String>,
    pub continuation_json: Option<String>,
    /// Stable per-bot state encryption seed; preserved across key rotations so
    /// existing server-stored state remains decryptable.
    #[serde(default)]
    pub state_seed: Option<String>,
    #[serde(default)]
    pub key_bundle_version: u64,
    /// Server-supplied CoreCrypto MLS domain for this bot's stable ClientId.
    #[serde(default)]
    pub mls_domain: Option<String>,
    /// Whether the server reports MLS content membership enabled for the bot.
    #[serde(default)]
    pub mls_content_enabled: bool,
    /// Random per-bot SQLCipher database key sealed inside this encrypted keystore.
    #[serde(default)]
    pub mls_database_key: Option<String>,
    /// Rooms whose MLS group state was joined locally.
    #[serde(default)]
    pub mls_joined_rooms: Vec<String>,
    /// Persisted opaque content-stream cursor per room.
    #[serde(default)]
    pub content_cursors: HashMap<String, String>,
    /// Derived `room_history_key` values per room (never the full RMK).
    #[serde(default)]
    pub room_history_keys: HashMap<String, String>,
    /// Recently processed MLS Welcome ids (bounded) used to distinguish
    /// duplicate Welcome delivery from a new repair-generation Welcome.
    #[serde(default)]
    pub mls_processed_welcomes: Vec<String>,
}

impl StoredBot {
    pub fn keys(&self) -> Result<BotKeys, KeystoreError> {
        Ok(BotKeys {
            identity_seed: decode_seed(&self.identity_seed)?,
            command_seed: decode_seed(&self.command_seed)?,
        })
    }

    pub fn state_secret(&self) -> Result<[u8; 32], KeystoreError> {
        match &self.state_seed {
            Some(seed) => decode_seed(seed),
            None => decode_seed(&self.command_seed),
        }
    }
}

fn decode_seed(value: &str) -> Result<[u8; 32], KeystoreError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|e| KeystoreError::Crypto(e.to_string()))?;
    bytes
        .try_into()
        .map_err(|_| KeystoreError::Crypto("invalid seed length".to_string()))
}

pub fn encode_seed(seed: &[u8; 32]) -> String {
    URL_SAFE_NO_PAD.encode(seed)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct KeystoreData {
    pub runtime_id: Option<String>,
    pub runtime_token: Option<String>,
    pub server_signing_key: Option<String>,
    pub server_signing_key_id: Option<String>,
    pub bots: HashMap<String, StoredBot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SealedKeystore {
    version: u32,
    nonce: String,
    ciphertext: String,
}

#[derive(Debug, thiserror::Error)]
pub enum KeystoreError {
    #[error("keystore io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("keystore crypto error: {0}")]
    Crypto(String),
    #[error("keystore serialization error: {0}")]
    Serialization(String),
}

pub struct EncryptedKeystore {
    path: PathBuf,
    master_key: [u8; 32],
    data: KeystoreData,
}

impl EncryptedKeystore {
    pub fn load_or_create(path: impl Into<PathBuf>, master_key: [u8; 32]) -> Result<Self, KeystoreError> {
        let path = path.into();
        if path.exists() {
            let raw = std::fs::read(&path)?;
            let sealed: SealedKeystore = serde_json::from_slice(&raw)
                .map_err(|e| KeystoreError::Serialization(e.to_string()))?;
            let data = decrypt(&master_key, &sealed)?;
            Ok(Self { path, master_key, data })
        } else {
            let store = Self {
                path,
                master_key,
                data: KeystoreData::default(),
            };
            store.save()?;
            Ok(store)
        }
    }

    fn derive_key(&self) -> [u8; 32] {
        let hk = Hkdf::<Sha256>::new(None, &self.master_key);
        let mut out = [0u8; 32];
        let _ = hk.expand(b"atoll-bot-runtime-keystore-v1", &mut out);
        out
    }

    pub fn save(&self) -> Result<(), KeystoreError> {
        if let Some(parent) = self.path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let key = self.derive_key();
        let mut nonce = [0u8; 12];
        rand::rngs::OsRng.fill_bytes(&mut nonce);
        let plaintext = serde_json::to_vec(&self.data)
            .map_err(|e| KeystoreError::Serialization(e.to_string()))?;
        let cipher = Aes256Gcm::new_from_slice(&key)
            .map_err(|e| KeystoreError::Crypto(e.to_string()))?;
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce), plaintext.as_ref())
            .map_err(|e| KeystoreError::Crypto(e.to_string()))?;
        let sealed = SealedKeystore {
            version: 1,
            nonce: URL_SAFE_NO_PAD.encode(nonce),
            ciphertext: URL_SAFE_NO_PAD.encode(ciphertext),
        };
        let tmp = self.path.with_extension("tmp");
        std::fs::write(
            &tmp,
            serde_json::to_vec(&sealed).map_err(|e| KeystoreError::Serialization(e.to_string()))?,
        )?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    pub fn data(&self) -> &KeystoreData {
        &self.data
    }

    pub fn data_mut(&mut self) -> &mut KeystoreData {
        &mut self.data
    }

    pub fn put_bot(&mut self, bot: StoredBot) -> Result<(), KeystoreError> {
        self.data.bots.insert(bot.bot_id.clone(), bot);
        self.save()
    }

    pub fn remove_bot(&mut self, bot_id: &str) -> Result<(), KeystoreError> {
        self.data.bots.remove(bot_id);
        self.save()
    }
}

fn decrypt(master_key: &[u8; 32], sealed: &SealedKeystore) -> Result<KeystoreData, KeystoreError> {
    if sealed.version != 1 {
        return Err(KeystoreError::Crypto("unsupported keystore version".into()));
    }
    let hk = Hkdf::<Sha256>::new(None, master_key);
    let mut key = [0u8; 32];
    let _ = hk.expand(b"atoll-bot-runtime-keystore-v1", &mut key);
    let nonce = URL_SAFE_NO_PAD
        .decode(&sealed.nonce)
        .map_err(|e| KeystoreError::Crypto(e.to_string()))?;
    if nonce.len() != 12 {
        return Err(KeystoreError::Crypto("invalid keystore nonce".into()));
    }
    let ciphertext = URL_SAFE_NO_PAD
        .decode(&sealed.ciphertext)
        .map_err(|e| KeystoreError::Crypto(e.to_string()))?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| KeystoreError::Crypto(e.to_string()))?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce), ciphertext.as_ref())
        .map_err(|_| KeystoreError::Crypto("keystore decryption failed".into()))?;
    serde_json::from_slice(&plaintext).map_err(|e| KeystoreError::Serialization(e.to_string()))
}

pub fn path_exists(path: &Path) -> bool {
    path.exists()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keystore_encrypts_at_rest_and_rejects_wrong_key_or_tamper() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.enc");
        let mut store = EncryptedKeystore::load_or_create(&path, [7u8; 32]).unwrap();
        let keys = BotKeys::generate();
        store
            .put_bot(StoredBot {
                bot_id: "bot_1".into(),
                capsule_id: "cap_1".into(),
                identity_seed: encode_seed(&keys.identity_seed),
                command_seed: encode_seed(&keys.command_seed),
                bot_token: "secret-token".into(),
                ..Default::default()
            })
            .unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("secret-token"));
        assert!(!raw.contains("cap_1"));
        let loaded = EncryptedKeystore::load_or_create(&path, [7u8; 32]).unwrap();
        assert_eq!(loaded.data().bots["bot_1"].bot_token, "secret-token");
        assert!(EncryptedKeystore::load_or_create(&path, [8u8; 32]).is_err());
        let tampered = raw.replace("\"nonce\":\"", "\"nonce\":\"A");
        std::fs::write(&path, tampered).unwrap();
        assert!(EncryptedKeystore::load_or_create(&path, [7u8; 32]).is_err());
    }
}
