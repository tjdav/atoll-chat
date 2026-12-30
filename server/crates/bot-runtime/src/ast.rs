use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy)]
pub struct PrimitiveSpec {
    pub id: &'static str,
    pub kind: &'static str,
    pub capabilities: &'static [&'static str],
    pub trigger: bool,
}

pub const PRIMITIVES: &[PrimitiveSpec] = &[
    PrimitiveSpec { id: "expose-command", kind: "trigger", capabilities: &["read_commands"], trigger: true },
    PrimitiveSpec { id: "watch-pattern", kind: "trigger", capabilities: &["read_content"], trigger: true },
    PrimitiveSpec { id: "schedule-task", kind: "trigger", capabilities: &["manage_schedules"], trigger: true },
    PrimitiveSpec { id: "webhook-receive", kind: "trigger", capabilities: &["receive_webhooks"], trigger: true },
    PrimitiveSpec { id: "on-timer", kind: "trigger", capabilities: &["manage_schedules"], trigger: true },
    PrimitiveSpec { id: "session-event", kind: "trigger", capabilities: &["manage_sessions"], trigger: true },
    PrimitiveSpec { id: "branch", kind: "control", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "interlock", kind: "control", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "retry", kind: "control", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "try", kind: "control", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "lock", kind: "control", capabilities: &["manage_state"], trigger: false },
    PrimitiveSpec { id: "transform", kind: "control", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "sleep", kind: "control", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "keyed-store", kind: "state", capabilities: &["manage_state"], trigger: false },
    PrimitiveSpec { id: "settings-read", kind: "state", capabilities: &["manage_state"], trigger: false },
    PrimitiveSpec { id: "settings-write", kind: "state", capabilities: &["manage_state"], trigger: false },
    PrimitiveSpec { id: "math", kind: "state", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "dedup", kind: "state", capabilities: &["manage_state"], trigger: false },
    PrimitiveSpec { id: "history-read", kind: "state", capabilities: &["read_history"], trigger: false },
    PrimitiveSpec { id: "format", kind: "state", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "lookup-user", kind: "state", capabilities: &["read_metadata"], trigger: false },
    PrimitiveSpec { id: "check-role", kind: "state", capabilities: &[], trigger: false },
    PrimitiveSpec { id: "ledger-append", kind: "state", capabilities: &["manage_state"], trigger: false },
    PrimitiveSpec { id: "post-response", kind: "action", capabilities: &["post_message"], trigger: false },
    PrimitiveSpec { id: "post-attachment", kind: "action", capabilities: &["post_attachment", "post_message"], trigger: false },
    PrimitiveSpec { id: "reply-local", kind: "action", capabilities: &["read_commands"], trigger: false },
    PrimitiveSpec { id: "send-local", kind: "action", capabilities: &["send_direct_messages"], trigger: false },
    PrimitiveSpec { id: "send-direct-message", kind: "action", capabilities: &["send_direct_messages"], trigger: false },
    PrimitiveSpec { id: "publish-surface", kind: "action", capabilities: &["manage_surfaces"], trigger: false },
    PrimitiveSpec { id: "edit-message", kind: "action", capabilities: &["edit_message", "read_content"], trigger: false },
    PrimitiveSpec { id: "delete-message", kind: "action", capabilities: &["delete_message", "read_content"], trigger: false },
    PrimitiveSpec { id: "react", kind: "action", capabilities: &["post_reaction", "read_content"], trigger: false },
    PrimitiveSpec { id: "queue-for-operator", kind: "action", capabilities: &["use_operator_queue"], trigger: false },
    PrimitiveSpec { id: "manage-session", kind: "action", capabilities: &["manage_sessions"], trigger: false },
    PrimitiveSpec { id: "http-fetch", kind: "integration", capabilities: &["network_http"], trigger: false },
    PrimitiveSpec { id: "llm-complete", kind: "integration", capabilities: &["use_llm"], trigger: false },
    PrimitiveSpec { id: "await-ack", kind: "integration", capabilities: &[], trigger: false },
];

