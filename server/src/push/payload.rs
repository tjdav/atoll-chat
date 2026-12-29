use chrono::Utc;
use serde::Serialize;
use ulid::Ulid;

#[derive(Debug, Clone, Serialize)]
pub struct NotificationPayload {
    #[serde(rename = "type")]
    pub notification_type: String, // "message"
    pub title: String,
    pub body: String,
    pub room_id: String,
    pub sender_ref: String,
    pub encrypted_payload: String, // notification-preview-v1 ciphertext for one subscription, or empty
    pub notification_id: String,   // ULID
    pub priority: String,          // "high" | "normal"
    pub collapse_key: String,      // room_id
    pub timestamp: String,         // ISO 8601 UTC
    #[serde(skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subscription_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_id: Option<String>,
}

/// Builds the E2EE-safe generic notification payload.
///
/// Message content is end-to-end encrypted and the server never has the
/// plaintext, so transports keep generic title/body fallbacks. Senders may
/// attach an opaque per-subscription encrypted preview that native receivers
/// decrypt locally.
pub fn build_message_payload(room_id: &str, sender_ref: &str) -> NotificationPayload {
    NotificationPayload {
        notification_type: "message".to_string(),
        title: "Atoll Chat".to_string(),
        body: "New message".to_string(),
        room_id: room_id.to_string(),
        sender_ref: sender_ref.to_string(),
        encrypted_payload: String::new(),
        notification_id: Ulid::new().to_string(),
        priority: "high".to_string(),
        collapse_key: room_id.to_string(),
        timestamp: Utc::now().to_rfc3339(),
        call_id: None,
        mode: None,
        action_token: None,
        expires_at: None,
        subscription_id: None,
        preview_id: None,
    }
}

/// Builds a call notification payload. `encrypted_payload` is opaque ciphertext
/// encrypted for one subscription; `title`/`body` stay generic so the server
/// never stores or leaks caller/room names.
pub fn build_call_payload(
    call_id: &str,
    room_id: &str,
    mode: &str,
    sender_ref: &str,
    encrypted_payload: &str,
    action_token: &str,
    expires_at: &str,
) -> NotificationPayload {
    let video = mode == "video";
    NotificationPayload {
        notification_type: "call".to_string(),
        title: "Atoll Chat".to_string(),
        body: if video { "Incoming video call" } else { "Incoming voice call" }.to_string(),
        room_id: room_id.to_string(),
        sender_ref: sender_ref.to_string(),
        encrypted_payload: encrypted_payload.to_string(),
        notification_id: Ulid::new().to_string(),
        priority: "high".to_string(),
        collapse_key: call_id.to_string(),
        timestamp: Utc::now().to_rfc3339(),
        call_id: Some(call_id.to_string()),
        mode: Some(mode.to_string()),
        action_token: Some(action_token.to_string()),
        expires_at: Some(expires_at.to_string()),
        subscription_id: None,
        preview_id: None,
    }
}

/// Dismisses an incoming call on devices that did not answer/decline.
pub fn build_call_dismiss_payload(
    notification_type: &str,
    call_id: &str,
    room_id: &str,
) -> NotificationPayload {
    NotificationPayload {
        notification_type: notification_type.to_string(),
        title: "Atoll Chat".to_string(),
        body: String::new(),
        room_id: room_id.to_string(),
        sender_ref: String::new(),
        encrypted_payload: String::new(),
        notification_id: Ulid::new().to_string(),
        priority: "high".to_string(),
        collapse_key: call_id.to_string(),
        timestamp: Utc::now().to_rfc3339(),
        call_id: Some(call_id.to_string()),
        mode: None,
        action_token: None,
        expires_at: None,
        subscription_id: None,
        preview_id: None,
    }
}
