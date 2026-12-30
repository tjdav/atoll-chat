use crate::ast::{parse_ast, BotAst};
use crate::keys::BotKeys;
use bot_proto::crypto::{open_with_secret, SealedEnvelope, CASCULE_CONFIG_INFO};
use bot_proto::schema::SchemaKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapsuleBundle {
    pub ast: Value,
    #[serde(default)]
    pub config: Value,
    #[serde(default)]
    pub initial_state: Value,
    #[serde(default)]
    pub migrations: Vec<Value>,
}

#[derive(Debug, Clone)]
pub struct LoadedCapsule {
    pub ast: BotAst,
    pub bundle: CapsuleBundle,
    pub version_id: String,
    pub version: String,
}

#[derive(Debug, thiserror::Error)]
pub enum CapsuleError {
    #[error("bundle decryption failed: {0}")]
    Decrypt(String),
    #[error("bundle JSON invalid: {0}")]
    Json(String),
    #[error("unsupported min version: {0}")]
    Version(String),
    #[error("AST validation failed: {0}")]
    Ast(String),
    #[error("catalog version {required} exceeds runtime catalog {supported}")]
    CatalogVersion { required: String, supported: String },
}

pub fn version_gte(actual: &str, minimum: &str) -> bool {
    let parse = |v: &str| -> Vec<u32> {
        v.split('.').map(|p| p.parse::<u32>().unwrap_or(0)).collect()
    };
    let a = parse(actual);
    let m = parse(minimum);
    for i in 0..a.len().max(m.len()) {
        let av = *a.get(i).unwrap_or(&0);
        let mv = *m.get(i).unwrap_or(&0);
        if av > mv {
            return true;
        }
        if av < mv {
            return false;
        }
    }
    true
}

pub fn load_capsule(
    encrypted_bundle: &Value,
    keys: &BotKeys,
    min_runtime_version: &str,
    min_catalog_version: &str,
    runtime_version: &str,
    supported_catalog: &str,
    max_nodes: usize,
    max_depth: usize,
) -> Result<(CapsuleBundle, BotAst), CapsuleError> {
    if !version_gte(runtime_version, min_runtime_version) {
        return Err(CapsuleError::Version(format!(
            "runtime {runtime_version} < required {min_runtime_version}"
        )));
    }
    if !version_gte(supported_catalog, min_catalog_version) {
        return Err(CapsuleError::Version(format!(
            "catalog {supported_catalog} < required {min_catalog_version}"
        )));
    }
    let envelope: SealedEnvelope = serde_json::from_value(encrypted_bundle.clone())
        .map_err(|e| CapsuleError::Json(format!("invalid encrypted envelope: {e}")))?;
    let secret = keys.command_secret();
    let plaintext = open_with_secret(&secret, CASCULE_CONFIG_INFO, &envelope)
        .map_err(|e| CapsuleError::Decrypt(e.to_string()))?;
    let bundle: CapsuleBundle =
        serde_json::from_slice(&plaintext).map_err(|e| CapsuleError::Json(e.to_string()))?;
    bot_proto::schema::validate(SchemaKind::BotAst, &bundle.ast)
        .map_err(|e| CapsuleError::Ast(e.to_string()))?;
    if let Some(ast_catalog) = bundle.ast.get("catalogVersion").and_then(Value::as_str) {
        if !version_gte(supported_catalog, ast_catalog) {
            return Err(CapsuleError::CatalogVersion {
                required: ast_catalog.to_string(),
                supported: supported_catalog.to_string(),
            });
        }
    }
    let ast = parse_ast(&bundle.ast, max_nodes, max_depth)
        .map_err(|e| CapsuleError::Ast(e.to_string()))?;
    validate_state_schemas(&bundle)?;
    Ok((bundle, ast))
}

