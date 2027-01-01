use crate::catalog::recipe_library;
use serde_json::{json, Value};

fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_stopword(token: &str) -> bool {
    matches!(
        token,
        "the" | "and" | "for" | "with" | "this" | "that" | "something" | "anything"
            | "please" | "tell" | "give" | "make" | "what" | "are" | "how" | "who"
            | "when" | "where" | "why" | "you" | "your" | "can" | "could" | "would"
            | "should" | "have" | "has" | "from" | "into" | "about" | "some" | "any"
            | "one" | "all" | "out" | "get" | "let" | "not" | "but" | "too" | "very"
            | "une" | "des" | "les" | "pour" | "avec" | "dans" | "est" | "pas"
            | "que" | "qui" | "sur" | "par" | "plus" | "moins" | "dis" | "moi"
            | "toi" | "lui" | "nous" | "vous" | "ils" | "elles" | "cet" | "cette"
            | "aux" | "ces" | "mon" | "mes" | "ton" | "tes" | "son" | "ses"
            | "nos" | "vos" | "leur" | "leurs" | "faire"
    )
}

fn push_keyword_tokens(words: &mut Vec<String>, text: &str) {
    for tok in normalize(text).split_whitespace() {
        if tok.len() > 2 && !is_stopword(tok) && !words.iter().any(|w| w == tok) {
            words.push(tok.to_string());
        }
    }
}

fn recipe_keywords(id: &str, recipe: &Value) -> Vec<String> {
    let mut words: Vec<String> = id
        .split('-')
        .filter(|w| w.len() > 1 && *w != "8" || *w == "8")
        .map(str::to_string)
        .collect();
    let extra = match id {
        "magic-8-ball" => vec!["magic", "ball", "fortune", "answer", "should", "will", "rain"],
        "echo-command" => vec!["echo", "repeat", "say", "copy", "back"],
        "echo-operator" => vec!["human", "operator", "support", "escalate", "person", "help"],
        _ => vec![],
    };
    words.extend(extra.into_iter().map(str::to_string));
    if let Some(intents) = recipe.get("intents").and_then(Value::as_array) {
        for intent in intents {
            if let Some(text) = intent.as_str() {
                push_keyword_tokens(&mut words, text);
            }
        }
    }
    if let Some(translations) = recipe.get("translations").and_then(Value::as_object) {
        for translation in translations.values() {
            if let Some(label) = translation.get("label").and_then(Value::as_str) {
                push_keyword_tokens(&mut words, label);
            }
            if let Some(intents) = translation.get("intents").and_then(Value::as_array) {
                for intent in intents {
                    if let Some(text) = intent.as_str() {
                        push_keyword_tokens(&mut words, text);
                    }
                }
            }
        }
    }
    words.sort();
    words.dedup();
    words
}

pub fn match_intent(intent: &str) -> Value {
    let normalized = normalize(intent);
    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    let recipes = recipe_library();
    let mut scored: Vec<(f64, Value)> = Vec::new();
    for recipe in recipes {
        let id = recipe["id"].as_str().unwrap_or("");
        let label = normalize(recipe["label"].as_str().unwrap_or(""));
        let keywords = recipe_keywords(id, &recipe);
        let mut score: f64 = 0.0;
        for token in &tokens {
            if keywords.iter().any(|kw| kw == token || (*token == "8" && kw == "8")) {
                score += 1.0;
            }
        }
        if !normalized.is_empty() && !label.is_empty() && normalized.contains(&label) {
            score += 2.0;
        }
        let mut phrases: Vec<String> = recipe
            .get("intents")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        if let Some(translations) = recipe.get("translations").and_then(Value::as_object) {
            for translation in translations.values() {
                if let Some(intents) = translation.get("intents").and_then(Value::as_array) {
                    phrases.extend(
                        intents
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string),
                    );
                }
            }
        }
        let mut seen_phrases = std::collections::HashSet::new();
        for phrase in phrases {
            let ni = normalize(&phrase);
            if !ni.is_empty()
                && seen_phrases.insert(ni.clone())
                && (normalized.contains(&ni) || ni.contains(&normalized) && normalized.len() >= 4)
            {
                score += 2.5;
            }
        }
        if !normalized.is_empty() && normalized.contains(id.replace('-', " ").as_str()) {
            score += 2.0;
        }
        if score > 0.0 {
            let confidence: f64 = (score / 5.0).min(1.0);
            scored.push((
                score,
                json!({
                    "recipeId": id,
                    "label": recipe["label"],
                    "version": recipe["version"],
                    "description": recipe["description"],
                    "confidence": (confidence * 1000.0).round() / 1000.0,
                    "score": score,
                    "capabilities": recipe["capabilities"]
                }),
            ));
        }
    }
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1["recipeId"].as_str().cmp(&b.1["recipeId"].as_str()))
    });
    if scored.is_empty() || scored[0].0 < 1.0 {
        return json!({
            "kind": "refusal",
            "refusal": {
                "code": "no_match",
                "message": "No verified recipe matches this intent closely enough; refine the request or compose a new Capsule."
            },
            "candidates": scored.into_iter().map(|(_, c)| c).take(3).collect::<Vec<_>>()
        });
    }
    let top_score = scored[0].0;
    let second_score = scored.get(1).map(|(s, _)| *s).unwrap_or(0.0);
    let top = scored[0].1.clone();
    if second_score > 0.0 && top_score - second_score < 0.5 {
        return json!({
            "kind": "ambiguous",
            "candidates": scored.into_iter().take(4).map(|(_, c)| c).collect::<Vec<_>>(),
            "message": "Multiple recipes match; choose one explicitly."
        });
    }
    json!({
        "kind": "match",
        "recipeId": top["recipeId"],
        "recipe": top,
        "confidence": top["confidence"],
        "candidates": scored.into_iter().take(3).map(|(_, c)| c).collect::<Vec<_>>()
    })
}
