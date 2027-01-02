use crate::crypto::{
    decrypt_settings_for_bot, decrypt_state_json_with_seed, encrypt_for_operators,
    encrypt_settings_for_bot, encrypt_state_json_with_seed, encrypt_to_user,
};
use crate::interpreter::{ExecError, Host};
use crate::keys::BotKeys;
use crate::mls::{decode_base64_any, decode_plaintext, MlsBotRuntime};
use crate::server_api::{ApiError, ServerApi};
use async_trait::async_trait;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use bot_proto::crypto::{open_json, seal_to_public_key, SealedEnvelope, SETTINGS_INFO};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;

pub const USER_MESSAGE_INFO: &[u8] = b"bot-user-message-v1";

pub fn message_sign_bytes(room_id: &str, ciphertext: &[u8]) -> Vec<u8> {
    let mut out = b"atoll-bot-message-v1\0".to_vec();
    out.extend_from_slice(room_id.as_bytes());
    out.push(0);
    out.extend_from_slice(ciphertext);
    out
}

pub fn action_sign_bytes(action: &str, room_id: &str, message_id: &str, extra: &[u8]) -> Vec<u8> {
    let mut out = format!("atoll-bot-{action}-v1\0{room_id}\0{message_id}\0").into_bytes();
    out.extend_from_slice(extra);
    out
}

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn decode_attachment_bytes(data: &Value) -> Result<Vec<u8>, ExecError> {
    let encoded = match data {
        Value::String(s) => s.as_str(),
        Value::Object(obj) => obj
            .get("base64")
            .or_else(|| obj.get("data"))
            .or_else(|| obj.get("ciphertext"))
            .and_then(Value::as_str)
            .ok_or_else(|| {
                ExecError::Validation("attachment data object missing base64 payload".into())
            })?,
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let byte = item.as_u64().ok_or_else(|| {
                    ExecError::Validation("attachment data array must contain bytes".into())
                })?;
                if byte > 255 {
                    return Err(ExecError::Validation(
                        "attachment data byte out of range".into(),
                    ));
                }
                out.push(byte as u8);
            }
            return Ok(out);
        }
        _ => {
            return Err(ExecError::Validation(
                "attachment data must be base64 text or byte array".into(),
            ))
        }
    };
    let encoded = encoded
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(encoded);
    URL_SAFE_NO_PAD
        .decode(encoded)
        .or_else(|_| STANDARD.decode(encoded))
        .map_err(|_| ExecError::Validation("attachment data is not valid base64".into()))
}

fn map_api_err(err: ApiError) -> ExecError {
    match &err {
        ApiError::Server { status: 403, body } => {
            ExecError::CapabilityDenied(format!("{body}"))
        }
        ApiError::Server { status, body } => ExecError::Primitive {
            code: format!("http_{status}"),
            message: body.clone(),
        },
        other => ExecError::Host(other.to_string()),
    }
}

pub struct RuntimeHost {
    pub api: ServerApi,
    pub bot_token: String,
    pub bot_id: String,
    pub capsule_id: String,
    pub version: String,
    pub keys: BotKeys,
    pub state_seed: [u8; 32],
    pub owner_user_id: String,
    pub actor_user_id: String,
    pub room_id: String,
    pub surface_sequences: Mutex<HashMap<String, i64>>,
    pub user_key_cache: Mutex<HashMap<String, String>>,
    /// When set, all state primitive operations are forced to this scope path
    /// (used to execute migration steps per partition).
    pub forced_scope: Option<String>,
    /// Per-bot MLS runtime used by `history-read` to decrypt MLS/ATV2 rows.
    pub mls_runtime: Option<std::sync::Arc<tokio::sync::Mutex<MlsBotRuntime>>>,
}

fn decode_room_ciphertext(input: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(input)
        .or_else(|_| STANDARD.decode(input))
        .ok()
}

fn decrypt_message_payload(keys: &BotKeys, ciphertext: Option<&Value>) -> Option<Value> {
    let encoded = ciphertext?.as_str()?;
    let raw = decode_room_ciphertext(encoded)?;
    let envelope: SealedEnvelope = serde_json::from_slice(&raw).ok()?;
    open_json::<Value>(
        &keys.command_secret(),
        b"bot-room-message-v1",
        &envelope,
    )
    .ok()
}

fn history_message_base(message: &Value) -> Value {
    let ciphertext = message.get("ciphertext").cloned().unwrap_or(Value::Null);
    let attachments = message
        .get("attachment_ids")
        .or_else(|| message.get("attachments"))
        .cloned()
        .unwrap_or(Value::Null);
    json!({
        "messageId": message.get("id"),
        "roomId": message.get("room_id"),
        "senderId": message.get("sender_id"),
        "senderType": message.get("sender_type"),
        "botId": message.get("bot_id"),
        "epoch": message.get("epoch"),
        "seq": message.get("seq"),
        "contentType": message.get("content_type"),
        "timestamp": message.get("created_at"),
        "ciphertext": ciphertext,
        "replyTo": message.get("reply_to"),
        "attachments": attachments,
        "deletedAt": message.get("deleted_at").cloned().unwrap_or(Value::Null),
        "decrypted": false,
        "text": Value::Null,
        "content": Value::Null
    })
}

