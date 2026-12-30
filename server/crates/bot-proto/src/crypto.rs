//! Encryption helpers for Capsule private bundles and bot platform payloads.

use crate::keys::{b64_decode, b64_decode_32, b64_encode, KeyError};
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use hkdf::Hkdf;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use thiserror::Error;
use x25519_dalek::{PublicKey, StaticSecret};

pub const CASCULE_CONFIG_INFO: &[u8] = b"bot-capsule-config-v1";
pub const COMMAND_INFO: &[u8] = b"bot-command-v1";
pub const SETTINGS_INFO: &[u8] = b"bot-settings-v1";
pub const USER_MESSAGE_INFO: &[u8] = b"bot-user-message-v1";
pub const STATE_INFO: &[u8] = b"bot-state-v1";

#[derive(Debug, Error, PartialEq, Eq)]
pub enum CryptoError {
    #[error("key error: {0}")]
    Key(#[from] KeyError),
    #[error("serialization error: {0}")]
    Serialization(String),
    #[error("cryptographic operation failed")]
    OperationFailed,
    #[error("invalid envelope")]
    InvalidEnvelope,
}

/// X25519+HKDF+AES-256-GCM envelope.
///
/// Wire format is `ephemeral_pubkey(32) || nonce(12) || ciphertext_with_tag`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SealedEnvelope {
    pub alg: String,
    pub info: String,
    pub ephemeral_pubkey: String,
    pub nonce: String,
    pub ciphertext: String,
}

fn derive_key(shared: &[u8; 32], info: &[u8]) -> Result<[u8; 32], CryptoError> {
    let hk = Hkdf::<Sha256>::new(None, shared);
    let mut out = [0u8; 32];
    hk.expand(info, &mut out)
        .map_err(|_| CryptoError::OperationFailed)?;
    Ok(out)
}

/// Encrypt bytes to an X25519 recipient public key (base64url) using ephemeral ECDH.
pub fn seal_to_public_key(
    recipient_pubkey_b64: &str,
    info: &[u8],
    plaintext: &[u8],
) -> Result<SealedEnvelope, CryptoError> {
    let recipient_bytes = b64_decode_32(recipient_pubkey_b64)?;
    let recipient = PublicKey::from(recipient_bytes);
    let mut ephemeral_secret = [0u8; 32];
    let mut rng = rand::rngs::OsRng;
    rng.fill_bytes(&mut ephemeral_secret);
    let ephemeral = StaticSecret::from(ephemeral_secret);
    let ephemeral_public = PublicKey::from(&ephemeral);
    let shared = ephemeral.diffie_hellman(&recipient);
    let key = derive_key(shared.as_bytes(), info)?;

    let mut nonce_bytes = [0u8; 12];
    rng.fill_bytes(&mut nonce_bytes);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| CryptoError::OperationFailed)?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
        .map_err(|_| CryptoError::OperationFailed)?;

    Ok(SealedEnvelope {
        alg: "x25519-hkdf-sha256-aes256gcm".to_string(),
        info: String::from_utf8_lossy(info).into_owned(),
        ephemeral_pubkey: b64_encode(ephemeral_public.as_bytes()),
        nonce: b64_encode(&nonce_bytes),
        ciphertext: b64_encode(&ciphertext),
    })
}

/// Deterministic variant used by fixed test vectors (callers supply ephemeral key + nonce).
pub fn seal_to_public_key_with(
    recipient_pubkey_b64: &str,
    info: &[u8],
    plaintext: &[u8],
    ephemeral_secret: [u8; 32],
    nonce_bytes: [u8; 12],
) -> Result<SealedEnvelope, CryptoError> {
    let recipient_bytes = b64_decode_32(recipient_pubkey_b64)?;
    let recipient = PublicKey::from(recipient_bytes);
    let ephemeral = StaticSecret::from(ephemeral_secret);
    let ephemeral_public = PublicKey::from(&ephemeral);
    let shared = ephemeral.diffie_hellman(&recipient);
    let key = derive_key(shared.as_bytes(), info)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| CryptoError::OperationFailed)?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
        .map_err(|_| CryptoError::OperationFailed)?;
    Ok(SealedEnvelope {
        alg: "x25519-hkdf-sha256-aes256gcm".to_string(),
        info: String::from_utf8_lossy(info).into_owned(),
        ephemeral_pubkey: b64_encode(ephemeral_public.as_bytes()),
        nonce: b64_encode(&nonce_bytes),
        ciphertext: b64_encode(&ciphertext),
    })
}