fn validate_state_schemas(bundle: &CapsuleBundle) -> Result<(), CapsuleError> {
    let mut declared = std::collections::HashMap::new();
    if let Some(schemas) = bundle.ast.get("stateSchemas").and_then(Value::as_array) {
        for schema in schemas {
            let namespace = schema
                .get("namespace")
                .and_then(Value::as_str)
                .ok_or_else(|| CapsuleError::Ast("state schema missing namespace".into()))?;
            if namespace.is_empty()
                || !namespace
                    .chars()
                    .next()
                    .map(|c| c.is_ascii_lowercase())
                    .unwrap_or(false)
                || !namespace
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.' || c == '-')
            {
                return Err(CapsuleError::Ast(format!(
                    "invalid state namespace {namespace}"
                )));
            }
            let version = schema
                .get("version")
                .and_then(Value::as_i64)
                .filter(|v| *v >= 1)
                .ok_or_else(|| CapsuleError::Ast(format!("invalid version for state namespace {namespace}")))?;
            if declared.insert(namespace.to_string(), version).is_some() {
                return Err(CapsuleError::Ast(format!(
                    "duplicate state namespace {namespace}"
                )));
            }
            if let Some(scopes) = schema.get("scopeKinds").and_then(Value::as_array) {
                for scope in scopes {
                    let kind = scope.as_str().unwrap_or("");
                    if !matches!(kind, "bot" | "room" | "user" | "session" | "user-room") {
                        return Err(CapsuleError::Ast(format!(
                            "invalid scope kind {kind} in state namespace {namespace}"
                        )));
                    }
                }
            }
        }
    }
    for migration in &bundle.migrations {
        let namespace = migration
            .get("namespace")
            .and_then(Value::as_str)
            .ok_or_else(|| CapsuleError::Ast("migration missing namespace".into()))?;
        let declared_version = declared.get(namespace).copied().ok_or_else(|| {
            CapsuleError::Ast(format!(
                "migration references undeclared state namespace {namespace}"
            ))
        })?;
        let from = migration
            .get("fromVersion")
            .and_then(Value::as_i64)
            .ok_or_else(|| CapsuleError::Ast("migration missing fromVersion".into()))?;
        let to = migration
            .get("toVersion")
            .and_then(Value::as_i64)
            .ok_or_else(|| CapsuleError::Ast("migration missing toVersion".into()))?;
        if from < 1 || to < 2 || to <= from || to > declared_version {
            return Err(CapsuleError::Ast(format!(
                "invalid migration version range {from}->{to} for {namespace}"
            )));
        }
        validate_migration(migration)?;
    }
    Ok(())
}

fn validate_migration(migration: &Value) -> Result<(), CapsuleError> {
    let allowed = [
        "keyed-store",
        "transform",
        "math",
        "branch",
        "format",
        "assign",
        "error",
        "errors",
    ];
    let steps = migration
        .get("steps")
        .and_then(Value::as_array)
        .ok_or_else(|| CapsuleError::Ast("migration missing steps".into()))?;
    let mut stack: Vec<&Value> = steps.iter().collect();
    while let Some(node) = stack.pop() {
        let ty = node.get("type").and_then(Value::as_str).unwrap_or("");
        if !allowed.contains(&ty) {
            return Err(CapsuleError::Ast(format!(
                "migration step primitive not allowed: {ty}"
            )));
        }
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            stack.extend(children.iter());
        }
        if let Some(ports) = node.get("ports").and_then(Value::as_object) {
            for arr in ports.values().filter_map(Value::as_array) {
                stack.extend(arr.iter());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bot_proto::crypto::seal_json;
    use serde_json::json;

    fn encrypt_bundle(keys: &BotKeys, bundle: &CapsuleBundle) -> Value {
        let pubkey = keys.public_keys().command_pubkey;
        serde_json::to_value(
            seal_json(&pubkey, CASCULE_CONFIG_INFO, bundle).unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn decrypts_valid_bundle_and_rejects_wrong_key_or_bad_migration() {
        let keys = crate::keys::BotKeys::generate();
        let bundle = CapsuleBundle {
            ast: json!({
                "schemaVersion": "1.0",
                "catalogVersion": "1.0",
                "nodes": [{ "id": "cmd", "type": "expose-command", "config": {"name":"shake"} }]
            }),
            config: json!({}),
            initial_state: json!({}),
            migrations: vec![],
        };
        let encrypted = encrypt_bundle(&keys, &bundle);
        let (_, ast) = load_capsule(&encrypted, &keys, "0.1.0", "1.0", "0.1.0", "1.0", 100, 10).unwrap();
        assert_eq!(ast.nodes[0].id, "cmd");

        let other = crate::keys::BotKeys::generate();
        assert!(matches!(
            load_capsule(&encrypted, &other, "0.1.0", "1.0", "0.1.0", "1.0", 100, 10),
            Err(CapsuleError::Decrypt(_))
        ));
        assert!(matches!(
            load_capsule(&encrypted, &keys, "9.0.0", "1.0", "0.1.0", "1.0", 100, 10),
            Err(CapsuleError::Version(_))
        ));

        let bad = CapsuleBundle {
            ast: bundle.ast.clone(),
            config: json!({}),
            initial_state: json!({}),
            migrations: vec![json!({
                "namespace": "n", "fromVersion": 1, "toVersion": 2,
                "steps": [{ "id": "x", "type": "llm-complete" }]
            })],
        };
        let encrypted_bad = encrypt_bundle(&keys, &bad);
        assert!(matches!(
            load_capsule(&encrypted_bad, &keys, "0.1.0", "1.0", "0.1.0", "1.0", 100, 10),
            Err(CapsuleError::Ast(_))
        ));
    }
}
