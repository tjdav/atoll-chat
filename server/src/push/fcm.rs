use reqwest::Client as ReqwestClient;
use serde_json::json;
use std::fs;
use std::time::Duration;
use yup_oauth2::authenticator::DefaultAuthenticator;
use yup_oauth2::{ServiceAccountAuthenticator, ServiceAccountKey};

use crate::config::Config;
use crate::push::payload::NotificationPayload;
use crate::push::sender::{platform, PushSender, SendError};
use crate::push::subscriptions::PushSubscription;
use crate::push::vapid::PushError;

pub struct FcmSender {
    client: ReqwestClient,
    project_id: String,
    auth: DefaultAuthenticator,
    base_url: String,
}

impl FcmSender {
    pub async fn new(config: &Config) -> Result<Option<Self>, PushError> {
        let base_url = config
            .push_gateway_url
            .as_deref()
            .unwrap_or("https://fcm.googleapis.com");
        Self::new_internal(config, base_url).await
    }

    pub async fn new_with_base_url(
        config: &Config,
        base_url: &str,
    ) -> Result<Option<Self>, PushError> {
        Self::new_internal(config, base_url).await
    }

    async fn new_internal(config: &Config, base_url: &str) -> Result<Option<Self>, PushError> {
        let json_path_or_inline = match &config.push_fcm_service_account_json {
            Some(s) => s,
            None => return Ok(None),
        };

        let json_bytes = if json_path_or_inline.starts_with('{') {
            json_path_or_inline.as_bytes().to_vec()
        } else {
            fs::read(json_path_or_inline).map_err(|e| {
                PushError::InvalidConfig(format!(
                    "failed to read FCM service account file '{json_path_or_inline}': {e}"
                ))
            })?
        };

        let key: ServiceAccountKey = serde_json::from_slice(&json_bytes).map_err(|e| {
            PushError::InvalidConfig(format!("invalid FCM service account JSON: {e}"))
        })?;

        let project_id = key.project_id.clone().ok_or_else(|| {
            PushError::InvalidConfig("missing project_id in FCM service account JSON".to_string())
        })?;

        let auth = ServiceAccountAuthenticator::builder(key)
            .build()
            .await
            .map_err(|e| {
                PushError::InvalidConfig(format!("failed to create FCM authenticator: {e}"))
            })?;

        let client = ReqwestClient::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| {
                PushError::InvalidConfig(format!("failed to build reqwest client for FCM: {e}"))
            })?;

        Ok(Some(Self {
            client,
            project_id,
            auth,
            base_url: base_url.trim_end_matches('/').to_string(),
        }))
    }
}

#[async_trait::async_trait]
impl PushSender for FcmSender {
    fn platform(&self) -> &'static str {
        platform::ANDROID
    }

    async fn send(
        &self,
        subscription: &PushSubscription,
        payload: &NotificationPayload,
    ) -> Result<(), SendError> {
        let push_token = subscription
            .push_token
            .as_deref()
            .ok_or_else(|| SendError::Permanent("missing push token for Android".to_string()))?;

        if push_token.trim().is_empty() {
            return Err(SendError::Permanent(
                "empty push token for Android".to_string(),
            ));
        }

        let scopes = &["https://www.googleapis.com/auth/firebase.messaging"];
        let token = self.auth.token(scopes).await.map_err(|e| {
            SendError::Permanent(format!("failed to acquire OAuth token for FCM: {e}"))
        })?;

        let token_str = token.token().ok_or_else(|| {
            SendError::Permanent("FCM OAuth token response contained no token string".to_string())
        })?;

        let url = format!(
            "{}/v1/projects/{}/messages:send",
            self.base_url, self.project_id
        );

        let mut data = serde_json::Map::new();
        data.insert("type".to_string(), json!(payload.notification_type));
        data.insert("room_id".to_string(), json!(payload.room_id));
        data.insert("sender_ref".to_string(), json!(payload.sender_ref));
        data.insert("encrypted_payload".to_string(), json!(payload.encrypted_payload));
        data.insert("notification_id".to_string(), json!(payload.notification_id));
        data.insert("priority".to_string(), json!(payload.priority));
        data.insert("collapse_key".to_string(), json!(payload.collapse_key));
        data.insert("timestamp".to_string(), json!(payload.timestamp));
        data.insert("title".to_string(), json!(payload.title));
        data.insert("body".to_string(), json!(payload.body));
        if let Some(ref call_id) = payload.call_id {
            data.insert("call_id".to_string(), json!(call_id));
        }
        if let Some(ref mode) = payload.mode {
            data.insert("mode".to_string(), json!(mode));
        }
        if let Some(ref token) = payload.action_token {
            data.insert("action_token".to_string(), json!(token));
        }
        if let Some(ref expires_at) = payload.expires_at {
            data.insert("expires_at".to_string(), json!(expires_at));
        }
        if let Some(ref subscription_id) = payload.subscription_id {
            data.insert("subscription_id".to_string(), json!(subscription_id));
        }
        if let Some(ref preview_id) = payload.preview_id {
            data.insert("preview_id".to_string(), json!(preview_id));
        }
        let is_call = payload.notification_type == "call"
            || payload.notification_type.starts_with("call.");
        let data_only = is_call || payload.notification_type == "message";
        let body = if data_only {
            json!({
                "message": {
                    "token": push_token,
                    "data": data,
                    "android": {
                        "priority": "high",
                        "ttl": if payload.notification_type == "message" { "86400s" } else { "45s" },
                        "collapse_key": payload.collapse_key
                    }
                }
            })
        } else {
            json!({
                "message": {
                    "token": push_token,
                    "notification": {
                        "title": payload.title,
                        "body": payload.body
                    },
                    "data": data,
                    "android": {
                        "priority": "high",
                        "collapse_key": payload.collapse_key,
                        "notification": {
                            "channel_id": "messages_v2",
                            "click_action": "FCM_PLUGIN_ACTIVITY"
                        }
                    }
                }
            })
        };

        let response = self
            .client
            .post(&url)
            .header("Authorization", format!("Bearer {}", token_str))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| SendError::Transient(format!("FCM request failed: {e}")))?;

        let status = response.status();
        let status_code = status.as_u16();

        if status.is_success() {
            return Ok(());
        }

        let response_text = response
            .text()
            .await
            .unwrap_or_else(|_| "<failed to read body>".to_string());

        let is_unregistered = response_text.contains("UNREGISTERED");

        if status_code == 404 || (status_code == 400 && is_unregistered) {
            Err(SendError::Gone(format!(
                "FCM returned status {status_code}: {response_text}"
            )))
        } else if status_code == 401 {
            Err(SendError::Permanent(format!(
                "FCM unauthorized (401): {response_text}"
            )))
        } else if status_code == 429 || status_code == 503 || status.is_server_error() {
            Err(SendError::Transient(format!(
                "FCM server/rate limit error ({status_code}): {response_text}"
            )))
        } else if status.is_client_error() {
            Err(SendError::Permanent(format!(
                "FCM client error ({status_code}): {response_text}"
            )))
        } else {
            Err(SendError::Transient(format!(
                "FCM unexpected status ({status_code}): {response_text}"
            )))
        }
    }
}
