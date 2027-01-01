use crate::composer::compose;
use crate::config::EngineConfig;
use crate::error::EngineError;
use crate::ui::{validate_and_review_ui, UiReviewer};
use crate::validator::{closure, validate_ast, validate_manifest, validate_recipe};
use bot_proto::crypto::{seal_json, CASCULE_CONFIG_INFO};
use bot_proto::schema::SchemaKind;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

fn collect_network_allowlist(nodes: &[Value], hosts: &mut BTreeSet<String>) {
    for node in nodes {
        if let Some(node_type) = node.get("type").and_then(Value::as_str) {
            let mut urls: Vec<&str> = Vec::new();
            if node_type == "http-fetch" {
                if let Some(url) = node.get("config").and_then(|c| c.get("url")).and_then(Value::as_str) {
                    urls.push(url);
                }
            } else if node_type == "multi-source-reconcile" {
                if let Some(list) = node.get("config").and_then(|c| c.get("urls")).and_then(Value::as_array) {
                    urls.extend(list.iter().filter_map(Value::as_str));
                }
            }
            for url in urls {
                if let Ok(parsed) = reqwest::Url::parse(url) {
                    if matches!(parsed.scheme(), "http" | "https") {
                        if let Some(host) = parsed.host_str() {
                            hosts.insert(host.to_string());
                        }
                    }
                }
            }
        }
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            collect_network_allowlist(children, hosts);
        }
        if let Some(ports) = node.get("ports").and_then(Value::as_object) {
            for port_nodes in ports.values().filter_map(Value::as_array) {
                collect_network_allowlist(port_nodes, hosts);
            }
        }
    }
}

fn network_allowlist(ast: &Value) -> Vec<String> {
    let mut hosts = BTreeSet::new();
    if let Some(nodes) = ast.get("nodes").and_then(Value::as_array) {
        collect_network_allowlist(nodes, &mut hosts);
    }
    hosts.into_iter().collect()
}

fn primitive_instance_to_ast(instance: &Value, path: &str, counter: &mut usize) -> Result<Value, EngineError> {
    let obj = instance
        .as_object()
        .ok_or_else(|| EngineError::Validation(format!("{path}: primitive instance must be object")))?;
    let ty = obj
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| EngineError::Validation(format!("{path}: missing type")))?;
    *counter += 1;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format!("n{counter}"));
    let mut node = Map::new();
    node.insert("id".into(), json!(id));
    node.insert("type".into(), json!(ty));
    if let Some(config) = obj.get("config") {
        node.insert("config".into(), config.clone());
    }
    if let Some(label) = obj.get("label") {
        node.insert("label".into(), label.clone());
    }
    if let Some(children) = obj.get("children").and_then(Value::as_array) {
        let mut out = Vec::new();
        for (i, child) in children.iter().enumerate() {
            out.push(primitive_instance_to_ast(child, &format!("{path}.children[{i}]"), counter)?);
        }
        node.insert("children".into(), Value::Array(out));
    }
    if let Some(ports) = obj.get("ports").and_then(Value::as_object) {
        let mut out = Map::new();
        for (port, list) in ports {
            if let Some(arr) = list.as_array() {
                let mut parsed = Vec::new();
                for (i, child) in arr.iter().enumerate() {
                    parsed.push(primitive_instance_to_ast(child, &format!("{path}.ports.{port}[{i}]"), counter)?);
                }
                out.insert(port.clone(), Value::Array(parsed));
            }
        }
        node.insert("ports".into(), Value::Object(out));
    }
    if let Some(disabled) = obj.get("disabled") {
        node.insert("disabled".into(), disabled.clone());
    }
    Ok(Value::Object(node))
}

fn is_trigger_root(kind: &str) -> bool {
    matches!(
        kind,
        "expose-command"
            | "watch-pattern"
            | "schedule-task"
            | "webhook-receive"
            | "on-timer"
            | "session-event"
            | "room-event"
    )
}