pub const RESERVED_PRIMITIVES: &[&str] = &[
    "threshold", "loop", "phase", "state-query", "generate", "oauth-token",
    "calendar-check", "multi-source-reconcile", "stream-subscribe", "compute",
    "device-command", "device-telemetry",
];

pub fn spec_for(id: &str) -> Option<&'static PrimitiveSpec> {
    PRIMITIVES.iter().find(|p| p.id == id)
}

#[derive(Debug, Clone)]
pub struct AstNode {
    pub id: String,
    pub kind: String,
    pub config: Value,
    pub children: Vec<AstNode>,
    pub ports: HashMap<String, Vec<AstNode>>,
    pub disabled: bool,
}

#[derive(Debug, Clone)]
pub struct BotAst {
    pub schema_version: String,
    pub catalog_version: Option<String>,
    pub nodes: Vec<AstNode>,
    pub state_schemas: Vec<Value>,
    pub migrations: Vec<Value>,
}

#[derive(Debug, thiserror::Error)]
pub enum AstError {
    #[error("invalid AST schema: {0}")]
    Schema(String),
    #[error("unsupported primitive: {0}")]
    UnsupportedPrimitive(String),
    #[error("reserved primitive not allowed in deployable AST: {0}")]
    ReservedPrimitive(String),
    #[error("invalid node {0}: {1}")]
    Node(String, String),
    #[error("AST limit exceeded: {0}")]
    Limit(String),
    #[error("invalid template string: {0}")]
    Template(String),
}

fn parse_node(
    value: &Value,
    depth: usize,
    max_depth: usize,
    count: &mut usize,
    max_nodes: usize,
    ids: &mut HashSet<String>,
) -> Result<AstNode, AstError> {
    *count += 1;
    if *count > max_nodes {
        return Err(AstError::Limit(format!("max nodes {max_nodes} exceeded")));
    }
    if depth > max_depth {
        return Err(AstError::Limit(format!("max depth {max_depth} exceeded")));
    }
    let obj = value
        .as_object()
        .ok_or_else(|| AstError::Node("?".into(), "node must be object".into()))?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AstError::Node("?".into(), "missing id".into()))?
        .to_string();
    if !ids.insert(id.clone()) {
        return Err(AstError::Node(id, "duplicate node id".into()));
    }
    let kind = obj
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| AstError::Node(id.clone(), "missing type".into()))?
        .to_string();
    if RESERVED_PRIMITIVES.contains(&kind.as_str()) {
        return Err(AstError::ReservedPrimitive(kind));
    }
    if spec_for(&kind).is_none() {
        return Err(AstError::UnsupportedPrimitive(kind));
    }
    let config = obj.get("config").cloned().unwrap_or(Value::Object(Default::default()));
    validate_templates(&config)?;
    let mut children = Vec::new();
    if let Some(arr) = obj.get("children").and_then(Value::as_array) {
        for child in arr {
            children.push(parse_node(child, depth + 1, max_depth, count, max_nodes, ids)?);
        }
    }
    let mut ports = HashMap::new();
    if let Some(port_obj) = obj.get("ports").and_then(Value::as_object) {
        for (name, arr) in port_obj {
            let nodes = arr
                .as_array()
                .ok_or_else(|| AstError::Node(id.clone(), format!("port {name} must be array")))?;
            let mut parsed = Vec::new();
            for child in nodes {
                parsed.push(parse_node(child, depth + 1, max_depth, count, max_nodes, ids)?);
            }
            ports.insert(name.clone(), parsed);
        }
        let allowed: &[&str] = match kind.as_str() {
            "branch" => &[],
            "interlock" => &["then", "else"],
            "retry" => &["on_failure"],
            "try" => &["on_error"],
            "lock" => &["acquired", "busy"],
            "queue-for-operator" => &["on_response", "on_timeout"],
            "await-ack" => &["on_timeout", "on_received"],
            _ => &[],
        };
        if kind != "branch" {
            for name in ports.keys() {
                if !allowed.contains(&name.as_str()) {
                    return Err(AstError::Node(id.clone(), format!("port not allowed: {name}")));
                }
            }
        }
    }
    Ok(AstNode {
        id,
        kind,
        config,
        children,
        ports,
        disabled: obj.get("disabled").and_then(Value::as_bool).unwrap_or(false),
    })
}

