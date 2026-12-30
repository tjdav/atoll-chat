//! Canonical server-signed bot event envelopes.

use crate::keys::{b64_decode_32, b64_encode, KeyError};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum SigningError {
    #[error("key error: {0}")]
    Key(#[from] KeyError),
    #[error("invalid signature encoding")]
    InvalidSignatureEncoding,
    #[error("signature verification failed")]
    VerificationFailed,
    #[error("serialization error: {0}")]
    Serialization(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActorContext {
    /// `user`, `bot`, `schedule`, `webhook`, `session`, `admin`, etc.
    pub kind: String,
    pub id: String,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub chain: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OriginContext {
    pub kind: String,
    #[serde(default)]
    pub capsule_id: Option<String>,
    #[serde(default)]
    pub capsule_version: Option<String>,
    #[serde(default)]
    pub surface_id: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EventContext {
    pub actor: ActorContext,
    pub room_id: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub origin: Option<OriginContext>,
    #[serde(default)]
    pub locale: Option<String>,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub request_id: Option<String>,
}

/// Signed bot event envelope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SignedEventEnvelope {
    pub schema_version: String,
    pub event_id: String,
    pub seq: u64,
    pub bot_id: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub created_at: String,
    pub created_at_ms: i64,
    pub context: EventContext,
    pub payload: serde_json::Value,
    pub signature: SignatureBlock,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignatureBlock {
    pub alg: String,
    pub key_id: String,
    pub value: String,
}

/// Canonical bytes for signing: sorted-key compact JSON of all envelope fields except signature.
pub fn canonical_signing_bytes(envelope: &SignedEventEnvelope) -> Result<Vec<u8>, SigningError> {
    let value = serde_json::json!({
        "schemaVersion": envelope.schema_version,
        "eventId": envelope.event_id,
        "seq": envelope.seq,
        "botId": envelope.bot_id,
        "type": envelope.event_type,
        "createdAt": envelope.created_at,
        "createdAtMs": envelope.created_at_ms,
        "context": envelope.context,
        "payload": envelope.payload,
    });
    let sorted = canonicalize_json(value);
    serde_json::to_vec(&sorted).map_err(|e| SigningError::Serialization(e.to_string()))
}

pub fn canonicalize_json(value: serde_json::Value) -> serde_json::Value {
    sort_json(value)
}

fn sort_json(value: serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Object(map) => {
            let mut entries: Vec<(String, serde_json::Value)> = map.into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            let mut sorted = serde_json::Map::new();
            for (k, v) in entries {
                sorted.insert(k, sort_json(v));
            }
            serde_json::Value::Object(sorted)
        }
        serde_json::Value::Array(values) => {
            serde_json::Value::Array(values.into_iter().map(sort_json).collect())
        }
        other => other,
    }
}

/// Sign an envelope with an Ed25519 signing key and key id.
pub fn sign_envelope(
    envelope: &mut SignedEventEnvelope,
    signing_key: &SigningKey,
    key_id: &str,
) -> Result<(), SigningError> {
    let bytes = canonical_signing_bytes(envelope)?;
    let signature = signing_key.sign(&bytes);
    envelope.signature = SignatureBlock {
        alg: "ed25519".to_string(),
        key_id: key_id.to_string(),
        value: b64_encode(&signature.to_bytes()),
    };
    Ok(())
}

/// Verify the Ed25519 signature on an envelope using a base64url public key.
pub fn verify_envelope(
    envelope: &SignedEventEnvelope,
    signing_pubkey_b64: &str,
) -> Result<(), SigningError> {
    if envelope.signature.alg != "ed25519" {
        return Err(SigningError::InvalidSignatureEncoding);
    }
    let pubkey_bytes = b64_decode_32(signing_pubkey_b64)?;
    let verifying = VerifyingKey::from_bytes(&pubkey_bytes)
        .map_err(|_| SigningError::VerificationFailed)?;
    let sig_bytes = crate::keys::b64_decode(&envelope.signature.value)
        .map_err(|_| SigningError::InvalidSignatureEncoding)?;
    let sig_array: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| SigningError::InvalidSignatureEncoding)?;
    let signature = Signature::from_bytes(&sig_array);
    let bytes = canonical_signing_bytes(envelope)?;
    verifying
        .verify(&bytes, &signature)
        .map_err(|_| SigningError::VerificationFailed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{b64_encode, BotSecretKeyBundle};

    fn sample_envelope() -> SignedEventEnvelope {
        SignedEventEnvelope {
            schema_version: "1.0".to_string(),
            event_id: "evt_1".to_string(),
            seq: 1,
            bot_id: "bot_1".to_string(),
            event_type: "bot.command_invoked".to_string(),
            created_at: "2026-12-30T12:00:00Z".to_string(),
            created_at_ms: 1_790_000_000_000,
            context: EventContext {
                actor: ActorContext {
                    kind: "user".to_string(),
                    id: "usr_1".to_string(),
                    roles: vec!["member".to_string()],
                    chain: vec![],
                },
                room_id: "room_1".to_string(),
                session_id: None,
                origin: None,
                locale: Some("en-US".to_string()),
                timezone: Some("UTC".to_string()),
                request_id: Some("req_1".to_string()),
            },
            payload: serde_json::json!({ "command_id": "cmd_1" }),
            signature: SignatureBlock {
                alg: "ed25519".to_string(),
                key_id: "server-1".to_string(),
                value: String::new(),
            },
        }
    }

    #[test]
    fn signs_and_verifies_envelope() {
        let bundle = BotSecretKeyBundle::generate();
        let mut envelope = sample_envelope();
        sign_envelope(&mut envelope, &bundle.signing_key, "server-1").unwrap();
        assert_eq!(envelope.signature.alg, "ed25519");
        let pubkey = b64_encode(bundle.signing_key.verifying_key().as_bytes());
        verify_envelope(&envelope, &pubkey).unwrap();
    }

    #[test]
    fn rejects_tampered_envelope() {
        let bundle = BotSecretKeyBundle::generate();
        let pubkey = b64_encode(bundle.signing_key.verifying_key().as_bytes());
        let mut envelope = sample_envelope();
        sign_envelope(&mut envelope, &bundle.signing_key, "server-1").unwrap();
        envelope.payload = serde_json::json!({ "command_id": "cmd_2" });
        assert!(verify_envelope(&envelope, &pubkey).is_err());
    }

    #[test]
    fn canonical_bytes_are_key_order_independent() {
        let a = sample_envelope();
        let mut b = sample_envelope();
        let mut merged = serde_json::Map::new();
        merged.insert("z".to_string(), serde_json::json!(1));
        merged.insert("a".to_string(), serde_json::json!(2));
        b.payload = serde_json::Value::Object(merged);
        let mut c = sample_envelope();
        let mut merged2 = serde_json::Map::new();
        merged2.insert("a".to_string(), serde_json::json!(2));
        merged2.insert("z".to_string(), serde_json::json!(1));
        c.payload = serde_json::Value::Object(merged2);
        // Different payload values from a; but b and c canonicalize identically.
        assert_eq!(canonical_signing_bytes(&b).unwrap(), canonical_signing_bytes(&c).unwrap());
        let _ = a;
    }
}
