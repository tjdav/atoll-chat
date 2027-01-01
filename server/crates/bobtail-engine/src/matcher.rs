use crate::catalog::recipe_library;
use serde_json::{json, Value};
use std::collections::HashSet;

fn fold_char(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ý' | 'ÿ' => 'y',
        other => other,
    }
}

fn normalize(s: &str) -> String {
    let lowered = s
        .to_lowercase()
        .replace("œ", "oe")
        .replace("æ", "ae")
        .replace("ß", "ss");
    lowered
        .chars()
        .map(|c| {
            let folded = fold_char(c);
            if folded.is_ascii_alphanumeric() {
                folded
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn trigrams(text: &str) -> HashSet<String> {
    let padded = format!("  {text}  ");
    let chars: Vec<char> = padded.chars().collect();
    chars
        .windows(3)
        .map(|window| window.iter().collect())
        .collect()
}

fn trigram_similarity(a: &str, b: &str) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a == b {
        return 1.0;
    }
    let left = trigrams(a);
    let right = trigrams(b);
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let intersection = left.intersection(&right).count() as f64;
    let union = left.union(&right).count() as f64;
    if union == 0.0 {
        0.0
    } else {
        intersection / union
    }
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
    match_intent_with_locale(intent, None)
}

pub fn match_intent_with_locale(intent: &str, locale: Option<&str>) -> Value {
    let normalized = normalize(intent);
    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    let requested_language = locale
        .map(|value| value.trim().split(['-', '_']).next().unwrap_or("").to_ascii_lowercase())
        .filter(|value| !value.is_empty());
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
        let mut locale_phrases: HashSet<String> = HashSet::new();
        if let Some(translations) = recipe.get("translations").and_then(Value::as_object) {
            for (language, translation) in translations {
                let matching_locale = requested_language
                    .as_deref()
                    .map(|requested| {
                        language
                            .split(['-', '_'])
                            .next()
                            .unwrap_or("")
                            .eq_ignore_ascii_case(requested)
                    })
                    .unwrap_or(false);
                if let Some(intents) = translation.get("intents").and_then(Value::as_array) {
                    for phrase in intents.iter().filter_map(Value::as_str) {
                        let normalized_phrase = normalize(phrase);
                        if matching_locale && !normalized_phrase.is_empty() {
                            locale_phrases.insert(normalized_phrase.clone());
                        }
                        phrases.push(phrase.to_string());
                    }
                }
            }
        }
        let mut seen_phrases = HashSet::new();
        let mut normalized_phrases = Vec::new();
        for phrase in phrases {
            let ni = normalize(&phrase);
            if ni.is_empty() {
                continue;
            }
            if seen_phrases.insert(ni.clone()) {
                normalized_phrases.push(ni.clone());
                if normalized.contains(&ni) || ni.contains(&normalized) && normalized.len() >= 4 {
                    score += if locale_phrases.contains(&ni) { 2.75 } else { 2.5 };
                }
            }
        }
        if !normalized.is_empty() && normalized.contains(id.replace('-', " ").as_str()) {
            score += 2.0;
        }
        let mut max_similarity = trigram_similarity(&normalized, &label);
        for phrase in &normalized_phrases {
            let similarity = trigram_similarity(&normalized, phrase);
            if similarity > max_similarity {
                max_similarity = similarity;
            }
        }
        if max_similarity >= 0.55 {
            score += max_similarity * 0.75;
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
                    "score": (score * 1000.0).round() / 1000.0,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_en_fr_matching_corpus_passes() {
        let fixture: Value = serde_json::from_str(include_str!("../fixtures/matching-golden.json"))
            .expect("matching fixture parses");
        let cases = fixture["cases"].as_array().expect("cases array");
        assert!(cases.len() >= 76);
        let mut matches = 0usize;
        for case in cases {
            let intent = case["intent"].as_str().expect("intent");
            let locale = case["locale"].as_str();
            let expected_kind = case["kind"].as_str().expect("kind");
            let result = match_intent_with_locale(intent, locale);
            assert_eq!(
                result["kind"], expected_kind,
                "intent={intent} locale={locale:?} result={result}"
            );
            match expected_kind {
                "match" => {
                    matches += 1;
                    let expected_recipe = case["recipeId"].as_str().expect("recipeId");
                    assert_eq!(
                        result["recipeId"], expected_recipe,
                        "intent={intent} locale={locale:?} result={result}"
                    );
                    assert!(
                        result["confidence"].as_f64().unwrap_or(0.0) > 0.0,
                        "missing confidence for {intent}"
                    );
                }
                "ambiguous" => {
                    assert!(result["candidates"].as_array().unwrap().len() >= 2);
                }
                "refusal" => {
                    assert_eq!(result["refusal"]["code"], "no_match");
                }
                other => panic!("unknown expected kind {other}"),
            }
        }
        assert!(matches >= 76);
    }
}
