pub use bot_proto::primitives::{PrimitiveSpec, PRIMITIVES};
use serde_json::{json, Value};

const RECIPE_SOURCES: &[&str] = &[
    include_str!("../recipes/magic-8-ball.json"),
    include_str!("../recipes/echo-command.json"),
    include_str!("../recipes/echo-operator.json"),
    include_str!("../recipes/notes.json"),
    include_str!("../recipes/daily-reminder.json"),
    include_str!("../recipes/sticky.json"),
    include_str!("../recipes/room-topic.json"),
    include_str!("../recipes/quote.json"),
    include_str!("../recipes/roll.json"),
    include_str!("../recipes/webhook-notify.json"),
    include_str!("../recipes/coin-flip.json"),
    include_str!("../recipes/compliment.json"),
    include_str!("../recipes/faq.json"),
    include_str!("../recipes/random-picker.json"),
    include_str!("../recipes/daily-joke.json"),
    include_str!("../recipes/word-of-the-day.json"),
    include_str!("../recipes/guess-the-number.json"),
    include_str!("../recipes/high-five.json"),
    include_str!("../recipes/thank-you.json"),
    include_str!("../recipes/motivation.json"),
    include_str!("../recipes/rules.json"),
    include_str!("../recipes/rock-paper-scissors.json"),
    include_str!("../recipes/truth-or-dare.json"),
    include_str!("../recipes/would-you-rather.json"),
    include_str!("../recipes/todo-list.json"),
    include_str!("../recipes/high-score.json"),
    include_str!("../recipes/daily-fact.json"),
    include_str!("../recipes/session-welcome.json"),
    include_str!("../recipes/joke.json"),
    include_str!("../recipes/poll.json"),
    include_str!("../recipes/announcement.json"),
    include_str!("../recipes/react-command.json"),
    include_str!("../recipes/audit-log.json"),
    include_str!("../recipes/whois.json"),
    include_str!("../recipes/event-signup.json"),
    include_str!("../recipes/daily-headline.json"),
    include_str!("../recipes/translate-command.json"),
    include_str!("../recipes/feedback-operator.json"),
    include_str!("../recipes/keyword-alert.json"),
];

/// Parse embedded recipe JSON assets. Recipe files are compiled into the
/// engine and validated by `validate_reference_catalog` in startup/tests.
pub fn recipe_library() -> Vec<Value> {
    RECIPE_SOURCES
        .iter()
        .map(|source| serde_json::from_str::<Value>(source).expect("embedded recipe JSON must parse"))
        .collect()
}

fn normalized_locale(locale: &str) -> String {
    locale
        .trim()
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn translation_for<'a>(recipe: &'a Value, locale: &str) -> Option<&'a Value> {
    let key = normalized_locale(locale);
    if key.is_empty() {
        return None;
    }
    recipe
        .get("translations")
        .and_then(|translations| translations.get(key))
        .filter(|value| value.is_object())
}

fn localized_recipe_value(recipe: &Value, locale: Option<&str>, field: &str) -> Value {
    locale
        .and_then(|loc| translation_for(recipe, loc))
        .and_then(|translation| translation.get(field))
        .cloned()
        .unwrap_or_else(|| recipe.get(field).cloned().unwrap_or(Value::Null))
}

pub fn primitive_entries() -> Vec<Value> {
    PRIMITIVES
        .iter()
        .map(|p| {
            let mut value = json!({
                "schemaVersion": "1.0",
                "id": p.id,
                "version": "1.0.0",
                "status": p.status,
                "kind": p.kind,
                "label": p.label,
                "description": p.description,
                "capabilities": p.capabilities,
                "configSchema": p.config_schema(),
                "childrenPolicy": p.children_policy.to_json()
            });
            if let Some(ports) = p.allowed_ports {
                value["allowedPorts"] = json!(ports);
            }
            if let Some(r) = p.rationale {
                value["rationale"] = json!(r);
                value["reservedSeam"] = json!(format!("primitive:{}", p.id));
            }
            value
        })
        .collect()
}

pub fn catalog_json(
    version: &str,
    engine_version: &str,
    locale: Option<&str>,
    capabilities_filter: Option<&[String]>,
    kind_filter: Option<&str>,
    category_filter: Option<&str>,
    tag_filter: Option<&str>,
) -> Value {
    let primitives: Vec<Value> = primitive_entries()
        .into_iter()
        .filter(|p| kind_filter.map(|k| p["kind"] == k).unwrap_or(true))
        .filter(|p| {
            capabilities_filter
                .map(|caps| {
                    p["capabilities"]
                        .as_array()
                        .map(|arr| arr.iter().any(|c| caps.iter().any(|x| x == c.as_str().unwrap_or(""))))
                        .unwrap_or(false)
                })
                .unwrap_or(true)
        })
        .collect();
    let recipes: Vec<Value> = recipe_library()
        .into_iter()
        .map(|recipe| recipe_metadata_for(recipe, locale))
        .filter(|r| {
            capabilities_filter
                .map(|caps| {
                    r["capabilities"]
                        .as_array()
                        .map(|arr| arr.iter().all(|c| caps.iter().any(|x| x == c.as_str().unwrap_or(""))))
                        .unwrap_or(true)
                })
                .unwrap_or(true)
        })
        .filter(|r| {
            category_filter
                .map(|category| r["category"].as_str() == Some(category))
                .unwrap_or(true)
        })
        .filter(|r| {
            tag_filter
                .map(|tag| {
                    r["tags"]
                        .as_array()
                        .map(|tags| tags.iter().any(|value| value.as_str() == Some(tag)))
                        .unwrap_or(false)
                })
                .unwrap_or(true)
        })
        .collect();
    json!({
        "catalogVersion": version,
        "engineVersion": engine_version,
        "primitives": primitives,
        "recipes": recipes
    })
}

pub fn recipe_metadata(recipe: Value) -> Value {
    recipe_metadata_for(recipe, None)
}

pub fn recipe_metadata_for(recipe: Value, locale: Option<&str>) -> Value {
    let label = localized_recipe_value(&recipe, locale, "label");
    let description = localized_recipe_value(&recipe, locale, "description");
    let category = localized_recipe_value(&recipe, locale, "category");
    let tags = localized_recipe_value(&recipe, locale, "tags");
    let intents = localized_recipe_value(&recipe, locale, "intents");
    json!({
        "id": recipe["id"],
        "version": recipe["version"],
        "label": label,
        "description": description,
        "kind": recipe["kind"],
        "category": category,
        "tags": tags,
        "intents": intents,
        "capabilities": recipe["capabilities"],
        "slots": recipe["slots"],
        "operatorPolicy": recipe["operatorPolicy"],
        "ui": recipe["ui"]
    })
}
