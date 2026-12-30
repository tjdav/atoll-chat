use crate::keys::BotKeys;
use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bot_proto::crypto::{
    derive_bot_state_key, open_json, seal_json, SealedEnvelope, COMMAND_INFO, SETTINGS_INFO,
};
use hkdf::Hkdf;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Sha256;
use x25519_dalek::StaticSecret;

pub const OPERATOR_PAYLOAD_INFO: &[u8] = b"bot-operator-payload-v1";
pub const OPERATOR_RESPONSE_INFO: &[u8] = b"bot-operator-response-v1";

#[derive(Debug, thiserror::Error)]
pub enum RuntimeCryptoError {
    #[error("crypto operation failed: {0}")]
    Crypto(String),
    #[error("serialization failed: {0}")]
    Serialization(String),
}

pub fn derive_state_key(keys: &BotKeys, bot_id: &str) -> Result<[u8; 32], RuntimeCryptoError> {
    derive_state_key_from_seed(&keys.command_seed, bot_id)
}

pub fn derive_state_key_from_seed(seed: &[u8; 32], bot_id: &str) -> Result<[u8; 32], RuntimeCryptoError> {
    let secret = StaticSecret::from(*seed);
    derive_bot_state_key(&secret, bot_id).map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))
}

pub fn encrypt_state_json_with_seed(
    seed: &[u8; 32],
    bot_id: &str,
    value: &Value,
) -> Result<String, RuntimeCryptoError> {
    let key = derive_state_key_from_seed(seed, bot_id)?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let mut nonce = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let plaintext = serde_json::to_vec(value)
        .map_err(|e| RuntimeCryptoError::Serialization(e.to_string()))?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext.as_ref())
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let mut combined = nonce.to_vec();
    combined.extend_from_slice(&ciphertext);
    Ok(URL_SAFE_NO_PAD.encode(combined))
}

pub fn encrypt_state_json(
    keys: &BotKeys,
    bot_id: &str,
    value: &Value,
) -> Result<String, RuntimeCryptoError> {
    encrypt_state_json_with_seed(&keys.command_seed, bot_id, value)
}

pub fn decrypt_state_json_with_seed(
    seed: &[u8; 32],
    bot_id: &str,
    ciphertext_b64: &str,
) -> Result<Value, RuntimeCryptoError> {
    let raw = URL_SAFE_NO_PAD
        .decode(ciphertext_b64)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    if raw.len() < 13 {
        return Err(RuntimeCryptoError::Crypto("state ciphertext too short".into()));
    }
    let (nonce, ct) = raw.split_at(12);
    let key = derive_state_key_from_seed(seed, bot_id)?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce), ct)
        .map_err(|_| RuntimeCryptoError::Crypto("state decryption failed".into()))?;
    serde_json::from_slice(&plaintext)
        .map_err(|e| RuntimeCryptoError::Serialization(e.to_string()))
}

pub fn decrypt_state_json(
    keys: &BotKeys,
    bot_id: &str,
    ciphertext_b64: &str,
) -> Result<Value, RuntimeCryptoError> {
    decrypt_state_json_with_seed(&keys.command_seed, bot_id, ciphertext_b64)
}

pub fn seal_command_payload(keys: &BotKeys, value: &Value) -> Result<SealedEnvelope, RuntimeCryptoError> {
    let pubkey = keys.public_keys().command_pubkey;
    seal_json(&pubkey, COMMAND_INFO, value).map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))
}

pub fn open_command_payload(
    keys: &BotKeys,
    envelope: &SealedEnvelope,
) -> Result<Value, RuntimeCryptoError> {
    let secret = keys.command_secret();
    open_json(&secret, COMMAND_INFO, envelope).map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))
}

pub fn encrypt_settings_for_bot(
    keys: &BotKeys,
    value: &Value,
) -> Result<String, RuntimeCryptoError> {
    let pubkey = keys.public_keys().command_pubkey;
    let env = seal_json(&pubkey, SETTINGS_INFO, value)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    Ok(serde_json::to_string(&env)
        .map_err(|e| RuntimeCryptoError::Serialization(e.to_string()))?)
}

pub fn decrypt_settings_for_bot(
    keys: &BotKeys,
    envelope_json: &str,
) -> Result<Value, RuntimeCryptoError> {
    let env: SealedEnvelope = serde_json::from_str(envelope_json)
        .map_err(|e| RuntimeCryptoError::Serialization(e.to_string()))?;
    let secret = keys.command_secret();
    open_json(&secret, SETTINGS_INFO, &env)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))
}

pub fn encrypt_to_user(
    user_public_key_b64: &str,
    info: &[u8],
    value: &Value,
) -> Result<SealedEnvelope, RuntimeCryptoError> {
    seal_json(user_public_key_b64, info, value)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))
}

