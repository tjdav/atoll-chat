use chrono::DateTime;
use server::push::payload::{build_call_dismiss_payload, build_call_payload, build_message_payload};

#[test]
fn test_payload_fields() {
    let payload = build_message_payload("room-123", "AAAAAAAAAAAAAAAAAAAAAA");

    assert_eq!(payload.notification_type, "message");
    assert_eq!(payload.title, "Atoll Chat");
    assert_eq!(payload.body, "New message");
    assert_eq!(payload.room_id, "room-123");
    assert_eq!(payload.sender_ref, "AAAAAAAAAAAAAAAAAAAAAA");
    assert_eq!(payload.encrypted_payload, "");
    assert_eq!(payload.priority, "high");
    assert_eq!(payload.collapse_key, "room-123");
}

#[test]
fn test_notification_id_uniqueness() {
    let p1 = build_message_payload("room-1", "AAAAAAAAAAAAAAAAAAAAAA");
    let p2 = build_message_payload("room-1", "AAAAAAAAAAAAAAAAAAAAAA");

    assert_ne!(p1.notification_id, p2.notification_id);
    assert!(!p1.notification_id.is_empty());
    assert!(!p2.notification_id.is_empty());
}

#[test]
fn test_timestamp_iso8601() {
    let payload = build_message_payload("room-1", "AAAAAAAAAAAAAAAAAAAAAA");

    let parsed = DateTime::parse_from_rfc3339(&payload.timestamp);
    assert!(
        parsed.is_ok(),
        "timestamp should be valid ISO 8601 / RFC 3339"
    );
}

#[test]
fn test_payload_json_serialization() {
    let payload = build_message_payload("room-789", "AAAAAAAAAAAAAAAAAAAAAA");

    let json_val = serde_json::to_value(&payload).expect("should serialize to JSON value");

    assert_eq!(json_val["type"], "message");
    assert_eq!(json_val["title"], "Atoll Chat");
    assert_eq!(json_val["body"], "New message");
    assert_eq!(json_val["room_id"], "room-789");
    assert_eq!(json_val["sender_ref"], "AAAAAAAAAAAAAAAAAAAAAA");
    assert!(json_val.get("sender_user_id").is_none());
    assert_eq!(json_val["encrypted_payload"], "");
    assert_eq!(json_val["priority"], "high");
    assert_eq!(json_val["collapse_key"], "room-789");
    assert_eq!(json_val["notification_id"], payload.notification_id);
    assert_eq!(json_val["timestamp"], payload.timestamp);
}


#[test]
fn test_call_payload_carries_encrypted_preview_and_action_token() {
    let payload = build_call_payload(
        "call-1",
        "room-2",
        "video",
        "sender-ref",
        "encrypted-preview",
        "action-token",
        "2026-12-27T14:00:45Z",
    );
    assert_eq!(payload.notification_type, "call");
    assert_eq!(payload.body, "Incoming video call");
    assert_eq!(payload.call_id.as_deref(), Some("call-1"));
    assert_eq!(payload.mode.as_deref(), Some("video"));
    assert_eq!(payload.encrypted_payload, "encrypted-preview");
    assert_eq!(payload.action_token.as_deref(), Some("action-token"));
    assert_eq!(payload.collapse_key, "call-1");
    let json_val = serde_json::to_value(&payload).unwrap();
    assert_eq!(json_val["type"], "call");
    assert_eq!(json_val["call_id"], "call-1");
    assert_eq!(json_val["action_token"], "action-token");
}

#[test]
fn test_call_dismiss_payload_is_metadata_only() {
    let payload = build_call_dismiss_payload("call.answered", "call-1", "room-2");
    assert_eq!(payload.notification_type, "call.answered");
    assert_eq!(payload.call_id.as_deref(), Some("call-1"));
    assert_eq!(payload.encrypted_payload, "");
    assert!(payload.action_token.is_none());
}