pub fn build_ast(recipe: &Value) -> Result<Value, EngineError> {
    let mut nodes = Vec::new();
    let mut counter = 0usize;
    match recipe.get("handlers") {
        Some(Value::Object(map)) => {
            for (name, handler) in map {
                let node = primitive_instance_to_ast(handler, name, &mut counter)?;
                let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
                if !is_trigger_root(kind) {
                    return Err(EngineError::Validation(format!(
                        "handler {name} must compile to a trigger root, got {kind}"
                    )));
                }
                nodes.push(node);
            }
        }
        _ => return Err(EngineError::Validation("recipe missing handlers".into())),
    }
    if let Some(commands) = recipe.get("commands").and_then(Value::as_object) {
        for (name, command) in commands {
            let node = primitive_instance_to_ast(command, &format!("commands.{name}"), &mut counter)?;
            let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
            if kind != "expose-command" {
                return Err(EngineError::Validation(format!(
                    "command {name} must compile to expose-command, got {kind}"
                )));
            }
            nodes.push(node);
        }
    }
    if let Some(triggers) = recipe.get("triggers").and_then(Value::as_array) {
        for (index, trigger) in triggers.iter().enumerate() {
            let node = primitive_instance_to_ast(
                trigger,
                &format!("triggers[{index}]"),
                &mut counter,
            )?;
            let kind = node.get("type").and_then(Value::as_str).unwrap_or("");
            if !is_trigger_root(kind) {
                return Err(EngineError::Validation(format!(
                    "trigger {index} must compile to a trigger root, got {kind}"
                )));
            }
            nodes.push(node);
        }
    }
    let ast = json!({
        "schemaVersion": "1.0",
        "catalogVersion": "1.0",
        "stateSchemas": [],
        "nodes": nodes
    });
    let validation = validate_ast(&ast, 500, 32);
    if !validation.valid {
        return Err(EngineError::Validation(format!("compiled AST invalid: {:?}", validation.errors)));
    }
    bot_proto::schema::validate(SchemaKind::BotAst, &ast)
        .map_err(|e| EngineError::Validation(e.to_string()))?;
    Ok(ast)
}

fn derive_commands(ast: &Value) -> Vec<Value> {
    let mut commands = Vec::new();
    if let Some(nodes) = ast.get("nodes").and_then(Value::as_array) {
        for node in nodes {
            if node.get("type").and_then(Value::as_str) == Some("expose-command") {
                let config = node.get("config").cloned().unwrap_or_else(|| json!({}));
                let name = config.get("name").and_then(Value::as_str).unwrap_or("command");
                let mut cmd = json!({
                    "name": name,
                    "description": config.get("description").and_then(Value::as_str).unwrap_or("Command"),
                    "argsSchema": config.get("argsSchema").cloned().unwrap_or_else(|| json!({}))
                });
                if let Some(role) = config.get("requiredRole") {
                    cmd["requiredRole"] = role.clone();
                }
                if let Some(inv) = config.get("invocableBy") {
                    cmd["invocableBy"] = inv.clone();
                }
                commands.push(cmd);
            }
        }
    }
    commands
}

