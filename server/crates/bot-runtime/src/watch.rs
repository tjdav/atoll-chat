//! Declarative `watch-pattern` matching over decrypted room messages.

use crate::mls::MlsDecodedMessage;
use serde_json::{json, Value};

#[derive(Debug, Clone)]
pub struct WatchMessage {
    pub room_id: String,
    pub message_id: String,
    pub sender_type: String,
    pub sender_id: String,
    pub sender_client_id: Option<String>,
    pub bot_id: Option<String>,
    pub content_type: String,
    pub text: String,
    pub attachments: Option<Value>,
    pub reply_to: Option<String>,
    pub epoch: i64,
    pub seq: i64,
    pub timestamp: Option<String>,
}

impl WatchMessage {
    pub fn from_decoded(message: &MlsDecodedMessage) -> Self {
        Self {
            room_id: message.room_id.clone(),
            message_id: message.message_id.clone(),
            sender_type: message.sender_type.clone(),
            sender_id: message.sender_id.clone(),
            sender_client_id: message.sender_client_id.clone(),
            bot_id: message.bot_id.clone(),
            content_type: message.content_type.clone(),
            text: message.text.clone().unwrap_or_default(),
            attachments: message.attachments.clone(),
            reply_to: message.reply_to.clone(),
            epoch: message.epoch,
            seq: message.seq,
            timestamp: message.timestamp.clone(),
        }
    }

