//! Bot key bundles and base64url helpers.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ed25519_dalek::SigningKey;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret};

#[derive(Debug, Error, PartialEq, Eq)]
pub enum KeyError {
    #[error("invalid base64url key: {0}")]
    InvalidEncoding(String),
    #[error("invalid key length: expected {expected}, got {actual}")]
    InvalidLength { expected: usize, actual: usize },
    #[error("cryptographic operation failed: {0}")]
    Crypto(String),
}

pub fn b64_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn b64_decode(value: &str) -> Result<Vec<u8>, KeyError> {
    URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|e| KeyError::InvalidEncoding(e.to_string()))
}

pub fn b64_decode_32(value: &str) -> Result<[u8; 32], KeyError> {
    let bytes = b64_decode(value)?;
    let len = bytes.len();
    bytes
        .try_into()
        .map_err(|_| KeyError::InvalidLength { expected: 32, actual: len })
}

/// Public bot key bundle recorded in Key Transparency.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BotKeyBundle {
    /// Ed25519 signing/identity key (base64url).
    pub bot_identity_pubkey: String,
    /// X25519 command/encryption key (base64url).
    pub bot_command_pubkey: String,
    /// MLS identity key (base64url, Ed25519 public key).
    pub bot_mls_identity_pubkey: String,
    /// Monotonic bundle version (1-based).
    pub version: u64,
}

/// Secret material for a bot. Never send this over the network or store in the server DB.
#[derive(Clone)]
pub struct BotSecretKeyBundle {
    pub signing_key: SigningKey,
    pub command_secret: StaticSecret,
    pub mls_signing_key: SigningKey,
}

impl std::fmt::Debug for BotSecretKeyBundle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BotSecretKeyBundle").finish_non_exhaustive()
    }
}

impl BotSecretKeyBundle {
    /// Generate a fresh bot key bundle using OS randomness.
    pub fn generate() -> Self {
        let mut signing_seed = [0u8; 32];
        let mut command_secret = [0u8; 32];
        let mut mls_seed = [0u8; 32];
        let mut rng = rand::rngs::OsRng;
        rng.fill_bytes(&mut signing_seed);
        rng.fill_bytes(&mut command_secret);
        rng.fill_bytes(&mut mls_seed);
        Self {
            signing_key: SigningKey::from_bytes(&signing_seed),
            command_secret: StaticSecret::from(command_secret),
            mls_signing_key: SigningKey::from_bytes(&mls_seed),
        }
    }

    pub fn command_public_key(&self) -> X25519PublicKey {
        X25519PublicKey::from(&self.command_secret)
    }

    /// Public `BotKeyBundle` at a given version.
    pub fn public_bundle(&self, version: u64) -> BotKeyBundle {
        BotKeyBundle {
            bot_identity_pubkey: b64_encode(self.signing_key.verifying_key().as_bytes()),
            bot_command_pubkey: b64_encode(self.command_public_key().as_bytes()),
            bot_mls_identity_pubkey: b64_encode(self.mls_signing_key.verifying_key().as_bytes()),
            version,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::Signer;

    #[test]
    fn generates_public_bundle_and_signs() {
        let secret = BotSecretKeyBundle::generate();
        let public = secret.public_bundle(1);
        assert_eq!(b64_decode_32(&public.bot_identity_pubkey).unwrap().len(), 32);
        assert_eq!(b64_decode_32(&public.bot_command_pubkey).unwrap().len(), 32);
        assert_eq!(b64_decode_32(&public.bot_mls_identity_pubkey).unwrap().len(), 32);

        let sig = secret.signing_key.sign(b"hello");
        let verifying = ed25519_dalek::VerifyingKey::from_bytes(
            &b64_decode_32(&public.bot_identity_pubkey).unwrap(),
        )
        .unwrap();
        verifying.verify_strict(b"hello", &sig).unwrap();
    }

    #[test]
    fn base64url_is_unpadded_and_rejects_bad_lengths() {
        let secret = BotSecretKeyBundle::generate();
        let public = secret.public_bundle(1);
        assert!(!public.bot_identity_pubkey.contains('='));
        assert!(matches!(
            b64_decode_32("AAAA"),
            Err(KeyError::InvalidLength { expected: 32, actual: 3 })
        ));
    }
}
