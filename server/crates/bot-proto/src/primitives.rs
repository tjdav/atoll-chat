//! Canonical primitive registry shared by the builder engine and runtime.

use jsonschema::Validator;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChildrenPolicy {
    pub allowed: bool,
    pub min: usize,
    pub max: Option<usize>,
    pub sequential: bool,
}

impl ChildrenPolicy {
    pub fn to_json(self) -> Value {
        let mut value = json!({
            "allowed": self.allowed,
            "min": self.min,
            "sequential": self.sequential
        });
        if let Some(max) = self.max {
            value["max"] = json!(max);
        }
        value
    }
}

const TRIGGER_POLICY: ChildrenPolicy = ChildrenPolicy {
    allowed: true,
    min: 0,
    max: Some(64),
    sequential: true,
};

const BODY_POLICY: ChildrenPolicy = ChildrenPolicy {
    allowed: true,
    min: 1,
    max: Some(64),
    sequential: true,
};

const LEAF_POLICY: ChildrenPolicy = ChildrenPolicy {
    allowed: false,
    min: 0,
    max: Some(0),
    sequential: true,
};

#[derive(Debug, Clone, Copy)]
pub struct PrimitiveSpec {
    pub id: &'static str,
    pub kind: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub capabilities: &'static [&'static str],
    pub status: &'static str,
    pub rationale: Option<&'static str>,
    /// `None` means dynamic port names are allowed (branch cases);
    /// `Some(names)` constrains named ports, including an empty list for none.
    pub allowed_ports: Option<&'static [&'static str]>,
    pub children_policy: ChildrenPolicy,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrimitiveValidationError {
    pub code: &'static str,
    pub path: String,
    pub message: String,
}

impl PrimitiveSpec {
    pub fn config_schema(&self) -> Value {
        config_schema_for(self.id).expect("registered primitive must have a config schema")
    }
}

fn object_schema(mut properties: Value, required: &[&str]) -> Value {
    if let Some(map) = properties.as_object_mut() {
        map.entry("as".to_string())
            .or_insert_with(|| json!({"type": "string", "minLength": 1, "maxLength": 128}));
    }
    let mut schema = json!({
        "type": "object",
        "additionalProperties": false,
        "properties": properties
    });
    if !required.is_empty() {
        schema["required"] = json!(required);
    }
    schema
}

fn int_or_template(minimum: i64, maximum: Option<i64>) -> Value {
    let mut integer = json!({"type": "integer", "minimum": minimum});
    if let Some(max) = maximum {
        integer["maximum"] = json!(max);
    }
    json!({
        "oneOf": [
            integer,
            {"type": "string", "minLength": 1, "maxLength": 128}
        ]
    })
}

fn number_or_template() -> Value {
    json!({
        "oneOf": [
            {"type": "number"},
            {"type": "string", "minLength": 1, "maxLength": 128}
        ]
    })
}

fn bool_or_template() -> Value {
    json!({
        "oneOf": [
            {"type": "boolean"},
            {"type": "string", "minLength": 1, "maxLength": 128}
        ]
    })
}

fn object_or_template() -> Value {
    json!({
        "oneOf": [
            {"type": "object"},
            {"type": "string", "minLength": 1, "maxLength": 2048}
        ]
    })
}

fn array_or_template() -> Value {
    json!({
        "oneOf": [
            {"type": "array"},
            {"type": "string", "minLength": 1, "maxLength": 2048}
        ]
    })
}

fn condition_schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["op"],
        "properties": {
            "op": {
                "type": "string",
                "enum": ["eq", "ne", "lt", "lte", "gt", "gte", "contains", "startsWith", "endsWith", "exists", "in", "and", "or", "not"]
            },
            "left": {},
            "right": {},
            "path": {"type": "string"},
            "value": {},
            "args": {"type": "array", "items": {"type": "object"}}
        }
    })
}