pub fn decrypt_from_user(
    keys: &BotKeys,
    info: &[u8],
    envelope: &SealedEnvelope,
) -> Result<Value, RuntimeCryptoError> {
    let secret = keys.command_secret();
    open_json(&secret, info, envelope).map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OperatorPayloadWrap {
    pub operator_user_id: String,
    pub envelope: SealedEnvelope,
}

/// Encrypt an operator payload with an ephemeral content key and wrap that key
/// to each operator's user X25519 encryption public key.
pub fn encrypt_for_operators(
    payload: &Value,
    operator_keys: &[(String, String)],
) -> Result<Vec<OperatorPayloadWrap>, RuntimeCryptoError> {
    let mut content_key = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut content_key);
    let body_key = derive_operator_body_key(&content_key);
    let cipher = Aes256Gcm::new_from_slice(&body_key)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let mut nonce = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let plaintext = serde_json::to_vec(payload)
        .map_err(|e| RuntimeCryptoError::Serialization(e.to_string()))?;
    let body_ct = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext.as_ref())
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let mut combined = b"atoll-operator-payload-v1\0".to_vec();
    combined.extend_from_slice(&nonce);
    combined.extend_from_slice(&body_ct);
    let body_b64 = URL_SAFE_NO_PAD.encode(&combined);
    let mut wraps = Vec::new();
    for (operator_id, pubkey) in operator_keys {
        let content_key_value = serde_json::json!({
            "contentKey": URL_SAFE_NO_PAD.encode(content_key),
            "body": body_b64
        });
        let envelope = encrypt_to_user(pubkey, OPERATOR_PAYLOAD_INFO, &content_key_value)?;
        wraps.push(OperatorPayloadWrap {
            operator_user_id: operator_id.clone(),
            envelope,
        });
    }
    Ok(wraps)
}

fn derive_operator_body_key(content_key: &[u8; 32]) -> [u8; 32] {
    let hk = Hkdf::<Sha256>::new(None, content_key);
    let mut out = [0u8; 32];
    let _ = hk.expand(b"atoll-operator-payload-body-v1", &mut out);
    out
}

/// Operator-side helper used by tests/clients to open a wrap and decrypt body.
pub fn decrypt_for_operator(
    wrap: &OperatorPayloadWrap,
    operator_secret: &StaticSecret,
) -> Result<(Value, [u8; 32]), RuntimeCryptoError> {
    let envelope: SealedEnvelope = wrap.envelope.clone();
    let envelope_value = serde_json::to_value(envelope)
        .map_err(|e| RuntimeCryptoError::Serialization(e.to_string()))?;
    let _ = envelope_value;
    // Decrypt content key using BotKeys-style helper with raw secret:
    let decrypted = decrypt_envelope_with_secret(
        operator_secret,
        OPERATOR_PAYLOAD_INFO,
        &wrap.envelope,
    )?;
    let content_key_b64 = decrypted
        .get("contentKey")
        .and_then(Value::as_str)
        .ok_or_else(|| RuntimeCryptoError::Crypto("missing content key".into()))?;
    let keys_bytes = URL_SAFE_NO_PAD
        .decode(content_key_b64)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let content_key: [u8; 32] = keys_bytes
        .try_into()
        .map_err(|_| RuntimeCryptoError::Crypto("invalid content key length".into()))?;
    let body_b64 = decrypted
        .get("body")
        .and_then(Value::as_str)
        .ok_or_else(|| RuntimeCryptoError::Crypto("missing body".into()))?;
    let raw = URL_SAFE_NO_PAD
        .decode(body_b64)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let prefix = b"atoll-operator-payload-v1\0";
    if raw.len() < prefix.len() + 12 || &raw[..prefix.len()] != prefix {
        return Err(RuntimeCryptoError::Crypto("invalid body".into()));
    }
    let nonce_start = prefix.len();
    let (nonce, ct) = raw[nonce_start..].split_at(12);
    let body_key = derive_operator_body_key(&content_key);
    let cipher = Aes256Gcm::new_from_slice(&body_key)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(nonce), ct)
        .map_err(|_| RuntimeCryptoError::Crypto("operator payload decrypt failed".into()))?;
    let value: Value = serde_json::from_slice(&plaintext)
        .map_err(|e| RuntimeCryptoError::Serialization(e.to_string()))?;
    Ok((value, content_key))
}

fn decrypt_envelope_with_secret(
    secret: &StaticSecret,
    info: &[u8],
    envelope: &SealedEnvelope,
) -> Result<Value, RuntimeCryptoError> {
    let bytes = open_json::<Value>(secret, info, envelope)
        .map_err(|e| RuntimeCryptoError::Crypto(e.to_string()))?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::BotKeys;
    use serde_json::json;
    use x25519_dalek::StaticSecret;

    #[test]
    fn state_and_settings_round_trip() {
        let keys = BotKeys::generate();
        let value = json!({ "count": 3, "name": "ball" });
        let ct = encrypt_state_json(&keys, "bot_1", &value).unwrap();
        assert_eq!(decrypt_state_json(&keys, "bot_1", &ct).unwrap(), value);
        assert!(decrypt_state_json(&keys, "bot_2", &ct).is_err());

        let settings_ct = encrypt_settings_for_bot(&keys, &json!({"token": "secret"})).unwrap();
        assert_eq!(
            decrypt_settings_for_bot(&keys, &settings_ct).unwrap(),
            json!({"token": "secret"})
        );
    }

    #[test]
    fn operator_payload_wrap_round_trip() {
        let op_secret = StaticSecret::from([11u8; 32]);
        let op_pub = URL_SAFE_NO_PAD.encode(x25519_dalek::PublicKey::from(&op_secret).as_bytes());
        let payload = json!({ "question": "help me" });
        let wraps =
            encrypt_for_operators(&payload, &[("op_1".to_string(), op_pub)]).unwrap();
        let (opened, _) = decrypt_for_operator(&wraps[0], &op_secret).unwrap();
        assert_eq!(opened, payload);
        let wrong_secret = StaticSecret::from([12u8; 32]);
        assert!(decrypt_for_operator(&wraps[0], &wrong_secret).is_err());
    }
}