/// Decrypt a sealed envelope with the recipient X25519 secret key.
pub fn open_with_secret(
    recipient_secret: &StaticSecret,
    info: &[u8],
    envelope: &SealedEnvelope,
) -> Result<Vec<u8>, CryptoError> {
    if envelope.alg != "x25519-hkdf-sha256-aes256gcm" {
        return Err(CryptoError::InvalidEnvelope);
    }
    let ephemeral_bytes = b64_decode_32(&envelope.ephemeral_pubkey)?;
    let ephemeral_public = PublicKey::from(ephemeral_bytes);
    let shared = recipient_secret.diffie_hellman(&ephemeral_public);
    let key = derive_key(shared.as_bytes(), info)?;
    let nonce = b64_decode(&envelope.nonce)?;
    if nonce.len() != 12 {
        return Err(CryptoError::InvalidEnvelope);
    }
    let ciphertext = b64_decode(&envelope.ciphertext)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| CryptoError::OperationFailed)?;
    cipher
        .decrypt(Nonce::from_slice(&nonce), ciphertext.as_ref())
        .map_err(|_| CryptoError::OperationFailed)
}

/// Derive a domain-separated symmetric key for bot state from the bot X25519 secret key.
pub fn derive_bot_state_key(command_secret: &StaticSecret, bot_id: &str) -> Result<[u8; 32], CryptoError> {
    let hk = Hkdf::<Sha256>::new(Some(bot_id.as_bytes()), command_secret.as_bytes());
    let mut out = [0u8; 32];
    hk.expand(STATE_INFO, &mut out)
        .map_err(|_| CryptoError::OperationFailed)?;
    Ok(out)
}

/// Encrypt a JSON value to a recipient X25519 public key.
pub fn seal_json<T: Serialize>(
    recipient_pubkey_b64: &str,
    info: &[u8],
    value: &T,
) -> Result<SealedEnvelope, CryptoError> {
    let plaintext = serde_json::to_vec(value).map_err(|e| CryptoError::Serialization(e.to_string()))?;
    seal_to_public_key(recipient_pubkey_b64, info, &plaintext)
}