pub fn config_schema_for(id: &str) -> Option<Value> {
    let mut schema = match id {
        "expose-command" => object_schema(json!({
            "name": {"type": "string", "minLength": 1, "maxLength": 128},
            "description": {"type": "string", "maxLength": 1000},
            "argsSchema": {"type": "object"},
            "requiredRole": {"type": "string", "enum": ["owner", "admin", "member"]},
            "invocableBy": {
                "type": "array",
                "minItems": 1,
                "uniqueItems": true,
                "items": {"type": "string", "enum": ["user", "bot", "capsule"]}
            },
            "descriptionKey": {"type": "string", "minLength": 1, "maxLength": 128}
        }), &["name"]),
        "watch-pattern" => object_schema(json!({
            "pattern": {"type": "string", "maxLength": 2000},
            "target": {"type": "string", "enum": ["text", "contentType", "senderType"]},
            "roomScope": {},
            "filters": {"type": "object"}
        }), &["pattern"]),
        "schedule-task" => object_schema(json!({
            "id": {"type": "string", "minLength": 1, "maxLength": 128},
            "name": {"type": "string", "minLength": 1, "maxLength": 128},
            "schedule": {
                "type": "object",
                "additionalProperties": false,
                "required": ["kind", "when"],
                "properties": {
                    "kind": {"type": "string", "enum": ["recurring", "once", "interval"]},
                    "when": {"type": "string", "minLength": 1, "maxLength": 256},
                    "timezone": {"type": "string", "minLength": 1, "maxLength": 64},
                    "catchup": {
                        "type": "string",
                        "enum": ["skip", "coalesce", "run-all", "fire-once-if-still-relevant"]
                    }
                }
            },
            "scope": {"type": "string", "minLength": 1, "maxLength": 128},
            "payload": {}
        }), &["name", "schedule"]),
        "webhook-receive" => object_schema(json!({
            "hookId": {"type": "string", "minLength": 1, "maxLength": 128},
            "name": {"type": "string", "minLength": 1, "maxLength": 128},
            "verification": {"type": "object"},
            "payloadSchema": {"type": "object"},
            "allowedMethods": {
                "type": "array",
                "uniqueItems": true,
                "items": {"type": "string", "minLength": 1, "maxLength": 16}
            }
        }), &[]),
        "on-timer" => object_schema(json!({
            "name": {"type": "string", "minLength": 1, "maxLength": 128},
            "scope": {"type": "string", "minLength": 1, "maxLength": 128}
        }), &["name"]),
        "session-event" => object_schema(json!({
            "events": {
                "type": "array",
                "minItems": 1,
                "uniqueItems": true,
                "items": {
                    "type": "string",
                    "enum": ["created", "started", "participant_joined", "participant_left", "ended", "surface_event"]
                }
            },
            "sessionScope": {}
        }), &["events"]),
        "branch" => object_schema(json!({
            "cases": {
                "type": "array",
                "minItems": 1,
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["when", "port"],
                    "properties": {
                        "when": condition_schema(),
                        "port": {"type": "string", "minLength": 1, "maxLength": 64}
                    }
                }
            },
            "elsePort": {"type": "string", "minLength": 1, "maxLength": 64}
        }), &["cases"]),
        "interlock" => object_schema(json!({
            "require": condition_schema()
        }), &["require"]),
        "retry" => object_schema(json!({
            "maxAttempts": int_or_template(1, Some(10)),
            "backoff": {"type": "string", "enum": ["fixed", "exponential"]},
            "baseMs": int_or_template(0, None),
            "maxMs": int_or_template(0, None),
            "retryOn": {
                "oneOf": [
                    {"type": "string", "minLength": 1, "maxLength": 64},
                    {
                        "type": "array",
                        "items": {"type": "string", "minLength": 1, "maxLength": 64}
                    }
                ]
            },
            "idempotentOnly": bool_or_template()
        }), &["maxAttempts"]),
        "try" => object_schema(json!({}), &[]),
        "lock" => object_schema(json!({
            "key": {"type": "string", "minLength": 1, "maxLength": 256},
            "ttlMs": int_or_template(1, None),
            "scope": {"type": "string", "minLength": 1, "maxLength": 128}
        }), &["key"]),
        "transform" => object_schema(json!({
            "op": {
                "type": "string",
                "enum": ["json", "stringify", "get", "pick", "merge", "concat", "slice", "split"]
            },
            "args": {}
        }), &["op"]),
        "sleep" => object_schema(json!({
            "durationMs": int_or_template(0, Some(5000))
        }), &["durationMs"]),
        "random" => object_schema(json!({
            "op": {"type": "string", "enum": ["integer", "float", "boolean", "pick"]},
            "min": number_or_template(),
            "max": number_or_template(),
            "items": {
                "oneOf": [
                    {"type": "array", "minItems": 1},
                    {"type": "string", "minLength": 1, "maxLength": 2048}
                ]
            }
        }), &["op"]),
        "keyed-store" => object_schema(json!({
            "op": {"type": "string", "enum": ["get", "put", "delete", "list", "transaction"]},
            "scope": {"type": "string", "enum": ["bot", "room", "user", "session", "user-room"]},
            "namespace": {"type": "string", "minLength": 1, "maxLength": 128},
            "key": {"type": "string", "minLength": 1, "maxLength": 512},
            "value": {},
            "ifVersion": int_or_template(0, None),
            "if_version": int_or_template(0, None),
            "ttl": int_or_template(1, None),
            "ttlSeconds": int_or_template(1, None),
            "prefix": {"type": "string", "maxLength": 512},
            "limit": int_or_template(1, None),
            "cursor": {"type": "string", "maxLength": 512},
            "ops": array_or_template(),
            "roomId": {"type": "string", "maxLength": 128},
            "userId": {"type": "string", "maxLength": 128},
            "sessionId": {"type": "string", "maxLength": 128}
        }), &["op"]),
        "settings-read" => object_schema(json!({
            "key": {"type": "string", "minLength": 1, "maxLength": 128},
            "scope": {"type": "string", "enum": ["bot", "room", "user"]},
            "scopeKind": {"type": "string", "enum": ["bot", "room", "user"]},
            "scopeId": {"type": "string", "maxLength": 128},
            "scope_id": {"type": "string", "maxLength": 128}
        }), &["key"]),
        "settings-write" => object_schema(json!({
            "key": {"type": "string", "minLength": 1, "maxLength": 128},
            "scope": {"type": "string", "enum": ["bot", "room", "user"]},
            "scopeKind": {"type": "string", "enum": ["bot", "room", "user"]},
            "scopeId": {"type": "string", "maxLength": 128},
            "scope_id": {"type": "string", "maxLength": 128},
            "value": {}
        }), &["key"]),
        "math" => object_schema(json!({
            "op": {
                "type": "string",
                "enum": ["add", "subtract", "multiply", "divide", "compare", "mod", "round"]
            },
            "args": array_or_template(),
            "precision": {"type": "string", "enum": ["float", "decimal", "integer"]},
            "scale": int_or_template(0, Some(12))
        }), &["op"]),
        "dedup" => object_schema(json!({
            "scope": {"type": "string", "enum": ["bot", "room", "user", "session", "user-room"]},
            "namespace": {"type": "string", "minLength": 1, "maxLength": 128},
            "key": {"type": "string", "minLength": 1, "maxLength": 512},
            "ttl": int_or_template(1, None),
            "ttlSeconds": int_or_template(1, None)
        }), &["key"]),
        "history-read" => object_schema(json!({
            "roomId": {"type": "string", "maxLength": 128},
            "room_id": {"type": "string", "maxLength": 128},
            "limit": int_or_template(1, None),
            "before": {},
            "after": {},
            "epoch": {},
            "senderId": {"type": "string", "maxLength": 128},
            "sender_id": {"type": "string", "maxLength": 128},
            "senderType": {"type": "string", "maxLength": 32},
            "sender_type": {"type": "string", "maxLength": 32},
            "contentType": {"type": "string", "maxLength": 128},
            "content_type": {"type": "string", "maxLength": 128}
        }), &[]),
        "format" => object_schema(json!({
            "value": {},
            "asType": {
                "type": "string",
                "enum": ["string", "date", "datetime", "time", "number", "currency", "percent", "list"]
            },
            "locale": {"type": "string", "maxLength": 32},
            "timezone": {"type": "string", "maxLength": 64},
            "options": {"type": "object"},
            "nullText": {"type": "string", "maxLength": 128}
        }), &[]),
        "lookup-user" => object_schema(json!({
            "userId": {"type": "string", "minLength": 1, "maxLength": 128},
            "id": {"type": "string", "minLength": 1, "maxLength": 128}
        }), &[]),
        "check-role" => object_schema(json!({
            "role": {"type": "string", "enum": ["owner", "admin", "member"]},
            "actor": {"type": "string", "maxLength": 128}
        }), &["role"]),
        "ledger-append" => object_schema(json!({
            "streamId": {"type": "string", "minLength": 1, "maxLength": 128},
            "entry": {}
        }), &["streamId", "entry"]),
        "post-response" => object_schema(json!({
            "text": {"type": "string"},
            "contentType": {"type": "string", "enum": ["text", "markdown"]},
            "replyTo": {"type": "string", "maxLength": 128},
            "attachments": {"type": "array"},
            "roomId": {"type": "string", "maxLength": 128}
        }), &["text"]),
        "post-attachment" => object_schema(json!({
            "data": {},
            "filename": {"type": "string", "minLength": 1, "maxLength": 255},
            "mimeType": {"type": "string", "minLength": 1, "maxLength": 128},
            "caption": {"type": "string", "maxLength": 1000},
            "roomId": {"type": "string", "maxLength": 128},
            "room_id": {"type": "string", "maxLength": 128}
        }), &["data", "filename", "mimeType"]),
        "reply-local" => {
            let mut s = object_schema(json!({
                "resultType": {"type": "string", "enum": ["text", "card", "structured", "error"]},
                "body": {"type": "string"},
                "data": object_or_template(),
                "error": {}
            }), &[]);
            s["anyOf"] = json!([
                {"required": ["body"]},
                {"required": ["data"]},
                {"required": ["error"]}
            ]);
            s
        }
        "send-local" => {
            let mut s = object_schema(json!({
                "resultType": {"type": "string", "enum": ["text", "card", "structured", "error"]},
                "body": {"type": "string"},
                "data": object_or_template()
            }), &[]);
            s["anyOf"] = json!([
                {"required": ["body"]},
                {"required": ["data"]}
            ]);
            s
        }
        "send-direct-message" => {
            let mut s = object_schema(json!({
                "userId": {"type": "string", "minLength": 1, "maxLength": 128},
                "resultType": {"type": "string", "enum": ["text", "card", "structured", "error"]},
                "body": {"type": "string"},
                "data": object_or_template()
            }), &["userId"]);
            s["anyOf"] = json!([
                {"required": ["body"]},
                {"required": ["data"]}
            ]);
            s
        }
        "publish-surface" => object_schema(json!({
            "surfaceId": {"type": "string", "minLength": 1, "maxLength": 128},
            "state": {},
            "overlays": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["recipientUserId", "state"],
                    "properties": {
                        "recipientUserId": {"type": "string", "minLength": 1, "maxLength": 128},
                        "state": {}
                    }
                }
            },
            "expiresIn": int_or_template(0, None),
            "ttl": int_or_template(0, None),
            "scopeKind": {"type": "string", "enum": ["room", "session", "user"]},
            "sequence": int_or_template(0, None),
            "roomId": {"type": "string", "maxLength": 128}
        }), &["surfaceId"]),
        "edit-message" => object_schema(json!({
            "messageId": {"type": "string", "minLength": 1, "maxLength": 128},
            "text": {"type": "string"},
            "attachments": {"type": "array"}
        }), &["messageId"]),
        "delete-message" => object_schema(json!({
            "messageId": {"type": "string", "minLength": 1, "maxLength": 128}
        }), &["messageId"]),
        "react" => object_schema(json!({
            "messageId": {"type": "string", "minLength": 1, "maxLength": 128},
            "emoji": {"type": "string", "minLength": 1, "maxLength": 64},
            "op": {"type": "string", "enum": ["add", "remove"]}
        }), &["messageId", "emoji"]),
        "queue-for-operator" => object_schema(json!({
            "payload": {},
            "timeout": {
                "oneOf": [
                    {"type": "integer", "minimum": 1},
                    {"type": "string", "enum": ["never"]}
                ]
            },
            "correlationKey": {"type": "string", "minLength": 1, "maxLength": 256},
            "requestId": {"type": "string", "minLength": 1, "maxLength": 256},
            "payloadSchema": {"type": "object"}
        }), &["payload"]),
        "manage-session" => object_schema(json!({
            "op": {"type": "string", "enum": ["create", "join", "leave", "close"]},
            "sessionId": {"type": "string", "minLength": 1, "maxLength": 128},
            "session_id": {"type": "string", "minLength": 1, "maxLength": 128},
            "sessionType": {"type": "string", "minLength": 1, "maxLength": 128},
            "session_type": {"type": "string", "minLength": 1, "maxLength": 128},
            "extensionId": {"type": "string", "minLength": 1, "maxLength": 128},
            "extension_id": {"type": "string", "minLength": 1, "maxLength": 128},
            "extension": {"type": "string", "minLength": 1, "maxLength": 128},
            "metadata": {},
            "position": {},
            "maxParticipants": int_or_template(1, None),
            "max_participants": int_or_template(1, None),
            "roomId": {"type": "string", "maxLength": 128},
            "room_id": {"type": "string", "maxLength": 128}
        }), &["op"]),
        "http-fetch" => object_schema(json!({
            "url": {"type": "string", "minLength": 1, "maxLength": 2048},
            "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]},
            "headers": {"type": "object"},
            "body": {},
            "timeoutMs": int_or_template(1, None),
            "responseType": {"type": "string", "enum": ["json", "text", "binary"]},
            "maxBytes": int_or_template(1, None)
        }), &["url"]),
        "llm-complete" => {
            let mut s = object_schema(json!({
                "prompt": {"type": "string"},
                "messages": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "required": ["role", "content"],
                        "properties": {
                            "role": {"type": "string", "enum": ["system", "user", "assistant"]},
                            "content": {"type": "string"}
                        }
                    }
                },
                "model": {"type": "string", "maxLength": 128},
                "maxTokens": int_or_template(1, None),
                "temperature": {
                    "oneOf": [
                        {"type": "number", "minimum": 0, "maximum": 2},
                        {"type": "string", "minLength": 1, "maxLength": 64}
                    ]
                },
                "outputSchema": {"type": "object"}
            }), &[]);
            s["anyOf"] = json!([
                {"required": ["prompt"]},
                {"required": ["messages"]}
            ]);
            s
        }
        "await-ack" => object_schema(json!({
            "correlationKey": {"type": "string", "minLength": 1, "maxLength": 256},
            "timeoutMs": int_or_template(1, None)
        }), &["correlationKey"]),
        "threshold" => object_schema(json!({
            "value": number_or_template(),
            "threshold": number_or_template(),
            "hysteresis": number_or_template(),
            "resetBelow": number_or_template(),
            "key": {"type": "string", "minLength": 1, "maxLength": 256},
            "scope": {"type": "string", "enum": ["bot", "room", "user", "session", "user-room"]},
            "namespace": {"type": "string", "minLength": 1, "maxLength": 128}
        }), &["value", "threshold"]),
        "loop" => object_schema(json!({
            "maxIterations": int_or_template(1, Some(100))
        }), &["maxIterations"]),
        "phase" => object_schema(json!({
            "key": {"type": "string", "minLength": 1, "maxLength": 256},
            "scope": {"type": "string", "enum": ["bot", "room", "user", "session", "user-room"]},
            "value": {"type": "string", "minLength": 1, "maxLength": 128},
            "event": {"type": "string", "minLength": 1, "maxLength": 128},
            "initial": {"type": "string", "minLength": 1, "maxLength": 128},
            "transitions": {"type": "object"}
        }), &[]),
        "state-query" => object_schema(json!({
            "scope": {"type": "string", "enum": ["bot", "room", "user", "session", "user-room"]},
            "namespace": {"type": "string", "minLength": 1, "maxLength": 128},
            "prefix": {"type": "string", "maxLength": 512},
            "filter": {"type": "object"},
            "limit": int_or_template(1, None)
        }), &["scope", "namespace"]),
        "generate" => object_schema(json!({
            "op": {"type": "string", "enum": ["integer", "pick"]},
            "seed": {"oneOf": [{"type": "string"}, {"type": "number"}]},
            "min": number_or_template(),
            "max": number_or_template(),
            "items": {
                "oneOf": [
                    {"type": "array", "minItems": 1},
                    {"type": "string", "minLength": 1, "maxLength": 2048}
                ]
            }
        }), &["op", "seed"]),
        "compute" => object_schema(json!({
            "op": {"type": "string", "enum": ["sum", "min", "max", "average"]},
            "args": array_or_template()
        }), &["op", "args"]),
        "oauth-token" => object_schema(json!({
            "provider": {"type": "string", "maxLength": 128},
            "settingKey": {"type": "string", "minLength": 1, "maxLength": 128},
            "scope": {"type": "string", "enum": ["bot", "room", "user"]},
            "scopeId": {"type": "string", "maxLength": 128}
        }), &["settingKey"]),
        "calendar-check" => object_schema(json!({
            "date": {"type": "string", "minLength": 1, "maxLength": 64},
            "timezone": {"type": "string", "maxLength": 64},
            "weekendDays": {"type": "array", "items": {"type": "integer", "minimum": 0, "maximum": 6}},
            "holidays": {"type": "array", "items": {"type": "string", "maxLength": 32}}
        }), &["date"]),
        "multi-source-reconcile" => object_schema(json!({
            "urls": {"type": "array", "minItems": 1, "items": {"type": "string", "minLength": 1, "maxLength": 2048}},
            "method": {"type": "string", "enum": ["GET", "POST"]}
        }), &["urls"]),
        "stream-subscribe" => object_schema(json!({
            "streamId": {"type": "string", "minLength": 1, "maxLength": 128},
            "filter": {"type": "object"}
        }), &["streamId"]),
        "room-event" => object_schema(json!({
            "events": {"type": "array", "items": {"type": "string", "minLength": 1, "maxLength": 64}}
        }), &[]),
        "device-command" | "device-telemetry" => json!({"type": "object"}),
        _ => return None,
    };
    // Webhook handlers must identify their endpoint by hook id or route name.
    if id == "webhook-receive" {
        schema["anyOf"] = json!([
            {"required": ["hookId"]},
            {"required": ["name"]}
        ]);
    }
    if id == "lookup-user" {
        schema["anyOf"] = json!([
            {"required": ["userId"]},
            {"required": ["id"]}
        ]);
    }
    Some(schema)
}

