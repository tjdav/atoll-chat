use crate::catalog::{recipe_library, recipe_metadata_for};
use crate::error::EngineError;
use crate::matcher::match_intent_with_locale;
use crate::validator::{closure, validate_recipe};
use bot_proto::schema::{validate, SchemaKind};
use serde_json::{json, Map, Value};

pub fn compose(
    intent: Option<&str>,
    recipe_id: Option<&str>,
    slots: Option<&Value>,
    locale: Option<&str>,
) -> Result<Value, EngineError> {
    let library = recipe_library();
    let recipe = if let Some(id) = recipe_id {
        library
            .into_iter()
            .find(|r| r["id"].as_str() == Some(id))
            .ok_or_else(|| EngineError::NotFound(format!("recipe {id} not found")))?
    } else {
        let intent = intent.unwrap_or("");
        let match_result = match_intent_with_locale(intent, locale);
        match match_result["kind"].as_str().unwrap_or("") {
            "match" => {
                let id = match_result["recipeId"].as_str().unwrap_or("");
                library
                    .into_iter()
                    .find(|r| r["id"].as_str() == Some(id))
                    .ok_or_else(|| EngineError::NotFound("matched recipe missing".into()))?
            }
            "ambiguous" => {
                return Ok(json!({
                    "kind": "ambiguous",
                    "candidates": match_result["candidates"],
                    "message": match_result["message"]
                }))
            }
            _ => {
                return Ok(json!({
                    "kind": "refusal",
                    "refusal": match_result["refusal"],
                    "candidates": match_result["candidates"]
                }))
            }
        }
    };
    compose_recipe_with_mode(recipe, slots, "recipe", locale)
}

