use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ed25519_dalek::{Signer, SigningKey};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use x25519_dalek::{PublicKey, StaticSecret};

#[derive(Clone)]
pub struct BotKeys {
    pub identity_seed: [u8; 32],
    pub command_seed: [u8; 32],
    pub mls_seed: [u8; 32],
}

impl std::fmt::Debug for BotKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BotKeys").finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PublicBotKeys {
    pub identity_pubkey: String,
    pub command_pubkey: String,
    pub mls_identity_pubkey: String,
}

impl BotKeys {
    pub fn generate() -> Self {
        let mut rng = rand::rngs::OsRng;
        let mut identity_seed = [0u8; 32];
        let mut command_seed = [0u8; 32];
        let mut mls_seed = [0u8; 32];
        rng.fill_bytes(&mut identity_seed);
        rng.fill_bytes(&mut command_seed);
        rng.fill_bytes(&mut mls_seed);
        Self {
            identity_seed,
            command_seed,
            mls_seed,
        }
    }

    pub fn identity_signing_key(&self) -> SigningKey {
        SigningKey::from_bytes(&self.identity_seed)
    }

    pub fn command_secret(&self) -> StaticSecret {
        StaticSecret::from(self.command_seed)
    }

    pub fn public_keys(&self) -> PublicBotKeys {
        PublicBotKeys {
            identity_pubkey: URL_SAFE_NO_PAD
                .encode(self.identity_signing_key().verifying_key().as_bytes()),
            command_pubkey: URL_SAFE_NO_PAD
                .encode(PublicKey::from(&self.command_secret()).as_bytes()),
            mls_identity_pubkey: URL_SAFE_NO_PAD
                .encode(SigningKey::from_bytes(&self.mls_seed).verifying_key().as_bytes()),
        }
    }

    pub fn sign(&self, message: &[u8]) -> String {
        URL_SAFE_NO_PAD.encode(self.identity_signing_key().sign(message).to_bytes())
    }
}