fn compiled_validators() -> &'static HashMap<&'static str, Validator> {
    static VALIDATORS: OnceLock<HashMap<&'static str, Validator>> = OnceLock::new();
    VALIDATORS.get_or_init(|| {
        PRIMITIVES
            .iter()
            .map(|spec| {
                let schema = config_schema_for(spec.id)
                    .expect("registered primitive must have a config schema");
                let validator = jsonschema::options()
                    .build(&schema)
                    .expect("primitive config schema must compile");
                (spec.id, validator)
            })
            .collect()
    })
}

pub fn validate_config(id: &str, config: &Value) -> Result<(), Vec<PrimitiveValidationError>> {
    let Some(validator) = compiled_validators().get(id) else {
        return Err(vec![PrimitiveValidationError {
            code: "unknown_primitive",
            path: String::new(),
            message: format!("primitive {id} is not in the registry"),
        }]);
    };
    let errors: Vec<PrimitiveValidationError> = validator
        .iter_errors(config)
        .map(|error| PrimitiveValidationError {
            code: "config_invalid",
            path: error.instance_path.to_string(),
            message: error.to_string(),
        })
        .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

pub fn validate_children(
    spec: &PrimitiveSpec,
    count: usize,
) -> Result<(), PrimitiveValidationError> {
    let policy = spec.children_policy;
    if !policy.allowed && count > 0 {
        return Err(PrimitiveValidationError {
            code: "children_not_allowed",
            path: String::new(),
            message: format!("primitive {} does not allow children", spec.id),
        });
    }
    if policy.allowed && count < policy.min {
        return Err(PrimitiveValidationError {
            code: "children_too_few",
            path: String::new(),
            message: format!(
                "primitive {} requires at least {} child node(s)",
                spec.id, policy.min
            ),
        });
    }
    if let Some(max) = policy.max {
        if count > max {
            return Err(PrimitiveValidationError {
                code: "children_too_many",
                path: String::new(),
                message: format!(
                    "primitive {} allows at most {} child node(s)",
                    spec.id, max
                ),
            });
        }
    }
    Ok(())
}

pub const PRIMITIVES: &[PrimitiveSpec] = &[
    PrimitiveSpec { id: "expose-command", kind: "trigger", label: "Expose command", description: "Declares a command/action handler.", capabilities: &["read_commands"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: TRIGGER_POLICY },
    PrimitiveSpec { id: "watch-pattern", kind: "trigger", label: "Watch pattern", description: "Runs when a room message matches a pattern.", capabilities: &["read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: TRIGGER_POLICY },
    PrimitiveSpec { id: "schedule-task", kind: "trigger", label: "Schedule task", description: "Declares recurring/one-shot/interval timer.", capabilities: &["manage_schedules"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: TRIGGER_POLICY },
    PrimitiveSpec { id: "webhook-receive", kind: "trigger", label: "Webhook receive", description: "Handles server-hosted webhook events.", capabilities: &["receive_webhooks"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: TRIGGER_POLICY },
    PrimitiveSpec { id: "on-timer", kind: "trigger", label: "On timer", description: "Handles named timer events.", capabilities: &["manage_schedules"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: TRIGGER_POLICY },
    PrimitiveSpec { id: "session-event", kind: "trigger", label: "Session event", description: "Handles session lifecycle events.", capabilities: &["manage_sessions"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: TRIGGER_POLICY },
    PrimitiveSpec { id: "room-event", kind: "trigger", label: "Room event", description: "Handles room lifecycle events.", capabilities: &["read_metadata"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: TRIGGER_POLICY },
    PrimitiveSpec { id: "branch", kind: "control", label: "Branch", description: "Declarative condition branching.", capabilities: &[], status: "normative", rationale: None, allowed_ports: None, children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "interlock", kind: "control", label: "Interlock", description: "Safety gate condition.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["then", "else"]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "retry", kind: "control", label: "Retry", description: "Bounded retry wrapper.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["on_failure"]), children_policy: BODY_POLICY },
    PrimitiveSpec { id: "try", kind: "control", label: "Try", description: "Error port wrapper.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["on_error"]), children_policy: BODY_POLICY },
    PrimitiveSpec { id: "lock", kind: "control", label: "Lock", description: "Server-side lease lock.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&["acquired", "busy"]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "transform", kind: "control", label: "Transform", description: "Pure data reshaping.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "sleep", kind: "control", label: "Sleep", description: "Short suspension up to 5 seconds.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "random", kind: "state", label: "Random", description: "Generates a random integer, float, boolean or selected item.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "keyed-store", kind: "state", label: "Keyed store", description: "Scoped state read/write/delete/list/transaction.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "settings-read", kind: "state", label: "Settings read", description: "Reads a declared setting.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "settings-write", kind: "state", label: "Settings write", description: "Writes a declared setting.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "math", kind: "state", label: "Math", description: "Exact arithmetic operations.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "dedup", kind: "state", label: "Dedup", description: "Atomic seen-before check.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "history-read", kind: "state", label: "History read", description: "Fetches/decrypts room history from grant time.", capabilities: &["read_history"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "format", kind: "state", label: "Format", description: "Locale-aware formatting.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "lookup-user", kind: "state", label: "Lookup user", description: "Resolves user public info.", capabilities: &["read_metadata"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "check-role", kind: "state", label: "Check role", description: "Evaluates signed actor roles.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "ledger-append", kind: "state", label: "Ledger append", description: "Appends hash-chained encrypted ledger entry.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "post-response", kind: "action", label: "Post response", description: "Posts encrypted room message.", capabilities: &["post_message"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "post-attachment", kind: "action", label: "Post attachment", description: "Uploads/posts encrypted attachment.", capabilities: &["post_attachment", "post_message"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "reply-local", kind: "action", label: "Reply local", description: "Produces durable local command result.", capabilities: &["read_commands"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "send-local", kind: "action", label: "Send local", description: "Sends local message to owner inbox.", capabilities: &["send_direct_messages"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "send-direct-message", kind: "action", label: "Send direct message", description: "Sends encrypted DM to user.", capabilities: &["send_direct_messages"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "publish-surface", kind: "action", label: "Publish surface", description: "Publishes encrypted surface snapshot/overlays.", capabilities: &["manage_surfaces"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "edit-message", kind: "action", label: "Edit message", description: "Edits own bot message.", capabilities: &["edit_message", "read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "delete-message", kind: "action", label: "Delete message", description: "Deletes own bot message.", capabilities: &["delete_message", "read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "react", kind: "action", label: "React", description: "Adds/removes a reaction.", capabilities: &["post_reaction", "read_content"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "queue-for-operator", kind: "action", label: "Queue for operator", description: "Encrypts payload to operators and suspends.", capabilities: &["use_operator_queue"], status: "normative", rationale: None, allowed_ports: Some(&["on_response", "on_timeout"]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "manage-session", kind: "action", label: "Manage session", description: "Creates/joins/leaves room sessions.", capabilities: &["manage_sessions"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "http-fetch", kind: "integration", label: "HTTP fetch", description: "Outbound HTTP through server proxy.", capabilities: &["network_http"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "llm-complete", kind: "integration", label: "LLM complete", description: "Calls platform LLM proxy.", capabilities: &["use_llm"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "await-ack", kind: "integration", label: "Await ack", description: "Registers pending ack and suspends.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&["on_timeout", "on_received"]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "threshold", kind: "control", label: "Threshold", description: "Stateful threshold watcher with hysteresis and reset.", capabilities: &["manage_state", "manage_schedules"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "loop", kind: "control", label: "Loop", description: "Bounded iteration over child nodes.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: BODY_POLICY },
    PrimitiveSpec { id: "phase", kind: "control", label: "Phase", description: "Named state machine with transition table.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "state-query", kind: "state", label: "State query", description: "Filtered state query over scoped namespaces.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "generate", kind: "state", label: "Generate", description: "Seeded deterministic value generator.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "compute", kind: "integration", label: "Compute", description: "Deterministic aggregate compute operations.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "oauth-token", kind: "integration", label: "OAuth token", description: "Reads a stored provider token from settings.", capabilities: &["manage_state"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "calendar-check", kind: "state", label: "Calendar check", description: "Checks business days and configured holidays.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "multi-source-reconcile", kind: "integration", label: "Multi-source reconcile", description: "Fetches several HTTP sources and reports agreement.", capabilities: &["network_http"], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "stream-subscribe", kind: "integration", label: "Stream subscribe", description: "Registers a named event stream subscription.", capabilities: &[], status: "normative", rationale: None, allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "device-command", kind: "integration", label: "Device command", description: "Deferred IoT device command primitive.", capabilities: &[], status: "deferred", rationale: Some("Device actor/ownership/scope model is reserved; outside v1 domain."), allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
    PrimitiveSpec { id: "device-telemetry", kind: "integration", label: "Device telemetry", description: "Deferred IoT device telemetry primitive.", capabilities: &[], status: "deferred", rationale: Some("Device actor/ownership/scope model is reserved; outside v1 domain."), allowed_ports: Some(&[]), children_policy: LEAF_POLICY },
];

pub fn spec_for(id: &str) -> Option<&'static PrimitiveSpec> {
    PRIMITIVES.iter().find(|p| p.id == id)
}

pub fn is_reserved(id: &str) -> bool {
    spec_for(id)
        .map(|p| p.status != "normative")
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn registry_ids_are_unique_and_statuses_are_valid() {
        let mut ids = HashSet::new();
        for spec in PRIMITIVES {
            assert!(ids.insert(spec.id), "duplicate primitive {}", spec.id);
            assert!(matches!(spec.status, "normative" | "reserved" | "deferred"));
            if spec.status != "normative" {
                assert!(spec.rationale.is_some(), "{} missing rationale", spec.id);
            }
            if spec.kind == "trigger" {
                assert_eq!(spec.allowed_ports, Some(&[][..]));
            }
        }
        assert_eq!(PRIMITIVES.iter().filter(|p| p.status == "normative").count(), 49);
        assert_eq!(PRIMITIVES.iter().filter(|p| p.status == "reserved").count(), 0);
        assert_eq!(PRIMITIVES.iter().filter(|p| p.status == "deferred").count(), 2);
    }

    #[test]
    fn normative_config_schemas_pass_table_driven_conformance() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../fixtures/primitive-configs.json"
        ))
        .expect("primitive conformance fixture JSON");
        let cases = fixture["cases"].as_array().expect("cases array");
        let fixture_ids: HashSet<&str> = cases
            .iter()
            .map(|case| case["id"].as_str().expect("case id"))
            .collect();
        let normative_ids: HashSet<&str> = PRIMITIVES
            .iter()
            .filter(|p| p.status == "normative")
            .map(|p| p.id)
            .collect();
        assert_eq!(fixture_ids, normative_ids, "fixture must cover all normative primitives");
        assert_eq!(cases.len(), 49);

        for spec in PRIMITIVES {
            let schema = config_schema_for(spec.id)
                .unwrap_or_else(|| panic!("{} has no config schema", spec.id));
            assert!(schema.is_object(), "{} schema must be an object", spec.id);
            assert!(compiled_validators().contains_key(spec.id));
            assert_eq!(
                spec.config_schema(),
                schema,
                "{} config schema accessor mismatch",
                spec.id
            );
        }

        for case in cases {
            let id = case["id"].as_str().unwrap();
            let spec = spec_for(id).unwrap_or_else(|| panic!("unknown fixture primitive {id}"));
            assert_eq!(spec.status, "normative");
            let config = &case["config"];
            validate_config(id, config)
                .unwrap_or_else(|issues| panic!("{id} rejected valid config: {issues:?}"));
            let min_children = if spec.children_policy.allowed {
                spec.children_policy.min
            } else {
                0
            };
            validate_children(spec, min_children)
                .unwrap_or_else(|issue| panic!("{id} rejected valid children: {issue:?}"));
        }
    }

    #[test]
    fn config_and_children_policy_errors_are_stable() {
        let unknown = validate_config("expose-command", &json!({"name": "run", "bogus": true}))
            .expect_err("unknown config field must be rejected");
        assert!(unknown.iter().any(|e| e.code == "config_invalid"));
        assert!(validate_config("math", &json!({"op": "root"})).is_err());
        assert!(validate_config("manage-session", &json!({"op": "invite"})).is_err());
        assert!(validate_config("reply-local", &json!({})).is_err());

        let sleep = spec_for("sleep").unwrap();
        let issue = validate_children(sleep, 1).unwrap_err();
        assert_eq!(issue.code, "children_not_allowed");

        let retry = spec_for("retry").unwrap();
        let issue = validate_children(retry, 0).unwrap_err();
        assert_eq!(issue.code, "children_too_few");

        let trigger = spec_for("expose-command").unwrap();
        let issue = validate_children(trigger, 65).unwrap_err();
        assert_eq!(issue.code, "children_too_many");
    }
}