fn is_slot_token(token: &str) -> bool {
    let mut chars = token.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() => {}
        _ => return false,
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn slot_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn substitute_string(input: &str, slots: &Map<String, Value>) -> Result<Value, EngineError> {
    if !input.starts_with("{{") && input.starts_with('{') && input.ends_with('}') {
        let token = &input[1..input.len() - 1];
        if is_slot_token(token) {
            return slots
                .get(token)
                .cloned()
                .ok_or_else(|| EngineError::Validation(format!("unresolved slot: {token}")));
        }
    }
    let mut out = String::with_capacity(input.len());
    let mut index = 0usize;
    while index < input.len() {
        let rest = &input[index..];
        if rest.starts_with("{{") {
            out.push_str("{{");
            index += 2;
            continue;
        }
        if rest.starts_with('{') {
            if let Some(end) = rest.find('}') {
                let token = &rest[1..end];
                if is_slot_token(token) {
                    let value = slots
                        .get(token)
                        .ok_or_else(|| EngineError::Validation(format!("unresolved slot: {token}")))?;
                    out.push_str(&slot_text(value));
                    index += end + 1;
                    continue;
                }
            }
        }
        let ch = rest.chars().next().expect("index is within string bounds");
        out.push(ch);
        index += ch.len_utf8();
    }
    Ok(Value::String(out))
}

fn substitute_value(value: &Value, slots: &Map<String, Value>) -> Result<Value, EngineError> {
    match value {
        Value::String(text) => substitute_string(text, slots),
        Value::Array(items) => items
            .iter()
            .map(|item| substitute_value(item, slots))
            .collect(),
        Value::Object(map) => {
            let mut out = Map::new();
            for (key, item) in map {
                out.insert(key.clone(), substitute_value(item, slots)?);
            }
            Ok(Value::Object(out))
        }
        other => Ok(other.clone()),
    }
}

pub fn apply_slot_substitution(recipe: &Value, slots: &Value) -> Result<Value, EngineError> {
    let slots = slots
        .as_object()
        .ok_or_else(|| EngineError::Validation("resolved slots must be an object".into()))?;
    let mut resolved = recipe.clone();
    let Some(object) = resolved.as_object_mut() else {
        return Err(EngineError::Validation("recipe must be an object".into()));
    };
    for key in ["handlers", "commands", "triggers", "settings", "ui"] {
        if let Some(value) = object.get_mut(key) {
            *value = substitute_value(value, slots)?;
        }
    }
    Ok(resolved)
}

pub fn compose_recipe_with_mode(
    recipe: Value,
    slots: Option<&Value>,
    provenance_mode: &str,
    locale: Option<&str>,
) -> Result<Value, EngineError> {
    validate(SchemaKind::Recipe, &recipe)
        .map_err(|e| EngineError::Validation(format!("recipe invalid: {e}")))?;
    let provided = slots.and_then(Value::as_object).cloned().unwrap_or_default();
    let mut resolved_slots = serde_json::Map::new();
    let mut missing = Vec::new();
    if let Some(declared) = recipe.get("slots").and_then(Value::as_array) {
        for slot in declared {
            let name = slot["name"].as_str().unwrap_or("");
            let value = provided.get(name).cloned().or_else(|| slot.get("default").cloned());
            match value {
                Some(v) => {
                    resolved_slots.insert(name.to_string(), v);
                }
                None if slot.get("required").and_then(Value::as_bool).unwrap_or(false) => {
                    missing.push(json!({
                        "name": name,
                        "type": slot["type"],
                        "question": slot["question"],
                        "hint": slot.get("hint")
                    }));
                }
                None => {}
            }
        }
    }
    if !missing.is_empty() {
        return Ok(json!({
            "kind": "needs_slots",
            "recipeId": recipe["id"],
            "recipe": recipe_metadata_for(recipe.clone(), locale),
            "slots": missing,
            "message": "Provide answers for the required recipe slots."
        }));
    }
    let resolved_slot_values = Value::Object(resolved_slots);
    let recipe = apply_slot_substitution(&recipe, &resolved_slot_values)?;
    let validation = validate_recipe(&recipe);
    if !validation.valid {
        return Err(EngineError::Validation(format!(
            "recipe invalid: {:?}",
            validation.errors
        )));
    }
    let caps: Vec<String> = recipe
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    let capabilities = closure(&caps).map_err(|e| EngineError::Validation(e.message))?;
    Ok(json!({
        "kind": "composition",
        "recipeId": recipe["id"],
        "recipeVersion": recipe["version"],
        "recipe": recipe,
        "slots": resolved_slot_values,
        "capabilities": capabilities,
        "ui": recipe.get("ui").cloned().unwrap_or_else(|| json!({"mode":"none"})),
        "operatorPolicy": recipe.get("operatorPolicy"),
        "provenance": {
            "recipeId": recipe["id"],
            "recipeVersion": recipe["version"],
            "mode": provenance_mode,
            "engineVersion": env!("CARGO_PKG_VERSION")
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slot_test_recipe() -> Value {
        json!({
            "schemaVersion": "1.0",
            "id": "slot-test",
            "version": "1.0.0",
            "label": "Slot test",
            "description": "Tests recipe slot substitution.",
            "kind": "pure",
            "target": "capsule",
            "capabilities": ["read_commands"],
            "slots": [
                {
                    "name": "commandName",
                    "type": "string",
                    "question": "Command name",
                    "default": "greet"
                },
                {
                    "name": "message",
                    "type": "string",
                    "question": "Message",
                    "required": true
                },
                {
                    "name": "attempts",
                    "type": "number",
                    "question": "Attempts",
                    "default": 3
                },
                {
                    "name": "other",
                    "type": "string",
                    "question": "Other",
                    "default": "INJECTED"
                }
            ],
            "handlers": {
                "run": {
                    "type": "expose-command",
                    "config": {
                        "name": "{commandName}",
                        "description": "Say {message}",
                        "argsSchema": {"type": "object"}
                    },
                    "children": [
                        {
                            "id": "retry",
                            "type": "retry",
                            "config": {
                                "maxAttempts": "{attempts}",
                                "backoff": "fixed"
                            },
                            "children": [
                                {
                                    "id": "reply",
                                    "type": "reply-local",
                                    "config": {
                                        "resultType": "text",
                                        "body": "{message} / {{ctx.command.args.name}}"
                                    }
                                }
                            ]
                        }
                    ]
                }
            },
            "ui": {"mode": "none"}
        })
    }

    #[test]
    fn substitute_slots_preserves_json_types_and_runtime_templates() {
        let recipe = slot_test_recipe();
        let composed = compose_recipe_with_mode(
            recipe,
            Some(&json!({"message": "Hi {other}"})),
            "recipe",
            None,
        )
        .unwrap();
        assert_eq!(composed["kind"], "composition");
        assert_eq!(composed["slots"]["commandName"], "greet");
        assert_eq!(composed["slots"]["attempts"], 3);
        let resolved = &composed["recipe"];
        assert_eq!(resolved["handlers"]["run"]["config"]["name"], "greet");
        assert_eq!(
            resolved["handlers"]["run"]["config"]["description"],
            "Say Hi {other}"
        );
        assert_eq!(
            resolved["handlers"]["run"]["children"][0]["config"]["maxAttempts"],
            json!(3)
        );
        assert_eq!(
            resolved["handlers"]["run"]["children"][0]["children"][0]["config"]["body"],
            "Hi {other} / {{ctx.command.args.name}}"
        );
    }

    #[test]
    fn missing_required_slot_returns_needs_slots_without_substituting() {
        let composed = compose_recipe_with_mode(slot_test_recipe(), Some(&json!({})), "recipe", None).unwrap();
        assert_eq!(composed["kind"], "needs_slots");
        assert_eq!(composed["recipeId"], "slot-test");
        assert_eq!(composed["slots"][0]["name"], "message");
        assert_eq!(composed["recipe"]["id"], "slot-test");
    }

    #[test]
    fn unresolved_slot_placeholder_is_rejected() {
        let mut recipe = slot_test_recipe();
        recipe["handlers"]["run"]["config"]["description"] = json!("Say {missing}");
        let composed = compose_recipe_with_mode(
            recipe,
            Some(&json!({"message": "Hi"})),
            "recipe",
            None,
        );
        let err = composed.expect_err("undefined placeholder must fail").to_string();
        assert!(err.contains("unresolved slot: missing"), "{err}");
    }
}