pub fn validate_templates(value: &Value) -> Result<(), AstError> {
    match value {
        Value::String(s) => {
            if let Some(start) = s.find("{{") {
                let rest = &s[start + 2..];
                let end = rest
                    .find("}}")
                    .ok_or_else(|| AstError::Template("unclosed template".into()))?;
                let inner = rest[..end].trim();
                if inner.is_empty()
                    || inner.contains('(')
                    || inner.contains(')')
                    || inner.contains('+')
                    || inner.contains('-')
                    || inner.contains('*')
                    || inner.contains('/')
                    || inner.contains('[')
                    || inner.contains(']')
                    || inner.contains(' ')
                {
                    return Err(AstError::Template(format!("invalid template path: {{ {inner} }}")));
                }
                let remainder = &rest[end + 2..];
                validate_templates(&Value::String(remainder.to_string()))?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                validate_templates(item)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            for (_, v) in map {
                validate_templates(v)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

pub fn parse_ast(
    value: &Value,
    max_nodes: usize,
    max_depth: usize,
) -> Result<BotAst, AstError> {
    bot_proto::schema::validate(bot_proto::schema::SchemaKind::BotAst, value)
        .map_err(|e| AstError::Schema(e.to_string()))?;
    let schema_version = value
        .get("schemaVersion")
        .and_then(Value::as_str)
        .unwrap_or("1.0")
        .to_string();
    let catalog_version = value
        .get("catalogVersion")
        .and_then(Value::as_str)
        .map(str::to_string);
    let mut count = 0;
    let mut ids = HashSet::new();
    let mut nodes = Vec::new();
    if let Some(root_nodes) = value.get("nodes").and_then(Value::as_array) {
        for n in root_nodes {
            let parsed = parse_node(n, 0, max_depth, &mut count, max_nodes, &mut ids)?;
            let spec = spec_for(&parsed.kind).unwrap();
            if !spec.trigger {
                return Err(AstError::Node(parsed.id.clone(), "root node must be a trigger".into()));
            }
            nodes.push(parsed);
        }
    }
    let state_schemas = value
        .get("stateSchemas")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let migrations = value
        .get("migrations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(BotAst {
        schema_version,
        catalog_version,
        nodes,
        state_schemas,
        migrations,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_normative_ast_and_rejects_reserved_or_root_control() {
        let valid = json!({
            "schemaVersion": "1.0",
            "catalogVersion": "1.0",
            "nodes": [{
                "id": "cmd",
                "type": "expose-command",
                "config": { "name": "shake" },
                "children": [{
                    "id": "reply",
                    "type": "reply-local",
                    "config": { "body": "{{ctx.event.data.text}}" }
                }]
            }]
        });
        let ast = parse_ast(&valid, 100, 10).unwrap();
        assert_eq!(ast.nodes.len(), 1);

        let reserved = json!({
            "schemaVersion": "1.0",
            "nodes": [{ "id": "loop", "type": "loop" }]
        });
        assert!(matches!(parse_ast(&reserved, 100, 10), Err(AstError::ReservedPrimitive(_))));

        let bad_root = json!({
            "schemaVersion": "1.0",
            "nodes": [{ "id": "reply", "type": "reply-local" }]
        });
        assert!(parse_ast(&bad_root, 100, 10).is_err());

        let bad_template = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "children": [{ "id": "r", "type": "reply-local", "config": { "body": "{{1+2}}" } }]
            }]
        });
        assert!(matches!(parse_ast(&bad_template, 100, 10), Err(AstError::Template(_))));
    }
}