fn normalized_history_message(keys: &BotKeys, message: &Value) -> Value {
    let ciphertext = message.get("ciphertext").cloned().unwrap_or(Value::Null);
    let decrypted_payload = decrypt_message_payload(keys, Some(&ciphertext));
    let decrypted = decrypted_payload.is_some();
    let text = decrypted_payload.as_ref().and_then(|payload| match payload {
        Value::String(text) => Some(text.clone()),
        Value::Object(object) => object
            .get("text")
            .or_else(|| object.get("content"))
            .and_then(Value::as_str)
            .map(str::to_string),
        _ => None,
    });
    let mut normalized = history_message_base(message);
    if decrypted {
        normalized["decrypted"] = json!(true);
        normalized["text"] = json!(text);
        normalized["content"] = json!(text);
        if normalized["attachments"].is_null() {
            if let Some(Value::Object(object)) = decrypted_payload.as_ref() {
                if let Some(value) = object.get("attachments") {
                    normalized["attachments"] = value.clone();
                }
            }
        }
    }
    normalized
}

async fn normalize_history_row_async(
    keys: &BotKeys,
    message: &Value,
    mls: Option<&mut MlsBotRuntime>,
) -> (Value, bool) {
    let sender_type = message
        .get("sender_type")
        .and_then(Value::as_str)
        .unwrap_or("user");
    if sender_type == "bot" {
        return (normalized_history_message(keys, message), false);
    }
    let mut normalized = history_message_base(message);
    let content_type = message
        .get("content_type")
        .and_then(Value::as_str)
        .unwrap_or("application");
    if matches!(content_type, "commit" | "proposal") {
        return (normalized, false);
    }
    let Some(mls) = mls else {
        return (normalized, false);
    };
    let room_id = message
        .get("room_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    let ciphertext = message
        .get("ciphertext")
        .and_then(Value::as_str)
        .unwrap_or("");
    if room_id.is_empty() || ciphertext.is_empty() {
        return (normalized, true);
    }
    let bytes = match decode_base64_any(ciphertext) {
        Ok(bytes) => bytes,
        Err(_) => return (normalized, true),
    };
    match mls.decrypt_payload(room_id, &bytes).await {
        Ok(plaintext) => {
            let decoded = decode_plaintext(plaintext.as_bytes());
            if let Some(rmk_b64) = decoded.room_key_rmk {
                if let Ok(rmk) = decode_base64_any(&rmk_b64) {
                    let _ = mls.cache_room_history_key_from_rmk(room_id, &rmk);
                }
                normalized["decrypted"] = json!(true);
                normalized["contentType"] = json!("room-key");
                normalized["text"] = Value::Null;
                normalized["content"] = Value::Null;
                return (normalized, false);
            }
            normalized["decrypted"] = json!(true);
            normalized["text"] = json!(decoded.text);
            normalized["content"] = json!(decoded.text);
            if let Some(attachments) = decoded.attachments {
                normalized["attachments"] = attachments;
            }
            (normalized, false)
        }
        Err(_) => (normalized, true),
    }
}

/// Normalizes history rows, decrypting bot-sealed rows and MLS/ATV2 human
/// rows. Re-scans failed rows once so a later room-key row can unlock earlier
/// grant-time rows via the derived room-history key.
pub async fn normalize_history_rows(
    keys: &BotKeys,
    _room_id: &str,
    rows: &[Value],
    mls: Option<&std::sync::Arc<tokio::sync::Mutex<MlsBotRuntime>>>,
) -> (Vec<Value>, bool) {
    if let Some(mls) = mls {
        let mut ctx = mls.lock().await;
        let mut results: Vec<Option<Value>> = vec![None; rows.len()];
        let mut failed: Vec<usize> = Vec::new();
        for (index, row) in rows.iter().enumerate() {
            let (normalized, pending) =
                normalize_history_row_async(keys, row, Some(&mut *ctx)).await;
            if pending {
                failed.push(index);
            }
            results[index] = Some(normalized);
        }
        let mut still_failed: Vec<usize> = Vec::new();
        if !failed.is_empty() {
            for index in failed {
                let (normalized, pending) =
                    normalize_history_row_async(keys, &rows[index], Some(&mut *ctx)).await;
                if pending {
                    still_failed.push(index);
                }
                results[index] = Some(normalized);
            }
        }
        let out = results.into_iter().map(|v| v.unwrap_or(Value::Null)).collect();
        return (out, !still_failed.is_empty());
    }
    let mut out = Vec::with_capacity(rows.len());
    let mut needs_repair = false;
    for row in rows {
        let (normalized, pending) = normalize_history_row_async(keys, row, None).await;
        if pending {
            needs_repair = true;
        }
        out.push(normalized);
    }
    (out, needs_repair)
}

impl RuntimeHost {
    pub async fn user_encryption_pubkey(&self, user_id: &str) -> Result<String, ExecError> {
        if let Some(pk) = self.user_key_cache.lock().unwrap().get(user_id).cloned() {
            return Ok(pk);
        }
        let value = self
            .api
            .user_encryption_key(&self.bot_token, user_id)
            .await
            .map_err(map_api_err)?;
        let pubkey = value
            .get("encryption_pubkey")
            .and_then(Value::as_str)
            .ok_or_else(|| ExecError::Primitive {
                code: "user_key_missing".into(),
                message: format!("user {user_id} has no registered encryption key"),
            })?
            .to_string();
        self.user_key_cache
            .lock()
            .unwrap()
            .insert(user_id.to_string(), pubkey.clone());
        Ok(pubkey)
    }

    async fn room_publisher_key(&self, room_id: &str) -> Option<String> {
        let path = format!("/api/v1/bots/me/rooms/{room_id}/publisher-keys");
        if let Ok(value) = self.api.request(reqwest::Method::GET, &path, Some(&self.bot_token), None).await {
            if let Some(keys) = value.get("keys").and_then(Value::as_array) {
                for key in keys.iter().rev() {
                    if let Some(pk) = key.get("public_key").and_then(Value::as_str) {
                        return Some(pk.to_string());
                    }
                }
            }
        }
        None
    }

    async fn seal_room_ciphertext(&self, room_id: &str, payload: &Value) -> Result<String, ExecError> {
        let recipient = self
            .room_publisher_key(room_id)
            .await
            .unwrap_or_else(|| self.keys.public_keys().command_pubkey);
        let plaintext = serde_json::to_vec(payload).map_err(|e| ExecError::Host(e.to_string()))?;
        let env = seal_to_public_key(&recipient, b"bot-room-message-v1", &plaintext)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        let env_json = serde_json::to_vec(&env).map_err(|e| ExecError::Host(e.to_string()))?;
        Ok(b64(&env_json))
    }

    async fn seal_user_payload(&self, user_id: &str, info: &[u8], payload: &Value) -> Result<String, ExecError> {
        let pubkey = self.user_encryption_pubkey(user_id).await?;
        let env = encrypt_to_user(&pubkey, info, payload).map_err(|e| ExecError::Host(e.to_string()))?;
        let env_json = serde_json::to_vec(&env).map_err(|e| ExecError::Host(e.to_string()))?;
        Ok(b64(&env_json))
    }
}

#[async_trait]
impl Host for RuntimeHost {
    async fn state_get(&self, scope: &str, namespace: &str, key: &str) -> Result<Value, ExecError> {
        let scope = self.forced_scope.as_deref().unwrap_or(scope);
        match self
            .api
            .state_get(&self.bot_token, scope, namespace, key)
            .await
        {
            Ok(record) => {
                let ct = record
                    .get("value_ciphertext")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ExecError::Host("state record missing ciphertext".into()))?;
                decrypt_state_json_with_seed(&self.state_seed, &self.bot_id, ct)
                    .map_err(|e| ExecError::Host(e.to_string()))
            }
            Err(ApiError::Server { status: 404, .. }) => Ok(Value::Null),
            Err(e) => Err(map_api_err(e)),
        }
    }

    async fn state_put(
        &self,
        scope: &str,
        namespace: &str,
        key: &str,
        value: Value,
        if_version: Option<i64>,
        ttl_seconds: Option<i64>,
    ) -> Result<Value, ExecError> {
        let ct = encrypt_state_json_with_seed(&self.state_seed, &self.bot_id, &value)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        let scope = self.forced_scope.as_deref().unwrap_or(scope);
        self.api
            .state_put(&self.bot_token, scope, namespace, key, &ct, if_version, ttl_seconds)
            .await
            .map_err(map_api_err)
    }

    async fn state_delete(
        &self,
        scope: &str,
        namespace: &str,
        key: &str,
        if_version: Option<i64>,
    ) -> Result<Value, ExecError> {
        let scope = self.forced_scope.as_deref().unwrap_or(scope);
        self.api
            .state_delete(&self.bot_token, scope, namespace, key, if_version)
            .await
            .map_err(map_api_err)
    }

    async fn state_list(
        &self,
        scope: &str,
        namespace: &str,
        prefix: Option<&str>,
        limit: i64,
    ) -> Result<Value, ExecError> {
        let scope = self.forced_scope.as_deref().unwrap_or(scope);
        let value = self
            .api
            .state_list(&self.bot_token, scope, namespace, prefix, limit)
            .await
            .map_err(map_api_err)?;
        let mut out = Vec::new();
        if let Some(records) = value.get("records").and_then(Value::as_array) {
            for record in records {
                let key = record.get("key").cloned().unwrap_or(Value::Null);
                let ct = record
                    .get("value_ciphertext")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let value = decrypt_state_json_with_seed(&self.state_seed, &self.bot_id, ct)
                    .unwrap_or(Value::Null);
                out.push(json!({
                    "key": key,
                    "value": value,
                    "version": record.get("version").cloned().unwrap_or(Value::Null)
                }));
            }
        }
        Ok(Value::Array(out))
    }

    async fn state_transaction(&self, ops: Vec<Value>) -> Result<Value, ExecError> {
        let mut transformed = Vec::new();
        for mut op in ops {
            if let Some(obj) = op.as_object_mut() {
                if let Some(forced) = self.forced_scope.as_deref() {
                    obj.insert("scope".to_string(), json!(forced));
                }
                if obj.get("op").and_then(Value::as_str) == Some("put") {
                    if let Some(value) = obj.get("value").cloned() {
                        let ct = encrypt_state_json_with_seed(&self.state_seed, &self.bot_id, &value)
                            .map_err(|e| ExecError::Host(e.to_string()))?;
                        obj.insert("value_ciphertext".to_string(), json!(ct));
                    }
                }
            }
            transformed.push(op);
        }
        self.api
            .state_transaction(&self.bot_token, &transformed)
            .await
            .map_err(map_api_err)
    }

    async fn get_setting(&self, key: &str, scope_kind: &str, scope_id: &str) -> Result<Value, ExecError> {
        let record = match self
            .api
            .get_setting(
                &self.bot_token,
                key,
                Some(scope_kind),
                if scope_id.is_empty() { None } else { Some(scope_id) },
            )
            .await
        {
            Ok(record) => record,
            Err(ApiError::Server { status: 404, .. }) => {
                let me = self.api.bot_me(&self.bot_token).await.map_err(map_api_err)?;
                let default = me
                    .get("settings")
                    .and_then(Value::as_array)
                    .and_then(|items| {
                        items.iter().find(|item| {
                            item.get("key").and_then(Value::as_str) == Some(key)
                                && item.get("scope").and_then(Value::as_str) == Some(scope_kind)
                        })
                    })
                    .and_then(|item| item.get("default"))
                    .cloned();
                return Ok(default.unwrap_or(Value::Null));
            }
            Err(e) => return Err(map_api_err(e)),
        };
        let encrypted = record
            .get("valueEncryptedBot")
            .or_else(|| record.get("value_encrypted_bot"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if encrypted.is_empty() {
            return Ok(Value::Null);
        }
        decrypt_settings_for_bot(&self.keys, encrypted).map_err(|e| ExecError::Host(e.to_string()))
    }

    async fn write_setting(
        &self,
        key: &str,
        scope_kind: &str,
        scope_id: &str,
        value: Value,
    ) -> Result<Value, ExecError> {
        let encrypted = encrypt_settings_for_bot(&self.keys, &value)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        // Resolve declaration secrecy from the active version's public declarations.
        let me = self.api.bot_me(&self.bot_token).await.map_err(map_api_err)?;
        let secret = me
            .get("settings")
            .and_then(Value::as_array)
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item.get("key").and_then(Value::as_str) == Some(key))
            })
            .and_then(|item| item.get("secret"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let client_encrypted = if secret {
            None
        } else {
            let envelope_json = match scope_kind {
                "user" => {
                    let recipient = if scope_id.is_empty() {
                        self.actor_user_id.as_str()
                    } else {
                        scope_id
                    };
                    let pubkey = self.user_encryption_pubkey(recipient).await?;
                    let env = encrypt_to_user(&pubkey, SETTINGS_INFO, &value)
                        .map_err(|e| ExecError::Host(e.to_string()))?;
                    serde_json::to_string(&env).map_err(|e| ExecError::Host(e.to_string()))?
                }
                "bot" => {
                    let pubkey = self.user_encryption_pubkey(&self.owner_user_id).await?;
                    let env = encrypt_to_user(&pubkey, SETTINGS_INFO, &value)
                        .map_err(|e| ExecError::Host(e.to_string()))?;
                    serde_json::to_string(&env).map_err(|e| ExecError::Host(e.to_string()))?
                }
                "room" => {
                    let rid = if scope_id.is_empty() {
                        self.room_id.as_str()
                    } else {
                        scope_id
                    };
                    let pubkey = self.room_publisher_key(rid).await.ok_or_else(|| {
                        ExecError::Primitive {
                            code: "room_publisher_key_missing".into(),
                            message: "no room publisher key published for room-scoped setting".into(),
                        }
                    })?;
                    let env = encrypt_to_user(&pubkey, SETTINGS_INFO, &value)
                        .map_err(|e| ExecError::Host(e.to_string()))?;
                    serde_json::to_string(&env).map_err(|e| ExecError::Host(e.to_string()))?
                }
                other => {
                    return Err(ExecError::Validation(format!(
                        "invalid setting scope {other}"
                    )))
                }
            };
            Some(envelope_json)
        };
        self.api
            .write_setting(
                &self.bot_token,
                key,
                scope_kind,
                scope_id,
                &encrypted,
                client_encrypted.as_deref(),
            )
            .await
            .map_err(map_api_err)
    }

    async fn post_message(
        &self,
        room_id: &str,
        text: &str,
        content_type: &str,
        reply_to: Option<&str>,
    ) -> Result<Value, ExecError> {
        let ciphertext = self
            .seal_room_ciphertext(
                room_id,
                &json!({ "text": text, "contentType": content_type }),
            )
            .await?;
        let ct_bytes = URL_SAFE_NO_PAD
            .decode(&ciphertext)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        let signature = self.keys.sign(&message_sign_bytes(room_id, &ct_bytes));
        self.api
            .post_room_message(
                &self.bot_token,
                room_id,
                &ciphertext,
                &signature,
                reply_to,
                None,
                None,
            )
            .await
            .map_err(map_api_err)
    }

    async fn upload_attachment(
        &self,
        room_id: &str,
        mime_type: &str,
        filename: &str,
        caption: Option<&str>,
        data: Value,
    ) -> Result<Value, ExecError> {
        let plaintext = decode_attachment_bytes(&data)?;
        let encrypted = crate::attachment::encrypt_attachment(&plaintext, "message", room_id)
            .map_err(|e| ExecError::Primitive {
                code: "attachment_encrypt_failed".into(),
                message: e.to_string(),
            })?;
        let upload = json!({
            "ciphertext": URL_SAFE_NO_PAD.encode(&encrypted.ciphertext),
            "claimed_id": encrypted.file_id,
            "plaintext_size": encrypted.padded_size,
            "encrypted_size": encrypted.encrypted_size,
            "chunk_size": crate::attachment::CHUNK_SIZE,
            "chunk_count": encrypted.chunk_count,
            "nonce_prefix": encrypted.nonce_prefix_b64(),
            "base_counter": encrypted.base_counter,
            "content_type": mime_type,
            "filename": filename
        });
        let view = self
            .api
            .request(
                reqwest::Method::POST,
                &format!("/api/v1/bots/me/rooms/{room_id}/attachments"),
                Some(&self.bot_token),
                Some(&upload),
            )
            .await
            .map_err(map_api_err)?;
        let attachment_id = view
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| ExecError::Host("attachment upload missing id".into()))?
            .to_string();
        let input_key = encrypted.input_key_b64();
        let manifest = json!({
            "id": attachment_id,
            "serverAttachmentId": attachment_id,
            "name": filename,
            "mimeType": mime_type,
            "size": encrypted.original_size,
            "paddedSize": encrypted.padded_size,
            "inputKey": input_key,
            "encrypted": true
        });
        let payload = json!({
            "text": caption.unwrap_or(""),
            "contentType": "text",
            "attachments": [manifest.clone()]
        });
        let ciphertext = self.seal_room_ciphertext(room_id, &payload).await?;
        let ct_bytes = URL_SAFE_NO_PAD
            .decode(&ciphertext)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        let signature = self.keys.sign(&message_sign_bytes(room_id, &ct_bytes));
        let ids = vec![attachment_id.clone()];
        let posted = self
            .api
            .post_room_message(
                &self.bot_token,
                room_id,
                &ciphertext,
                &signature,
                None,
                Some(&ids),
                None,
            )
            .await
            .map_err(map_api_err)?;
        Ok(json!({
            "attachmentId": attachment_id,
            "messageId": posted.get("message_id").cloned().unwrap_or(Value::Null),
            "filename": filename,
            "mimeType": mime_type,
            "size": encrypted.original_size,
            "paddedSize": encrypted.padded_size,
            "inputKey": input_key,
            "manifest": manifest
        }))
    }

    async fn submit_command_result(&self, command_id: &str, payload: Value) -> Result<Value, ExecError> {
        let result_type = payload
            .get("resultType")
            .and_then(Value::as_str)
            .unwrap_or("text");
        let ciphertext = self
            .seal_user_payload(&self.actor_user_id, USER_MESSAGE_INFO, &payload)
            .await?;
        self.api
            .submit_command_result(&self.bot_token, command_id, &ciphertext, result_type)
            .await
            .map_err(map_api_err)
    }

    async fn send_user_message(
        &self,
        target: &str,
        recipient_user_id: Option<&str>,
        payload: Value,
    ) -> Result<Value, ExecError> {
        let (kind, recipient) = match target {
            "owner" => (
                payload.get("kind").and_then(Value::as_str).unwrap_or("local_message"),
                self.owner_user_id.clone(),
            ),
            "invoker" => (
                "command_result",
                self.actor_user_id.clone(),
            ),
            "user" => (
                "direct_message",
                recipient_user_id.unwrap_or("").to_string(),
            ),
            _ => return Err(ExecError::Validation("invalid message target".into())),
        };
        let result_type = payload
            .get("resultType")
            .and_then(Value::as_str)
            .unwrap_or("text");
        let ciphertext = self
            .seal_user_payload(&recipient, USER_MESSAGE_INFO, &payload)
            .await?;
        let ct_bytes = URL_SAFE_NO_PAD
            .decode(&ciphertext)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        let mut sign_bytes = format!("atoll-bot-user-message-v1\0{recipient}\0{kind}\0").into_bytes();
        sign_bytes.extend_from_slice(&ct_bytes);
        let signature = self.keys.sign(&sign_bytes);
        let mut body = json!({
            "target": target,
            "recipient_user_id": if target == "user" { Some(recipient) } else { None },
            "kind": kind,
            "result_type": result_type,
            "ciphertext": ciphertext,
            "signature": signature
        });
        if let Some(cmd) = payload.get("command_id") {
            body["command_id"] = cmd.clone();
        }
        self.api
            .send_user_message(&self.bot_token, body)
            .await
            .map_err(map_api_err)
    }

    async fn publish_surface(&self, surface_id: &str, mut payload: Value) -> Result<Value, ExecError> {
        let state = payload.get("state").cloned().unwrap_or(json!({}));
        let room_id = payload
            .get("room_id")
            .and_then(Value::as_str)
            .unwrap_or(&self.room_id)
            .to_string();
        let sequence = {
            let mut seqs = self.surface_sequences.lock().unwrap();
            let entry = seqs.entry(surface_id.to_string()).or_insert(0);
            *entry += 1;
            *entry
        };
        let shared = self
            .seal_room_ciphertext(&room_id, &state)
            .await?;
        let mut overlays = Vec::new();
        if let Some(list) = payload.get("overlays").and_then(Value::as_array) {
            for overlay in list {
                let recipient = overlay
                    .get("recipientUserId")
                    .or_else(|| overlay.get("recipient_user_id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let overlay_state = overlay.get("state").cloned().unwrap_or(Value::Null);
                let ct = self
                    .seal_user_payload(recipient, USER_MESSAGE_INFO, &overlay_state)
                    .await?;
                overlays.push(json!({
                    "recipient_user_id": recipient,
                    "ciphertext": ct
                }));
            }
        }
        let scope_kind = payload
            .get("scope_kind")
            .and_then(Value::as_str)
            .unwrap_or(if room_id.is_empty() { "user" } else { "room" });
        let expires_ms = payload
            .get("expiresIn")
            .or_else(|| payload.get("ttl"))
            .and_then(Value::as_i64);
        let expires_at = expires_ms.map(|ms| {
            chrono::Utc::now() + chrono::Duration::milliseconds(ms)
        });
        payload = json!({
            "scope_kind": scope_kind,
            "room_id": if room_id.is_empty() { Value::Null } else { json!(room_id) },
            "sequence": sequence,
            "expires_at": expires_at,
            "shared_ciphertext": shared,
            "overlays": overlays
        });
        self.api
            .publish_surface_state(&self.bot_token, surface_id, payload)
            .await
            .map_err(map_api_err)
    }

    async fn edit_message(&self, message_id: &str, text: &str) -> Result<Value, ExecError> {
        let ciphertext = self
            .seal_room_ciphertext(&self.room_id, &json!({ "text": text }))
            .await?;
        let ct_bytes = URL_SAFE_NO_PAD
            .decode(&ciphertext)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        let mut sign_bytes = format!("atoll-bot-edit-v1\0{}\0{message_id}\0", self.room_id).into_bytes();
        sign_bytes.extend_from_slice(&ct_bytes);
        let signature = self.keys.sign(&sign_bytes);
        self.api
            .request(
                reqwest::Method::PATCH,
                &format!("/api/v1/rooms/{}/bot-messages/{message_id}", self.room_id),
                Some(&self.bot_token),
                Some(&json!({ "ciphertext": ciphertext, "signature": signature })),
            )
            .await
            .map_err(map_api_err)
    }

    async fn delete_message(&self, message_id: &str) -> Result<Value, ExecError> {
        let sig = self
            .keys
            .sign(&action_sign_bytes("delete", &self.room_id, message_id, &[]));
        self.api
            .request(
                reqwest::Method::DELETE,
                &format!("/api/v1/rooms/{}/bot-messages/{message_id}", self.room_id),
                Some(&self.bot_token),
                Some(&json!({ "signature": sig })),
            )
            .await
            .map_err(map_api_err)
    }

    async fn react(&self, message_id: &str, emoji: &str, op: &str) -> Result<Value, ExecError> {
        if op == "remove" {
            let sig = self
                .keys
                .sign(&action_sign_bytes("reaction-remove", &self.room_id, message_id, emoji.as_bytes()));
            self.api
                .request(
                    reqwest::Method::DELETE,
                    &format!("/api/v1/rooms/{}/bot-messages/{message_id}/reactions", self.room_id),
                    Some(&self.bot_token),
                    Some(&json!({ "reaction": emoji, "signature": sig })),
                )
                .await
                .map_err(map_api_err)
        } else {
            let sig = self
                .keys
                .sign(&action_sign_bytes("reaction-add", &self.room_id, message_id, emoji.as_bytes()));
            self.api
                .request(
                    reqwest::Method::POST,
                    &format!("/api/v1/rooms/{}/bot-messages/{message_id}/reactions", self.room_id),
                    Some(&self.bot_token),
                    Some(&json!({ "reaction": emoji, "signature": sig })),
                )
                .await
                .map_err(map_api_err)
        }
    }

    async fn history_read(&self, room_id: &str, limit: i64, filters: Value) -> Result<Value, ExecError> {
        let value = self
            .api
            .bot_history(&self.bot_token, room_id, limit, &filters)
            .await
            .map_err(map_api_err)?;
        let rows = value.as_array().cloned().unwrap_or_default();
        let (out, needs_repair) = normalize_history_rows(
            &self.keys,
            room_id,
            &rows,
            self.mls_runtime.as_ref(),
        )
        .await;
        if needs_repair {
            if let Some(mls) = &self.mls_runtime {
                let eligible = {
                    let ctx = mls.lock().await;
                    ctx.server_enabled && ctx.domain.is_some()
                };
                if eligible {
                    let _ = self
                        .api
                        .request_bot_self_repair(
                            &self.bot_token,
                            room_id,
                            "history_decrypt_failed",
                        )
                        .await;
                }
            }
        }
        Ok(Value::Array(out))
    }

    async fn lookup_user(&self, id: &str) -> Result<Value, ExecError> {
        self.api
            .bot_lookup_user(&self.bot_token, id)
            .await
            .map_err(map_api_err)
    }

    async fn ledger_append(&self, stream_id: &str, entry: Value) -> Result<Value, ExecError> {
        let ct = encrypt_state_json_with_seed(&self.state_seed, &self.bot_id, &entry)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        self.api
            .append_ledger(&self.bot_token, stream_id, &ct, None)
            .await
            .map_err(map_api_err)
    }

    async fn http_fetch(&self, request: Value) -> Result<Value, ExecError> {
        let url = request
            .get("url")
            .and_then(Value::as_str)
            .ok_or_else(|| ExecError::Validation("http-fetch missing url".into()))?;
        let body = json!({
            "url": url,
            "method": request.get("method").cloned().unwrap_or_else(|| json!("GET")),
            "headers": request.get("headers").cloned().unwrap_or(Value::Null),
            "body": request.get("body").cloned().unwrap_or(Value::Null),
            "timeout_ms": request.get("timeoutMs").and_then(Value::as_i64),
        });
        let resp = self.api.proxy(&self.bot_token, body).await.map_err(map_api_err)?;
        let body_bytes = resp
            .get("body_base64")
            .and_then(Value::as_str)
            .and_then(|s| URL_SAFE_NO_PAD.decode(s).ok())
            .unwrap_or_default();
        let response_type = request
            .get("responseType")
            .and_then(Value::as_str)
            .unwrap_or("json");
        let parsed = match response_type {
            "json" => serde_json::from_slice(&body_bytes).unwrap_or(Value::Null),
            "binary" => json!(b64(&body_bytes)),
            _ => json!(String::from_utf8_lossy(&body_bytes).to_string()),
        };
        Ok(json!({
            "status": resp.get("status").cloned().unwrap_or(json!(200)),
            "body": parsed
        }))
    }

    async fn llm_complete(&self, request: Value) -> Result<Value, ExecError> {
        let mut payload = json!({
            "prompt": request.get("prompt").cloned().unwrap_or(Value::Null),
            "messages": request.get("messages").cloned().unwrap_or(Value::Null),
            "model": request.get("model").cloned().unwrap_or(Value::Null),
            "max_tokens": request.get("maxTokens").and_then(Value::as_i64),
            "temperature": request.get("temperature").and_then(Value::as_f64),
        });
        if payload["messages"].is_null() {
            payload.as_object_mut().unwrap().remove("messages");
        }
        if payload["model"].is_null() {
            payload.as_object_mut().unwrap().remove("model");
        }
        self.api
            .llm_complete(&self.bot_token, payload)
            .await
            .map_err(map_api_err)
    }

    async fn queue_for_operator(
        &self,
        correlation_key: &str,
        payload: Value,
        timeout: Value,
    ) -> Result<Value, ExecError> {
        let operators = self.api.bot_operators(&self.bot_token).await.map_err(map_api_err)?;
        let mut keys = Vec::new();
        if let Some(arr) = operators.as_array() {
            for op in arr {
                let user_id = op.get("user_id").and_then(Value::as_str).unwrap_or("");
                if user_id.is_empty() {
                    continue;
                }
                let pk = self.user_encryption_pubkey(user_id).await?;
                keys.push((user_id.to_string(), pk));
            }
        }
        if keys.is_empty() {
            return Err(ExecError::Primitive {
                code: "no_operators".into(),
                message: "no operators bound to bot".into(),
            });
        }
        let wraps = encrypt_for_operators(&payload, &keys)
            .map_err(|e| ExecError::Host(e.to_string()))?;
        let body = json!({
            "room_id": if self.room_id.is_empty() { Value::Null } else { json!(self.room_id) },
            "requester_user_id": if self.actor_user_id.is_empty() { Value::Null } else { json!(self.actor_user_id) },
            "request_id": correlation_key,
            "timeout_policy": timeout,
            "payload_wraps": wraps,
        });
        self.api
            .enqueue_operator(&self.bot_token, body)
            .await
            .map_err(map_api_err)
    }

    async fn await_ack(&self, correlation_key: &str, timeout_ms: i64) -> Result<Value, ExecError> {
        self.api
            .register_ack(
                &self.bot_token,
                json!({ "correlation_key": correlation_key, "timeout_ms": timeout_ms }),
            )
            .await
            .map_err(map_api_err)
    }

    async fn manage_session(&self, op: &str, config: Value) -> Result<Value, ExecError> {
        let room_id = config
            .get("roomId")
            .or_else(|| config.get("room_id"))
            .and_then(Value::as_str)
            .unwrap_or(&self.room_id);
        if room_id.is_empty() {
            return Err(ExecError::Validation(
                "manage-session requires a room context".into(),
            ));
        }
        match op {
            "create" => {
                let extension_id = config
                    .get("extensionId")
                    .or_else(|| config.get("extension_id"))
                    .or_else(|| config.get("extension"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        ExecError::Validation("manage-session create missing extensionId".into())
                    })?;
                let session_type = config
                    .get("sessionType")
                    .or_else(|| config.get("session_type"))
                    .or_else(|| config.get("type"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        ExecError::Validation("manage-session create missing sessionType".into())
                    })?;
                let mut body = json!({
                    "extension_id": extension_id,
                    "session_type": session_type,
                });
                if let Some(metadata) = config.get("metadata") {
                    if !metadata.is_null() {
                        body["metadata"] = metadata.clone();
                    }
                }
                if let Some(position) = config.get("position") {
                    if !position.is_null() {
                        body["position"] = position.clone();
                    }
                }
                if let Some(max_participants) = config
                    .get("maxParticipants")
                    .or_else(|| config.get("max_participants"))
                {
                    if !max_participants.is_null() {
                        body["max_participants"] = max_participants.clone();
                    }
                }
                self.api
                    .request(
                        reqwest::Method::POST,
                        &format!("/api/v1/bots/me/rooms/{room_id}/sessions"),
                        Some(&self.bot_token),
                        Some(&body),
                    )
                    .await
                    .map_err(map_api_err)
            }
            "join" | "leave" => {
                let session_id = config
                    .get("sessionId")
                    .or_else(|| config.get("session_id"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        ExecError::Validation(format!("manage-session {op} missing sessionId"))
                    })?;
                self.api
                    .request(
                        reqwest::Method::POST,
                        &format!(
                            "/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}/{op}"
                        ),
                        Some(&self.bot_token),
                        Some(&json!({})),
                    )
                    .await
                    .map_err(map_api_err)
            }
            "close" => {
                let session_id = config
                    .get("sessionId")
                    .or_else(|| config.get("session_id"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        ExecError::Validation("manage-session close missing sessionId".into())
                    })?;
                self.api
                    .request(
                        reqwest::Method::DELETE,
                        &format!("/api/v1/bots/me/rooms/{room_id}/sessions/{session_id}"),
                        Some(&self.bot_token),
                        None,
                    )
                    .await
                    .map_err(map_api_err)
            }
            "invite" => Err(ExecError::Primitive {
                code: "not_supported".into(),
                message: "session invites are reserved; use room invites".into(),
            }),
            other => Err(ExecError::Validation(format!(
                "invalid manage-session op {other}"
            ))),
        }
    }

    async fn create_timer(&self, config: Value) -> Result<Value, ExecError> {
        let schedule = config.get("schedule").cloned().unwrap_or(json!({}));
        let kind = schedule.get("kind").and_then(Value::as_str).unwrap_or("once");
        let when = schedule.get("when").and_then(Value::as_str).unwrap_or("");
        let scope = config
            .get("scope")
            .and_then(Value::as_str)
            .map(|s| {
                if s == "bot" {
                    "bot".to_string()
                } else if s.contains('/') {
                    s.to_string()
                } else {
                    format!("{s}/{}", self.room_id)
                }
            })
            .unwrap_or_else(|| "bot".to_string());
        let payload = json!({
            "id": config.get("id"),
            "name": config.get("name"),
            "kind": kind,
            "when": when,
            "timezone": schedule.get("timezone"),
            "scope": scope,
            "catchup": schedule.get("catchup"),
            "payload": config.get("payload"),
        });
        self.api
            .create_timer(&self.bot_token, payload)
            .await
            .map_err(map_api_err)
    }

    async fn acquire_lock(&self, key: &str, ttl_ms: i64) -> Result<bool, ExecError> {
        let existing = self.api.state_get(&self.bot_token, "bot", "_locks", key).await;
        if existing.is_ok() {
            return Ok(false);
        }
        let ct = encrypt_state_json_with_seed(&self.state_seed, &self.bot_id, &json!({"locked": true}))
            .map_err(|e| ExecError::Host(e.to_string()))?;
        match self
            .api
            .state_put(
                &self.bot_token,
                "bot",
                "_locks",
                key,
                &ct,
                Some(0),
                Some(((ttl_ms + 999) / 1000).max(1)),
            )
            .await
        {
            Ok(_) => Ok(true),
            Err(ApiError::Server { status: 409, .. }) => Ok(false),
            Err(e) => Err(map_api_err(e)),
        }
    }

    async fn dedup(&self, key: &str, ttl_seconds: i64) -> Result<bool, ExecError> {
        let ct = encrypt_state_json_with_seed(&self.state_seed, &self.bot_id, &json!({"seen": true}))
            .map_err(|e| ExecError::Host(e.to_string()))?;
        match self
            .api
            .state_put(
                &self.bot_token,
                "bot",
                "_dedup",
                key,
                &ct,
                Some(0),
                Some(ttl_seconds.max(1)),
            )
            .await
        {
            Ok(_) => Ok(true),
            Err(ApiError::Server { status: 409, .. }) => Ok(false),
            Err(ApiError::Server { status: 404, .. }) => Ok(true),
            Err(e) => Err(map_api_err(e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sealed_message(keys: &BotKeys, payload: Value) -> String {
        let plaintext = serde_json::to_vec(&payload).unwrap();
        let envelope = seal_to_public_key(
            &keys.public_keys().command_pubkey,
            b"bot-room-message-v1",
            &plaintext,
        )
        .unwrap();
        let encoded_envelope = serde_json::to_vec(&envelope).unwrap();
        URL_SAFE_NO_PAD.encode(encoded_envelope)
    }

    fn history_row(ciphertext: String) -> Value {
        json!({
            "id": "msg_1",
            "room_id": "room_1",
            "sender_id": "bot_1",
            "sender_type": "bot",
            "bot_id": "bot_1",
            "epoch": 1,
            "seq": 2,
            "content_type": "text",
            "ciphertext": ciphertext,
            "reply_to": null,
            "attachment_ids": null,
            "created_at": "2027-01-01T00:00:00Z",
            "deleted_at": null
        })
    }

    #[test]
    fn history_normalization_decrypts_bot_command_sealed_messages_locally() {
        let keys = BotKeys::generate();
        let ciphertext = sealed_message(
            &keys,
            json!({"text": "hello room", "contentType": "text", "attachments": [{"id": "a1"}]}),
        );
        let normalized = normalized_history_message(&keys, &history_row(ciphertext));
        assert_eq!(normalized["messageId"], "msg_1");
        assert_eq!(normalized["decrypted"], true);
        assert_eq!(normalized["text"], "hello room");
        assert_eq!(normalized["content"], "hello room");
        assert_eq!(normalized["attachments"][0]["id"], "a1");
        assert!(normalized["deletedAt"].is_null());
    }

    #[test]
    fn history_normalization_keeps_opaque_or_foreign_ciphertext_unmodified() {
        let keys = BotKeys::generate();
        let other = BotKeys::generate();
        let opaque = URL_SAFE_NO_PAD.encode(b"opaque-mls-ciphertext");
        let normalized = normalized_history_message(&keys, &history_row(opaque.clone()));
        assert_eq!(normalized["decrypted"], false);
        assert!(normalized["text"].is_null());
        assert!(normalized["content"].is_null());
        assert_eq!(normalized["ciphertext"], opaque);

        let foreign = sealed_message(&other, json!({"text": "not for this bot"}));
        let normalized_foreign = normalized_history_message(&keys, &history_row(foreign));
        assert_eq!(normalized_foreign["decrypted"], false);
        assert!(normalized_foreign["text"].is_null());
    }
}
