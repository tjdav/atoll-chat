use crate::catalog::{recipe_library, recipe_metadata_for};
use crate::error::EngineError;
use crate::matcher::match_intent;
use crate::validator::{closure, validate_recipe};
use serde_json::{json, Value};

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
        let match_result = match_intent(intent);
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

pub fn compose_recipe_with_mode(
    recipe: Value,
    slots: Option<&Value>,
    provenance_mode: &str,
    locale: Option<&str>,
) -> Result<Value, EngineError> {
    let validation = validate_recipe(&recipe);
    if !validation.valid {
        return Err(EngineError::Validation(format!(
            "recipe invalid: {:?}",
            validation.errors
        )));
    }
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
        "slots": Value::Object(resolved_slots),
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