pub async fn compile(
    request: &Value,
    config: &EngineConfig,
    reviewer: &dyn UiReviewer,
) -> Result<Value, EngineError> {
    let composition = if let Some(existing) = request.get("composition") {
        if existing.is_object() {
            existing.clone()
        } else {
            return Err(EngineError::Validation("composition must be object".into()));
        }
    } else {
        let composed = compose(
            request.get("intent").and_then(Value::as_str),
            request.get("recipeId").and_then(Value::as_str),
            request.get("slots"),
            request.get("locale").and_then(Value::as_str),
        )?;
        if composed.get("kind").and_then(Value::as_str) != Some("composition") {
            return Ok(composed);
        }
        composed
    };
    let recipe = composition
        .get("recipe")
        .cloned()
        .ok_or_else(|| EngineError::Validation("composition missing recipe".into()))?;
    let recipe_validation = validate_recipe(&recipe);
    if !recipe_validation.valid {
        return Err(EngineError::Validation(format!(
            "recipe invalid: {:?}",
            recipe_validation.errors
        )));
    }
    let recipe_id = recipe["id"].as_str().unwrap_or("capsule");
    let ast = build_ast(&recipe)?;
    let network_allowlist = network_allowlist(&ast);
    let ui = validate_and_review_ui(&recipe, config, reviewer).await?;
    let preview = request.get("preview").and_then(Value::as_bool).unwrap_or(false);
    let recipient_key = if preview {
        request
            .get("previewOwnerPublicKey")
            .or_else(|| request.get("previewOwnerPubkey"))
            .and_then(Value::as_str)
            .ok_or_else(|| EngineError::Validation("preview requires previewOwnerPublicKey".into()))?
    } else {
        request
            .get("botCommandPubkey")
            .or_else(|| request.get("recipientPublicKey"))
            .or_else(|| request.get("recipientPubkey"))
            .and_then(Value::as_str)
            .ok_or_else(|| EngineError::Validation("compile requires botCommandPubkey".into()))?
    };
    let slots = composition.get("slots").cloned().unwrap_or_else(|| json!({}));
    let bundle = json!({
        "ast": ast,
        "config": { "slots": slots },
        "initial_state": {},
        "migrations": []
    });
    let envelope = seal_json(recipient_key, CASCULE_CONFIG_INFO, &bundle)
        .map_err(|e| EngineError::Validation(format!("invalid recipient public key: {e}")))?;
    let envelope_value = serde_json::to_value(&envelope)
        .map_err(|e| EngineError::Internal(e.to_string()))?;
    let commands = derive_commands(&ast);
    let caps: Vec<String> = recipe
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    let capabilities = closure(&caps).map_err(|e| EngineError::Validation(e.message))?;
    let capsule_id = request
        .get("capsuleId")
        .and_then(Value::as_str)
        .unwrap_or("cap_pending");
    let version = request
        .get("version")
        .and_then(Value::as_str)
        .or_else(|| recipe.get("version").and_then(Value::as_str))
        .unwrap_or("1.0.0");
    let name = request
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_else(|| recipe["label"].as_str().unwrap_or("Capsule"));
    let handle = request
        .get("handle")
        .and_then(Value::as_str)
        .unwrap_or(recipe_id);
    let ui_mode = recipe
        .get("ui")
        .and_then(|u| u.get("mode"))
        .and_then(Value::as_str)
        .unwrap_or("none");
    let actions = if ui_mode == "generated" {
        commands
            .iter()
            .map(|c| json!({
                "name": c["name"],
                "argsSchema": c["argsSchema"],
                "description": c["description"]
            }))
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    let surfaces = recipe
        .get("ui")
        .and_then(|u| u.get("surfaces"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let settings = recipe.get("settings").cloned().unwrap_or_else(|| json!([]));
    let asset_slots = recipe.get("assetSlots").cloned().unwrap_or_else(|| json!([]));
    let component_tag = format!("x-{recipe_id}");
    let provenance_mode = composition
        .get("provenance")
        .and_then(|p| p.get("mode"))
        .and_then(Value::as_str)
        .unwrap_or("recipe");
    let manifest = json!({
        "schemaVersion": "1.0",
        "capsuleId": capsule_id,
        "version": version,
        "name": name,
        "handle": handle,
        "description": recipe["description"],
        "minRuntimeVersion": recipe.get("minRuntimeVersion").and_then(Value::as_str).unwrap_or("0.1.0"),
        "minCatalogVersion": recipe.get("minCatalogVersion").and_then(Value::as_str).unwrap_or("1.0"),
        "capabilities": capabilities,
        "commands": commands,
        "settings": settings,
        "surfaces": surfaces,
        "actions": actions,
        "assetSlots": asset_slots,
        "networkAllowlist": network_allowlist,
        "recipeProvenance": {
            "recipeId": recipe_id,
            "recipeVersion": recipe["version"],
            "engineVersion": config.engine_version,
            "mode": provenance_mode
        },
        "bot": { "encrypted": envelope_value },
        "ui": {
            "componentTag": component_tag,
            "source": ui.source
        },
        "visibility": "private"
    });
    let manifest_validation = validate_manifest(&manifest);
    if !manifest_validation.valid {
        return Err(EngineError::Validation(format!(
            "compiled manifest invalid: {:?}",
            manifest_validation.errors
        )));
    }
    if preview {
        return Ok(json!({
            "kind": "preview",
            "previewEncrypted": true,
            "manifest": manifest,
            "ui": {
                "componentTag": component_tag,
                "source": ui.source,
                "validation": {
                    "valid": true,
                    "attempts": ui.attempts
                }
            },
            "provenance": manifest["recipeProvenance"]
        }));
    }
    Ok(json!({
        "kind": "compiled",
        "manifest": manifest,
        "ui": {
            "componentTag": component_tag,
            "source": ui.source,
            "validation": {
                "valid": true,
                "attempts": ui.attempts
            }
        },
        "ast": ast,
        "catalogVersion": config.catalog_version,
        "engineVersion": config.engine_version,
        "provenance": manifest["recipeProvenance"]
    }))
}
