//! Instance server signing key for canonical bot event envelopes (bot-spec-v1 §5.8).
//!
//! The private key is generated/loaded from disk on the server and never leaves it.
//! The public key and `key_id` are advertised through `/api/v1/capabilities` so
//! runtime and clients can verify server-signed events. Rotation increments the
//! versioned `key_id` (e.g. `server-signing-key-2`).

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::RngCore;
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KeyFile {
    key_id: String,
    seed: String,
}

pub struct ServerSigningKey {
    key_id: String,
    signing_key: SigningKey,
}

impl std::fmt::Debug for ServerSigningKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerSigningKey")
            .field("key_id", &self.key_id)
            .field("public_key", &self.public_key_b64())
            .finish()
    }
}

fn parse_key_version(key_id: &str) -> Option<u64> {
    key_id.rsplit('-').next()?.parse().ok()
}

impl ServerSigningKey {
    pub fn ephemeral() -> Self {
        let mut seed = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut seed);
        Self {
            key_id: "server-signing-key-1".to_string(),
            signing_key: SigningKey::from_bytes(&seed),
        }
    }

    /// Load the instance signing key from `path`, generating version 1 if absent.
    pub fn load_or_generate(path: &str) -> anyhow::Result<Self> {
        let path = Path::new(path);
        if path.exists() {
            let bytes = fs::read(path)?;
            let file: KeyFile = serde_json::from_slice(&bytes)?;
            let seed = URL_SAFE_NO_PAD
                .decode(file.seed.as_bytes())
                .map_err(|e| anyhow::anyhow!("invalid server signing key encoding: {e}"))?;
            let seed: [u8; 32] = seed
                .try_into()
                .map_err(|_| anyhow::anyhow!("server signing key seed must be 32 bytes"))?;
            return Ok(Self {
                key_id: file.key_id,
                signing_key: SigningKey::from_bytes(&seed),
            });
        }
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let mut seed = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut seed);
        let file = KeyFile {
            key_id: "server-signing-key-1".to_string(),
            seed: URL_SAFE_NO_PAD.encode(seed),
        };
        fs::write(path, serde_json::to_vec_pretty(&file)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
        Ok(Self {
            key_id: file.key_id,
            signing_key: SigningKey::from_bytes(&seed),
        })
    }

    pub fn key_id(&self) -> &str {
        &self.key_id
    }

    pub fn public_key_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.signing_key.verifying_key().as_bytes())
    }

    pub fn sign(&self, message: &[u8]) -> String {
        let sig: Signature = self.signing_key.sign(message);
        URL_SAFE_NO_PAD.encode(sig.to_bytes())
    }

    fn wrap_key(&self, info: &[u8]) -> [u8; 32] {
        let hk = Hkdf::<Sha256>::new(None, &self.signing_key.to_bytes());
        let mut out = [0u8; 32];
        let _ = hk.expand(info, &mut out);
        out
    }

    /// Seal a server-managed secret (e.g. webhook secret) at rest using a key derived
    /// from the instance signing key. Returns base64url(nonce || ciphertext).
    pub fn seal_secret(&self, info: &[u8], plaintext: &[u8]) -> anyhow::Result<String> {
        let key = self.wrap_key(info);
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| anyhow::anyhow!(e))?;
        let mut nonce = [0u8; 12];
        rand::rngs::OsRng.fill_bytes(&mut nonce);
        let ct = cipher
            .encrypt(Nonce::from_slice(&nonce), plaintext)
            .map_err(|_| anyhow::anyhow!("secret encryption failed"))?;
        let mut out = nonce.to_vec();
        out.extend_from_slice(&ct);
        Ok(URL_SAFE_NO_PAD.encode(out))
    }

    pub fn open_secret(&self, info: &[u8], sealed: &str) -> anyhow::Result<Vec<u8>> {
        let raw = URL_SAFE_NO_PAD
            .decode(sealed)
            .map_err(|e| anyhow::anyhow!("invalid sealed secret encoding: {e}"))?;
        if raw.len() < 13 {
            anyhow::bail!("sealed secret too short");
        }
        let (nonce, ct) = raw.split_at(12);
        let key = self.wrap_key(info);
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| anyhow::anyhow!(e))?;
        cipher
            .decrypt(Nonce::from_slice(nonce), ct)
            .map_err(|_| anyhow::anyhow!("secret decryption failed"))
    }

    pub fn verify(public_key_b64: &str, message: &[u8], signature_b64: &str) -> bool {
        let Ok(public_bytes) = URL_SAFE_NO_PAD.decode(public_key_b64.as_bytes()) else {
            return false;
        };
        let Ok(public_array): Result<[u8; 32], _> = public_bytes.try_into() else {
            return false;
        };
        let Ok(verifying) = VerifyingKey::from_bytes(&public_array) else {
            return false;
        };
        let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(signature_b64.as_bytes()) else {
            return false;
        };
        let Ok(sig_array): Result<[u8; 64], _> = sig_bytes.try_into() else {
            return false;
        };
        verifying
            .verify(message, &Signature::from_bytes(&sig_array))
            .is_ok()
    }

    /// Rotate the signing key at `path`, incrementing the versioned key_id and
    /// replacing the persisted seed atomically.
    pub fn rotate(path: &str) -> anyhow::Result<Self> {
        let current = Self::load_or_generate(path)?;
        let next_version = parse_key_version(&current.key_id)
            .unwrap_or(1)
            .checked_add(1)
            .ok_or_else(|| anyhow::anyhow!("server signing key version overflow"))?;
        let mut seed = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut seed);
        let file = KeyFile {
            key_id: format!("server-signing-key-{next_version}"),
            seed: URL_SAFE_NO_PAD.encode(seed),
        };
        let path = Path::new(path);
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&file)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        fs::rename(&tmp, path)?;
        Ok(Self {
            key_id: file.key_id,
            signing_key: SigningKey::from_bytes(&seed),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_or_generates_and_rotates_key_id() {
        let dir = std::env::temp_dir().join(format!("bot-signing-{}", ulid::Ulid::new()));
        let path = dir.join("signing.json");
        let path_str = path.to_string_lossy().to_string();
        let k1 = ServerSigningKey::load_or_generate(&path_str).unwrap();
        assert_eq!(k1.key_id(), "server-signing-key-1");
        let sig = k1.sign(b"event");
        assert!(ServerSigningKey::verify(&k1.public_key_b64(), b"event", &sig));
        let k2 = ServerSigningKey::load_or_generate(&path_str).unwrap();
        assert_eq!(k1.public_key_b64(), k2.public_key_b64());

        let rotated = ServerSigningKey::rotate(&path_str).unwrap();
        assert_eq!(rotated.key_id(), "server-signing-key-2");
        assert_ne!(rotated.public_key_b64(), k1.public_key_b64());
        let reloaded = ServerSigningKey::load_or_generate(&path_str).unwrap();
        assert_eq!(reloaded.public_key_b64(), rotated.public_key_b64());
        assert_eq!(reloaded.key_id(), "server-signing-key-2");
        let _ = fs::remove_dir_all(dir);
    }
}