    pub fn from_event_payload(room_id: &str, payload: &Value, actor: &Value) -> Self {
        let str_field = |keys: &[&str]| -> Option<String> {
            keys.iter()
                .find_map(|key| payload.get(*key).and_then(Value::as_str))
                .map(str::to_string)
        };
        let sender_type = str_field(&["senderType", "sender_type"])
            .or_else(|| actor.get("kind").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| "user".to_string());
        let sender_id = str_field(&["senderId", "sender_id"])
            .or_else(|| actor.get("id").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        let message_id = str_field(&["messageId", "message_id", "id"]).unwrap_or_default();
        let text = str_field(&["text", "content", "plaintext"]).unwrap_or_default();
        let content_type =
            str_field(&["contentType", "content_type"]).unwrap_or_else(|| "application".to_string());
        let room_id = str_field(&["roomId", "room_id"]).unwrap_or_else(|| room_id.to_string());
        Self {
            room_id,
            message_id,
            sender_type,
            sender_id,
            sender_client_id: str_field(&["senderClientId", "sender_client_id"]),
            bot_id: str_field(&["botId", "bot_id"]),
            content_type,
            text,
            attachments: payload
                .get("attachments")
                .or_else(|| payload.get("attachment_ids"))
                .cloned()
                .filter(|value| !value.is_null()),
            reply_to: str_field(&["replyTo", "reply_to"]),
            epoch: payload.get("epoch").and_then(Value::as_i64).unwrap_or(0),
            seq: payload.get("seq").and_then(Value::as_i64).unwrap_or(0),
            timestamp: str_field(&["createdAt", "timestamp", "created_at"]),
        }
    }

    pub fn payload_value(&self) -> Value {
        json!({
            "roomId": self.room_id,
            "messageId": self.message_id,
            "senderId": self.sender_id,
            "senderType": self.sender_type,
            "senderClientId": self.sender_client_id,
            "botId": self.bot_id,
            "contentType": self.content_type,
            "text": self.text,
            "content": self.text,
            "attachments": self.attachments,
            "replyTo": self.reply_to,
            "epoch": self.epoch,
            "seq": self.seq,
            "createdAt": self.timestamp
        })
    }

    pub fn event_value(&self, bot_id: &str, actor: &Value) -> Value {
        let payload = self.payload_value();
        json!({
            "schemaVersion": "1.0",
            "eventId": format!("content:{}", self.message_id),
            "type": "room.message",
            "botId": bot_id,
            "createdAt": self.timestamp,
            "context": {
                "actor": actor,
                "roomId": self.room_id
            },
            "payload": payload,
            "messageId": self.message_id,
            "roomId": self.room_id,
            "senderId": self.sender_id,
            "senderType": self.sender_type,
            "contentType": self.content_type,
            "text": self.text,
            "content": self.text,
            "replyTo": self.reply_to
        })
    }

    pub fn filter_field(&self, key: &str) -> Value {
        let normalized: String = key
            .chars()
            .filter(|ch| *ch != '_' && *ch != '-')
            .flat_map(|ch| ch.to_lowercase())
            .collect();
        match normalized.as_str() {
            "sendertype" | "senderkind" => json!(self.sender_type),
            "senderid" | "sender" | "author" | "authorid" => json!(self.sender_id),
            "senderclientid" | "clientid" => json!(self.sender_client_id),
            "botid" => json!(self.bot_id),
            "contenttype" | "type" => json!(self.content_type),
            "messageid" | "id" => json!(self.message_id),
            "roomid" | "room" => json!(self.room_id),
            "replyto" | "replytoid" => json!(self.reply_to),
            "text" | "content" | "plaintext" => json!(self.text),
            "attachments" => self.attachments.clone().unwrap_or(Value::Null),
            "epoch" => json!(self.epoch),
            "seq" => json!(self.seq),
            "createdat" | "timestamp" => json!(self.timestamp),
            _ => Value::Null,
        }
    }
}

fn scalar_eq(actual: &Value, expected: &Value) -> bool {
    match (actual, expected) {
        (Value::String(a), Value::String(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Null, Value::Null) => true,
        _ => actual == expected,
    }
}

fn filter_matches(actual: &Value, expected: &Value) -> bool {
    match expected {
        Value::Null => actual.is_null(),
        Value::Array(items) => items.iter().any(|item| filter_matches(actual, item)),
        Value::Object(map) => {
            if map.is_empty() {
                return scalar_eq(actual, expected);
            }
            let is_operator = map
                .keys()
                .all(|key| matches!(key.as_str(), "eq" | "ne" | "in" | "contains" | "exists" | "prefix" | "suffix" | "startsWith" | "endsWith"));
            if !is_operator {
                return scalar_eq(actual, expected);
            }
            for (operator, operand) in map {
                let ok = match operator.as_str() {
                    "eq" => filter_matches(actual, operand),
                    "ne" => !filter_matches(actual, operand),
                    "in" => match operand {
                        Value::Array(items) => items.iter().any(|item| scalar_eq(actual, item)),
                        Value::String(haystack) => actual
                            .as_str()
                            .map(|value| haystack.contains(value))
                            .unwrap_or(false),
                        _ => false,
                    },
                    "contains" => match (actual, operand) {
                        (Value::String(value), Value::String(needle)) => value.contains(needle),
                        (Value::Array(items), needle) => items.iter().any(|item| item == needle),
                        _ => false,
                    },
                    "exists" => {
                        let exists = !actual.is_null();
                        operand.as_bool().map(|want| exists == want).unwrap_or(false)
                    }
                    "prefix" | "startsWith" => match (actual.as_str(), operand.as_str()) {
                        (Some(value), Some(prefix)) => value.starts_with(prefix),
                        _ => false,
                    },
                    "suffix" | "endsWith" => match (actual.as_str(), operand.as_str()) {
                        (Some(value), Some(suffix)) => value.ends_with(suffix),
                        _ => false,
                    },
                    _ => false,
                };
                if !ok {
                    return false;
                }
            }
            true
        }
        scalar => scalar_eq(actual, scalar),
    }
}

fn scope_string_matches(scope: &str, room_id: &str) -> bool {
    let scope = scope.trim();
    if scope.is_empty()
        || scope == "*"
        || scope.eq_ignore_ascii_case("current")
        || scope.eq_ignore_ascii_case("all")
        || scope.eq_ignore_ascii_case("any")
    {
        return true;
    }
    scope == room_id
}

fn room_scope_matches(scope: Option<&Value>, room_id: &str) -> bool {
    match scope {
        None | Some(Value::Null) => true,
        Some(Value::String(value)) => scope_string_matches(value, room_id),
        Some(Value::Array(items)) => items.iter().any(|item| match item {
            Value::String(value) => scope_string_matches(value, room_id),
            _ => false,
        }),
        Some(Value::Object(map)) => {
            if map.get("current").and_then(Value::as_bool) == Some(true) {
                return true;
            }
            if let Some(rooms) = map.get("rooms").or_else(|| map.get("roomIds")) {
                return match rooms {
                    Value::Array(items) => items.iter().any(|item| {
                        item.as_str()
                            .map(|value| scope_string_matches(value, room_id))
                            .unwrap_or(false)
                    }),
                    Value::String(value) => scope_string_matches(value, room_id),
                    _ => false,
                };
            }
            if let Some(value) = map
                .get("roomId")
                .or_else(|| map.get("room_id"))
                .or_else(|| map.get("id"))
            {
                return value
                    .as_str()
                    .map(|value| scope_string_matches(value, room_id))
                    .unwrap_or(false);
            }
            false
        }
        _ => false,
    }
}

fn regex_match(pattern: &str, value: &str) -> Option<String> {
    if pattern.contains('\\') {
        // Reject common backreference and lookaround constructs explicitly.
        // The `regex` crate also rejects backreferences/lookaround at compile time.
        for marker in ["\\1", "\\2", "\\3", "\\k<", "(?=", "(?!", "(?<=", "(?<!"] {
            if pattern.contains(marker) {
                return None;
            }
        }
    }
    let regex = regex::RegexBuilder::new(pattern)
        .size_limit(1_000_000)
        .dfa_size_limit(1_000_000)
        .build()
        .ok()?;
    regex.find(value).map(|matched| matched.as_str().to_string())
}

/// Evaluates a fully configured `watch-pattern` against one decrypted message.
/// Returns the matched text (or checked field value for an empty pattern).
pub fn watch_pattern_matches(config: &Value, message: &WatchMessage) -> Option<String> {
    if !room_scope_matches(config.get("roomScope").or_else(|| config.get("room_scope")), &message.room_id) {
        return None;
    }
    if let Some(filters) = config
        .get("filters")
        .filter(|value| !value.is_null())
    {
        let map = filters.as_object()?;
        for (key, expected) in map {
            if !filter_matches(&message.filter_field(key), expected) {
                return None;
            }
        }
    }
    let target = config
        .get("target")
        .and_then(Value::as_str)
        .unwrap_or("text");
    let field = match target {
        "text" => message.text.clone(),
        "contentType" | "content_type" => message.content_type.clone(),
        "senderType" | "sender_type" => message.sender_type.clone(),
        _ => return None,
    };
    let pattern = config
        .get("pattern")
        .and_then(Value::as_str)
        .unwrap_or("");
    if pattern.is_empty() {
        return Some(field);
    }
    if let Some(regex_body) = pattern.strip_prefix("re:") {
        regex_match(regex_body, &field)
    } else if field.contains(pattern) {
        Some(pattern.to_string())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message() -> WatchMessage {
        WatchMessage {
            room_id: "room_1".into(),
            message_id: "msg_1".into(),
            sender_type: "user".into(),
            sender_id: "user_1".into(),
            sender_client_id: Some("client_1".into()),
            bot_id: None,
            content_type: "application".into(),
            text: "Please deploy ProjectX now".into(),
            attachments: None,
            reply_to: None,
            epoch: 2,
            seq: 3,
            timestamp: Some("2027-01-01T00:00:00Z".into()),
        }
    }

    #[test]
    fn literal_patterns_are_case_sensitive_substrings() {
        let msg = message();
        assert_eq!(
            watch_pattern_matches(&json!({"pattern": "ProjectX"}), &msg),
            Some("ProjectX".to_string())
        );
        assert_eq!(
            watch_pattern_matches(&json!({"pattern": "projectx"}), &msg),
            None
        );
        assert_eq!(
            watch_pattern_matches(
                &json!({"pattern": "deploy ProjectX", "target": "text"}),
                &msg
            ),
            Some("deploy ProjectX".to_string())
        );
    }

    #[test]
    fn explicit_regex_prefix_uses_bounded_regex() {
        let msg = message();
        assert_eq!(
            watch_pattern_matches(&json!({"pattern": "re:Project[W-Z]+"}), &msg),
            Some("ProjectX".to_string())
        );
        assert_eq!(
            watch_pattern_matches(&json!({"pattern": "re:project[W-Z]+"}), &msg),
            None
        );
        assert_eq!(
            watch_pattern_matches(&json!({"pattern": "re:["}), &msg),
            None
        );
        assert_eq!(
            watch_pattern_matches(&json!({"pattern": "re:(ProjectX)\\1"}), &msg),
            None
        );
    }

    #[test]
    fn targets_content_type_and_sender_type() {
        let msg = message();
        assert_eq!(
            watch_pattern_matches(
                &json!({"pattern": "application", "target": "contentType"}),
                &msg
            ),
            Some("application".to_string())
        );
        assert_eq!(
            watch_pattern_matches(
                &json!({"pattern": "user", "target": "senderType"}),
                &msg
            ),
            Some("user".to_string())
        );
        assert_eq!(
            watch_pattern_matches(
                &json!({"pattern": "bot", "target": "senderType"}),
                &msg
            ),
            None
        );
    }

    #[test]
    fn filters_enforce_sender_and_metadata_with_operators() {
        let msg = message();
        assert!(watch_pattern_matches(
            &json!({
                "pattern": "ProjectX",
                "filters": {"senderType": "user", "contentType": "application"}
            }),
            &msg
        )
        .is_some());
        assert!(watch_pattern_matches(
            &json!({
                "pattern": "ProjectX",
                "filters": {"senderType": "bot"}
            }),
            &msg
        )
        .is_none());
        assert!(watch_pattern_matches(
            &json!({
                "pattern": "",
                "filters": {"senderId": {"in": ["user_1", "user_2"]}}
            }),
            &msg
        )
        .is_some());
        assert!(watch_pattern_matches(
            &json!({
                "pattern": "",
                "filters": {"senderId": {"eq": "user_2"}}
            }),
            &msg
        )
        .is_none());
        assert!(watch_pattern_matches(
            &json!({
                "pattern": "",
                "filters": {"roomId": ["room_1"]}
            }),
            &msg
        )
        .is_some());
    }

    #[test]
    fn room_scope_limits_explicit_rooms_and_allows_current() {
        let msg = message();
        assert!(watch_pattern_matches(
            &json!({"pattern": "ProjectX", "roomScope": "current"}),
            &msg
        )
        .is_some());
        assert!(watch_pattern_matches(
            &json!({"pattern": "ProjectX", "roomScope": "room_1"}),
            &msg
        )
        .is_some());
        assert!(watch_pattern_matches(
            &json!({"pattern": "ProjectX", "roomScope": "room_2"}),
            &msg
        )
        .is_none());
        assert!(watch_pattern_matches(
            &json!({"pattern": "ProjectX", "roomScope": ["room_2", "room_1"]}),
            &msg
        )
        .is_some());
        assert!(watch_pattern_matches(
            &json!({"pattern": "ProjectX", "roomScope": {"roomId": "room_2"}}),
            &msg
        )
        .is_none());
    }
}
