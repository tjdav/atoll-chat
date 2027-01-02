use bot_proto::signing::SignedEventEnvelope;
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("http error: {0}")]
    Http(String),
    #[error("server returned {status}: {body}")]
    Server { status: u16, body: String },
    #[error("invalid server response: {0}")]
    Decode(String),
}

#[derive(Debug, Clone)]
pub struct ServerApi {
    base_url: String,
    client: reqwest::Client,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EnrollResponse {
    pub runtime_id: String,
    pub runtime_token: String,
    pub protocol_version: String,
    pub server_signing_key: String,
    pub server_signing_key_id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SubmitKeysResponse {
    pub bot_id: String,
    pub version: u64,
    pub status: String,
    pub bot_token: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EventsResponse {
    pub events: Vec<SignedEventEnvelope>,
    pub cursor: i64,
    pub acked_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeJob {
    pub id: String,
    pub kind: String,
    pub bot_id: Option<String>,
    pub capsule_version_id: Option<String>,
    pub payload: Value,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Assignment {
    pub bot_id: String,
    pub capsule_id: String,
    pub capsule_version_id: Option<String>,
    pub capsule_version: Option<String>,
}

impl ServerApi {
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            client: reqwest::Client::new(),
        }
    }

    pub async fn request(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<&Value>,
    ) -> Result<Value, ApiError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = self.client.request(method, url);
        if let Some(token) = token {
            req = req.bearer_auth(token);
        }
        if let Some(body) = body {
            req = req.json(body);
        }
        let resp = req.send().await.map_err(|e| ApiError::Http(e.to_string()))?;
        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| ApiError::Http(e.to_string()))?;
        if status == StatusCode::NO_CONTENT || text.is_empty() {
            if status.is_success() {
                return Ok(Value::Null);
            }
        }
        if !status.is_success() {
            return Err(ApiError::Server {
                status: status.as_u16(),
                body: text,
            });
        }
        serde_json::from_str(&text).map_err(|e| ApiError::Decode(e.to_string()))
    }

    pub async fn enroll(&self, enrollment_token: &str, runtime_id: Option<&str>) -> Result<EnrollResponse, ApiError> {
        let value = self
            .request(
                Method::POST,
                "/api/v1/runtime/enroll",
                None,
                Some(&json!({
                    "runtime_id": runtime_id,
                    "enrollment_token": enrollment_token,
                    "metadata": { "version": env!("CARGO_PKG_VERSION") }
                })),
            )
            .await?;
        serde_json::from_value(value).map_err(|e| ApiError::Decode(e.to_string()))
    }

    pub async fn heartbeat(&self, runtime_token: &str, metadata: Value) -> Result<(), ApiError> {
        self.request(
            Method::POST,
            "/api/v1/runtime/heartbeat",
            Some(runtime_token),
            Some(&json!({ "metadata": metadata })),
        )
        .await?;
        Ok(())
    }

    pub async fn assignments(&self, runtime_token: &str) -> Result<Vec<Assignment>, ApiError> {
        let value = self
            .request(Method::GET, "/api/v1/runtime/assignments", Some(runtime_token), None)
            .await?;
        serde_json::from_value(value.get("assignments").cloned().unwrap_or_else(|| json!([])))
            .map_err(|e| ApiError::Decode(e.to_string()))
    }

    pub async fn submit_bot_keys(
        &self,
        runtime_token: &str,
        bot_id: &str,
        payload: &Value,
    ) -> Result<SubmitKeysResponse, ApiError> {
        let value = self
            .request(
                Method::POST,
                &format!("/api/v1/runtime/bots/{bot_id}/keys"),
                Some(runtime_token),
                Some(payload),
            )
            .await?;
        serde_json::from_value(value).map_err(|e| ApiError::Decode(e.to_string()))
    }


    pub async fn rotate_bot_keys(
        &self,
        runtime_token: &str,
        bot_id: &str,
        payload: &Value,
    ) -> Result<SubmitKeysResponse, ApiError> {
        let value = self
            .request(
                Method::POST,
                &format!("/api/v1/runtime/bots/{bot_id}/keys/rotate"),
                Some(runtime_token),
                Some(payload),
            )
            .await?;
        serde_json::from_value(value).map_err(|e| ApiError::Decode(e.to_string()))
    }

    pub async fn ack_job(&self, runtime_token: &str, job_id: &str) -> Result<(), ApiError> {
        self.request(
            Method::POST,
            "/api/v1/runtime/jobs/ack",
            Some(runtime_token),
            Some(&json!({ "job_id": job_id })),
        )
        .await?;
        Ok(())
    }

    pub async fn get_events(
        &self,
        bot_token: &str,
        since_seq: i64,
        limit: i64,
    ) -> Result<EventsResponse, ApiError> {
        let value = self
            .request(
                Method::GET,
                &format!("/api/v1/bots/me/events?since_seq={since_seq}&limit={limit}"),
                Some(bot_token),
                None,
            )
            .await?;
        serde_json::from_value(value).map_err(|e| ApiError::Decode(e.to_string()))
    }

    pub async fn ack_events(&self, bot_token: &str, seq: i64) -> Result<(), ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/events/ack",
            Some(bot_token),
            Some(&json!({ "seq": seq })),
        )
        .await?;
        Ok(())
    }

    pub async fn report_event_outcome(
        &self,
        bot_token: &str,
        body: &Value,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/events/outcome",
            Some(bot_token),
            Some(body),
        )
        .await
    }

    pub async fn ack_command(&self, bot_token: &str, command_id: &str) -> Result<(), ApiError> {
        self.request(
            Method::POST,
            &format!("/api/v1/bots/me/commands/{command_id}/ack"),
            Some(bot_token),
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn submit_command_result(
        &self,
        bot_token: &str,
        command_id: &str,
        result_ciphertext: &str,
        result_type: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            &format!("/api/v1/bots/me/commands/{command_id}/result"),
            Some(bot_token),
            Some(&json!({
                "result_ciphertext": result_ciphertext,
                "result_type": result_type
            })),
        )
        .await
    }

    pub async fn bot_me(&self, bot_token: &str) -> Result<Value, ApiError> {
        self.request(Method::GET, "/api/v1/bots/me", Some(bot_token), None).await
    }

    pub async fn bot_bundle(
        &self,
        bot_token: &str,
        capsule_id: &str,
        version: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            &format!("/api/v1/capsules/{capsule_id}/versions/{version}/bot-bundle"),
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn state_get(
        &self,
        bot_token: &str,
        scope: &str,
        namespace: &str,
        key: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            &format!("/api/v1/bots/me/state/{scope}/{namespace}/{key}"),
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn state_list(
        &self,
        bot_token: &str,
        scope: &str,
        namespace: &str,
        prefix: Option<&str>,
        limit: i64,
    ) -> Result<Value, ApiError> {
        let mut path = format!("/api/v1/bots/me/state/{scope}/{namespace}?limit={limit}");
        if let Some(prefix) = prefix {
            path.push_str(&format!("&prefix={}", urlencode(prefix)));
        }
        self.request(Method::GET, &path, Some(bot_token), None).await
    }

    pub async fn state_put(
        &self,
        bot_token: &str,
        scope: &str,
        namespace: &str,
        key: &str,
        value_ciphertext: &str,
        if_version: Option<i64>,
        ttl_seconds: Option<i64>,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::PUT,
            &format!("/api/v1/bots/me/state/{scope}/{namespace}/{key}"),
            Some(bot_token),
            Some(&json!({
                "value_ciphertext": value_ciphertext,
                "if_version": if_version,
                "ttl_seconds": ttl_seconds
            })),
        )
        .await
    }

    pub async fn state_delete(
        &self,
        bot_token: &str,
        scope: &str,
        namespace: &str,
        key: &str,
        if_version: Option<i64>,
    ) -> Result<Value, ApiError> {
        let mut path = format!("/api/v1/bots/me/state/{scope}/{namespace}/{key}");
        if let Some(v) = if_version {
            path.push_str(&format!("?if_version={v}"));
        }
        self.request(Method::DELETE, &path, Some(bot_token), None).await
    }

    pub async fn state_transaction(
        &self,
        bot_token: &str,
        operations: &[Value],
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/state/transaction",
            Some(bot_token),
            Some(&json!({ "operations": operations })),
        )
        .await
    }

    pub async fn state_activate_put(
        &self,
        bot_token: &str,
        namespace: &str,
        key: &str,
        value_ciphertext: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/state/activate",
            Some(bot_token),
            Some(&json!({
                "namespace": namespace,
                "key": key,
                "value_ciphertext": value_ciphertext
            })),
        )
        .await
    }

    pub async fn state_migrate(
        &self,
        bot_token: &str,
        scope: &str,
        namespace: &str,
        from_version: i64,
        to_version: i64,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/state/migrate",
            Some(bot_token),
            Some(&json!({
                "scope": scope,
                "namespace": namespace,
                "from_version": from_version,
                "to_version": to_version
            })),
        )
        .await
    }

    pub async fn state_partitions(
        &self,
        bot_token: &str,
        namespace: &str,
    ) -> Result<Vec<String>, ApiError> {
        let value = self
            .request(
                Method::GET,
                &format!("/api/v1/bots/me/state/partitions/{namespace}"),
                Some(bot_token),
                None,
            )
            .await?;
        Ok(value
            .get("partitions")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default())
    }

    pub async fn list_settings(
        &self,
        bot_token: &str,
        scope_kind: Option<&str>,
    ) -> Result<Value, ApiError> {
        let path = match scope_kind {
            Some(s) => format!("/api/v1/bots/me/settings?scope_kind={s}"),
            None => "/api/v1/bots/me/settings".to_string(),
        };
        self.request(Method::GET, &path, Some(bot_token), None).await
    }

    pub async fn get_setting(
        &self,
        bot_token: &str,
        key: &str,
        scope_kind: Option<&str>,
        scope_id: Option<&str>,
    ) -> Result<Value, ApiError> {
        let mut path = format!("/api/v1/bots/me/settings/{key}");
        let mut sep = '?';
        if let Some(s) = scope_kind {
            path.push_str(&format!("{sep}scope_kind={s}"));
            sep = '&';
        }
        if let Some(id) = scope_id {
            path.push_str(&format!("{sep}scope_id={}", urlencode(id)));
        }
        self.request(Method::GET, &path, Some(bot_token), None).await
    }

    pub async fn write_setting(
        &self,
        bot_token: &str,
        key: &str,
        scope_kind: &str,
        scope_id: &str,
        value_encrypted_bot: &str,
        value_encrypted_client: Option<&str>,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::PUT,
            &format!("/api/v1/bots/me/settings/{key}"),
            Some(bot_token),
            Some(&json!({
                "scope_kind": scope_kind,
                "scope_id": scope_id,
                "value_encrypted_bot": value_encrypted_bot,
                "value_encrypted_client": value_encrypted_client
            })),
        )
        .await
    }

    pub async fn post_room_message(
        &self,
        bot_token: &str,
        room_id: &str,
        ciphertext: &str,
        signature: &str,
        reply_to: Option<&str>,
        attachment_ids: Option<&[String]>,
        request_id: Option<&str>,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            &format!("/api/v1/rooms/{room_id}/bot-messages"),
            Some(bot_token),
            Some(&json!({
                "ciphertext": ciphertext,
                "signature": signature,
                "reply_to": reply_to,
                "attachment_ids": attachment_ids,
                "request_id": request_id
            })),
        )
        .await
    }

    pub async fn bot_history(
        &self,
        bot_token: &str,
        room_id: &str,
        limit: i64,
        filters: &Value,
    ) -> Result<Value, ApiError> {
        let mut path = format!("/api/v1/bots/me/rooms/{room_id}/messages?limit={limit}");
        if let Some(obj) = filters.as_object() {
            for key in [
                "before",
                "after",
                "sender_id",
                "sender_type",
                "content_type",
            ] {
                if let Some(value) = obj.get(key).and_then(Value::as_str) {
                    path.push_str(&format!("&{key}={}", urlencode(value)));
                }
            }
            if let Some(epoch) = obj.get("epoch").and_then(Value::as_i64) {
                path.push_str(&format!("&epoch={epoch}"));
            }
        }
        self.request(Method::GET, &path, Some(bot_token), None).await
    }

    pub async fn bot_keypackages_count(&self, bot_token: &str) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            "/api/v1/bots/me/keypackages/count",
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn upload_bot_keypackages(
        &self,
        bot_token: &str,
        payload: Value,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/keypackages",
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn list_bot_welcomes(&self, bot_token: &str) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            "/api/v1/bots/me/welcomes",
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn get_bot_welcome(
        &self,
        bot_token: &str,
        welcome_id: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            &format!("/api/v1/bots/me/welcomes/{}", urlencode(welcome_id)),
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn consume_bot_welcome(
        &self,
        bot_token: &str,
        welcome_id: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            &format!("/api/v1/bots/me/welcomes/{}/consume", urlencode(welcome_id)),
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn bot_content(
        &self,
        bot_token: &str,
        room_id: &str,
        after: Option<&str>,
        limit: i64,
    ) -> Result<Value, ApiError> {
        let mut path = format!(
            "/api/v1/bots/me/rooms/{}/content?limit={}",
            urlencode(room_id),
            limit
        );
        if let Some(cursor) = after {
            path.push_str("&after=");
            path.push_str(&urlencode(cursor));
        }
        self.request(Method::GET, &path, Some(bot_token), None).await
    }

    pub async fn request_bot_self_repair(
        &self,
        bot_token: &str,
        room_id: &str,
        reason: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            &format!(
                "/api/v1/bots/me/rooms/{}/mls/self-repair",
                urlencode(room_id)
            ),
            Some(bot_token),
            Some(&json!({ "reason": reason })),
        )
        .await
    }

    pub async fn publish_surface_state(
        &self,
        bot_token: &str,
        surface_id: &str,
        payload: Value,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            &format!("/api/v1/bots/me/surfaces/{surface_id}/state"),
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn send_user_message(
        &self,
        bot_token: &str,
        payload: Value,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/messages",
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn llm_complete(
        &self,
        bot_token: &str,
        payload: Value,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/llm/complete",
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn proxy(&self, bot_token: &str, payload: Value) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/proxy",
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn create_timer(&self, bot_token: &str, payload: Value) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/timers",
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn register_ack(&self, bot_token: &str, payload: Value) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/acks",
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn append_ledger(
        &self,
        bot_token: &str,
        stream_id: &str,
        ciphertext: &str,
        prev_hash: Option<&str>,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            &format!("/api/v1/bots/me/ledger/{stream_id}/append"),
            Some(bot_token),
            Some(&json!({ "ciphertext": ciphertext, "prev_hash": prev_hash })),
        )
        .await
    }

    pub async fn enqueue_operator(
        &self,
        bot_token: &str,
        payload: Value,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::POST,
            "/api/v1/bots/me/operator-queue",
            Some(bot_token),
            Some(&payload),
        )
        .await
    }

    pub async fn bot_operators(&self, bot_token: &str) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            "/api/v1/bots/me/operators",
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn user_encryption_key(
        &self,
        bot_token: &str,
        user_id: &str,
    ) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            &format!("/api/v1/bots/me/kt/user/{user_id}"),
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn bot_lookup_user(&self, bot_token: &str, user_id: &str) -> Result<Value, ApiError> {
        self.request(
            Method::GET,
            &format!("/api/v1/bots/me/users/{}", urlencode(user_id)),
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn delete_timer(&self, bot_token: &str, timer_id: &str) -> Result<Value, ApiError> {
        self.request(
            Method::DELETE,
            &format!("/api/v1/bots/me/timers/{timer_id}"),
            Some(bot_token),
            None,
        )
        .await
    }

    pub async fn issue_command(&self, _bot_token: &str, payload: Value) -> Result<Value, ApiError> {
        let _ = payload;
        Ok(Value::Null)
    }
}

fn urlencode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ControlMessage {
    #[serde(rename = "type")]
    pub kind: String,
    pub job: Option<RuntimeJob>,
    #[serde(rename = "jobId")]
    pub job_id: Option<String>,
}
