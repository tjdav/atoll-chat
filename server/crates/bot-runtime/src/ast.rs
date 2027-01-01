pub use bot_proto::primitives::{spec_for, PrimitiveSpec, PRIMITIVES};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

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
    let spec = spec_for(&kind).ok_or_else(|| AstError::UnsupportedPrimitive(kind.clone()))?;
    if spec.status != "normative" {
        return Err(AstError::ReservedPrimitive(kind));
    }
    let config = obj.get("config").cloned().unwrap_or(Value::Object(Default::default()));
    if let Err(issues) = bot_proto::primitives::validate_config(&kind, &config) {
        let detail = issues
            .into_iter()
            .map(|issue| {
                if issue.path.is_empty() {
                    issue.message
                } else {
                    format!("{}: {}", issue.path, issue.message)
                }
            })
            .collect::<Vec<_>>()
            .join("; ");
        return Err(AstError::Node(id, format!("config invalid: {detail}")));
    }
    validate_templates(&config)?;
    let child_count = obj
        .get("children")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    if let Err(issue) = bot_proto::primitives::validate_children(spec, child_count) {
        return Err(AstError::Node(
            id,
            format!("{}: {}", issue.code, issue.message),
        ));
    }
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
        if let Some(allowed) = spec.allowed_ports {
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
            if spec.kind != "trigger" {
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
            "nodes": [{ "id": "device", "type": "device-command" }]
        });
        assert!(matches!(parse_ast(&reserved, 100, 10), Err(AstError::ReservedPrimitive(_))));

        let bad_root = json!({
            "schemaVersion": "1.0",
            "nodes": [{ "id": "reply", "type": "reply-local" }]
        });
        assert!(parse_ast(&bad_root, 100, 10).is_err());

        let bad_port = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "config": { "name": "run" },
                "children": [{
                    "id": "bad", "type": "interlock",
                    "config": { "require": { "op": "exists", "path": "ctx.event" } },
                    "ports": { "bogus": [{ "id": "r", "type": "reply-local", "config": { "body": "x" } }] }
                }]
            }]
        });
        assert!(matches!(parse_ast(&bad_port, 100, 10), Err(AstError::Node(_, _))));

        let bad_template = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "config": { "name": "run" },
                "children": [{ "id": "r", "type": "reply-local", "config": { "body": "{{1+2}}" } }]
            }]
        });
        assert!(matches!(parse_ast(&bad_template, 100, 10), Err(AstError::Template(_))));
    }

    #[test]
    fn rejects_invalid_config_and_child_policy_violations() {
        let bad_config = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "config": { "name": "run", "bogus": true }
            }]
        });
        let error = parse_ast(&bad_config, 100, 10).unwrap_err().to_string();
        assert!(error.contains("config invalid"), "{error}");

        let reserved_session_invite = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "config": { "name": "run" },
                "children": [{
                    "id": "invite", "type": "manage-session",
                    "config": { "op": "invite" }
                }]
            }]
        });
        let error = parse_ast(&reserved_session_invite, 100, 10).unwrap_err().to_string();
        assert!(error.contains("config invalid"), "{error}");

        let bad_child = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "config": { "name": "run" },
                "children": [{
                    "id": "sleep", "type": "sleep",
                    "config": { "durationMs": 1 },
                    "children": [{ "id": "r", "type": "reply-local", "config": { "body": "x" } }]
                }]
            }]
        });
        let error = parse_ast(&bad_child, 100, 10).unwrap_err().to_string();
        assert!(error.contains("children_not_allowed"), "{error}");

        let missing_body = json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "cmd", "type": "expose-command",
                "config": { "name": "run" },
                "children": [{
                    "id": "retry", "type": "retry",
                    "config": { "maxAttempts": 1 }
                }]
            }]
        });
        let error = parse_ast(&missing_body, 100, 10).unwrap_err().to_string();
        assert!(error.contains("children_too_few"), "{error}");
    }

    #[test]
    fn runtime_ast_conforms_to_all_normative_primitive_configs() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../bot-proto/fixtures/primitive-configs.json"
        ))
        .expect("primitive conformance fixture JSON");
        let cases = fixture["cases"].as_array().expect("cases array");
        assert_eq!(cases.len(), 49);
        for case in cases {
            let id = case["id"].as_str().expect("case id");
            let spec = spec_for(id).unwrap();
            let mut node = json!({
                "id": format!("node-{id}"),
                "type": id,
                "config": case["config"]
            });
            if case.get("body").and_then(Value::as_bool).unwrap_or(false) {
                node["children"] = json!([
                    { "id": format!("body-{id}"), "type": "reply-local", "config": { "body": "x" } }
                ]);
            }
            let ast = if spec.kind == "trigger" {
                json!({
                    "schemaVersion": "1.0",
                    "nodes": [node]
                })
            } else {
                json!({
                    "schemaVersion": "1.0",
                    "nodes": [{
                        "id": "root",
                        "type": "expose-command",
                        "config": { "name": "run" },
                        "children": [node]
                    }]
                })
            };
            parse_ast(&ast, 1000, 20)
                .unwrap_or_else(|error| panic!("{id} failed AST validation: {error}"));
        }
    }
}