/// Decrypt an envelope and deserialize its JSON payload.
pub fn open_json<T: for<'de> Deserialize<'de>>(
    recipient_secret: &StaticSecret,
    info: &[u8],
    envelope: &SealedEnvelope,
) -> Result<T, CryptoError> {
    let plaintext = open_with_secret(recipient_secret, info, envelope)?;
    serde_json::from_slice(&plaintext).map_err(|e| CryptoError::Serialization(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::BotSecretKeyBundle;

    #[test]
    fn envelope_round_trip_and_tamper_rejection() {
        let recipient = BotSecretKeyBundle::generate();
        let public = recipient.public_bundle(1);
        let envelope = seal_to_public_key(
            &public.bot_command_pubkey,
            CASCULE_CONFIG_INFO,
            b"secret capsule bundle",
        )
        .unwrap();
        assert_eq!(envelope.info, "bot-capsule-config-v1");
        let plaintext = open_with_secret(
            &recipient.command_secret,
            CASCULE_CONFIG_INFO,
            &envelope,
        )
        .unwrap();
        assert_eq!(plaintext, b"secret capsule bundle");

        let mut tampered = envelope.clone();
        let mut bytes = b64_decode(&tampered.ciphertext).unwrap();
        bytes[0] ^= 0xff;
        tampered.ciphertext = b64_encode(&bytes);
        assert!(open_with_secret(&recipient.command_secret, CASCULE_CONFIG_INFO, &tampered).is_err());
    }

    #[test]
    fn json_round_trip_for_command_payload() {
        let recipient = BotSecretKeyBundle::generate();
        let public = recipient.public_bundle(1);
        let payload = serde_json::json!({ "action": "shake", "args": { "question": "yes?" } });
        let envelope = seal_json(&public.bot_command_pubkey, COMMAND_INFO, &payload).unwrap();
        let opened: serde_json::Value =
            open_json(&recipient.command_secret, COMMAND_INFO, &envelope).unwrap();
        assert_eq!(opened, payload);
    }

    #[test]
    fn state_key_is_domain_separated_and_stable() {
        let bundle = BotSecretKeyBundle::generate();
        let a = derive_bot_state_key(&bundle.command_secret, "bot_1").unwrap();
        let b = derive_bot_state_key(&bundle.command_secret, "bot_1").unwrap();
        let c = derive_bot_state_key(&bundle.command_secret, "bot_2").unwrap();
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn fixed_vector_seal_is_deterministic() {
        let recipient_secret = StaticSecret::from([7u8; 32]);
        let recipient_public = PublicKey::from(&recipient_secret);
        let envelope = seal_to_public_key_with(
            &b64_encode(recipient_public.as_bytes()),
            COMMAND_INFO,
            br#"{"action":"shake","args":{"question":"yes"}}"#,
            [9u8; 32],
            [3u8; 12],
        )
        .unwrap();
        assert_eq!(envelope.ephemeral_pubkey, b64_encode(PublicKey::from(&StaticSecret::from([9u8; 32])).as_bytes()));
        assert_eq!(envelope.nonce, b64_encode(&[3u8; 12]));
        let opened = open_with_secret(&recipient_secret, COMMAND_INFO, &envelope).unwrap();
        assert_eq!(opened, br#"{"action":"shake","args":{"question":"yes"}}"#);
    }

    #[test]
    fn shared_command_envelope_vector() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Vector {
            recipient_secret_key: String,
            recipient_public_key: String,
            ephemeral_secret_key: String,
            nonce: String,
            plaintext: String,
            ciphertext: String,
            envelope: SealedEnvelope,
        }
        let raw = include_str!("../fixtures/vectors/command-envelope.json");
        let v: Vector = serde_json::from_str(raw).unwrap();
        let recipient_secret = StaticSecret::from(b64_decode_32(&v.recipient_secret_key).unwrap());
        assert_eq!(
            b64_encode(PublicKey::from(&recipient_secret).as_bytes()),
            v.recipient_public_key
        );
        let sealed = seal_to_public_key_with(
            &v.recipient_public_key,
            COMMAND_INFO,
            v.plaintext.as_bytes(),
            b64_decode_32(&v.ephemeral_secret_key).unwrap(),
            {
                let nonce = b64_decode(&v.nonce).unwrap();
                let mut arr = [0u8; 12];
                arr.copy_from_slice(&nonce);
                arr
            },
        )
        .unwrap();
        assert_eq!(sealed.ephemeral_pubkey, v.envelope.ephemeral_pubkey);
        assert_eq!(sealed.nonce, v.envelope.nonce);
        assert_eq!(sealed.ciphertext, v.ciphertext);
        assert_eq!(sealed, v.envelope);
        let opened = open_with_secret(&recipient_secret, COMMAND_INFO, &v.envelope).unwrap();
        assert_eq!(String::from_utf8(opened).unwrap(), v.plaintext);
    }

    #[test]
    fn wrong_info_string_fails_decryption() {
        let recipient = BotSecretKeyBundle::generate();
        let public = recipient.public_bundle(1);
        let envelope = seal_to_public_key(&public.bot_command_pubkey, COMMAND_INFO, b"data").unwrap();
        assert!(open_with_secret(&recipient.command_secret, SETTINGS_INFO, &envelope).is_err());
    }
}
