use crate::catalog::recipe_library;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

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

struct IndexedPhrase {
    normalized: String,
    trigrams: HashSet<String>,
}

struct IndexedRecipe {
    id: String,
    id_phrase: String,
    recipe: Value,
    normalized_label: String,
    label_trigrams: HashSet<String>,
    keywords: Vec<String>,
    phrases: Vec<IndexedPhrase>,
    locale_phrases: HashMap<String, HashSet<String>>,
}

impl IndexedRecipe {
    fn from_recipe(recipe: Value) -> Self {
        let id = recipe["id"].as_str().unwrap_or("").to_string();
        let label_raw = recipe["label"].as_str().unwrap_or("");
        let normalized_label = normalize(label_raw);
        let label_trigrams = if normalized_label.is_empty() {
            HashSet::new()
        } else {
            trigrams(&normalized_label)
        };
        let keywords = recipe_keywords(&id, &recipe);
        let mut seen_phrases: HashSet<String> = HashSet::new();
        let mut phrases = Vec::new();
        let mut locale_phrases: HashMap<String, HashSet<String>> = HashMap::new();
        let mut add_phrase = |raw: &str, language: Option<&str>| {
            let normalized = normalize(raw);
            if normalized.is_empty() {
                return;
            }
            if let Some(language) = language {
                let language = language
                    .split(['-', '_'])
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if !language.is_empty() {
                    locale_phrases
                        .entry(language)
                        .or_default()
                        .insert(normalized.clone());
                }
            }
            if seen_phrases.insert(normalized.clone()) {
                phrases.push(IndexedPhrase {
                    trigrams: trigrams(&normalized),
                    normalized,
                });
            }
        };
        if let Some(intents) = recipe.get("intents").and_then(Value::as_array) {
            for phrase in intents.iter().filter_map(Value::as_str) {
                add_phrase(phrase, None);
            }
        }
        if let Some(translations) = recipe.get("translations").and_then(Value::as_object) {
            for (language, translation) in translations {
                if let Some(intents) = translation.get("intents").and_then(Value::as_array) {
                    for phrase in intents.iter().filter_map(Value::as_str) {
                        add_phrase(phrase, Some(language.as_str()));
                    }
                }
            }
        }
        Self {
            id_phrase: id.replace('-', " "),
            id,
            recipe,
            normalized_label,
            label_trigrams,
            keywords,
            phrases,
            locale_phrases,
        }
    }
}

fn matcher_index() -> &'static [IndexedRecipe] {
    static INDEX: OnceLock<Vec<IndexedRecipe>> = OnceLock::new();
    INDEX.get_or_init(|| {
        recipe_library()
            .into_iter()
            .map(IndexedRecipe::from_recipe)
            .collect()
    })
}

fn trigram_set_similarity(left: &HashSet<String>, right: &HashSet<String>) -> f64 {
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let intersection = left.intersection(right).count() as f64;
    let union = left.union(right).count() as f64;
    if union == 0.0 {
        0.0
    } else {
        intersection / union
    }
}

pub fn match_intent(intent: &str) -> Value {
    match_intent_with_locale(intent, None)
}

pub fn match_intent_with_locale(intent: &str, locale: Option<&str>) -> Value {
    let normalized = normalize(intent);
    let query_trigrams = if normalized.is_empty() {
        HashSet::new()
    } else {
        trigrams(&normalized)
    };
    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    let requested_language = locale
        .map(|value| value.trim().split(['-', '_']).next().unwrap_or("").to_ascii_lowercase())
        .filter(|value| !value.is_empty());
    let mut scored: Vec<(f64, Value)> = Vec::new();
    for indexed in matcher_index() {
        let recipe = &indexed.recipe;
        let mut score: f64 = 0.0;
        for token in &tokens {
            if indexed
                .keywords
                .iter()
                .any(|kw| kw == token || (*token == "8" && kw == "8"))
            {
                score += 1.0;
            }
        }
        if !normalized.is_empty()
            && !indexed.normalized_label.is_empty()
            && normalized.contains(&indexed.normalized_label)
        {
            score += 2.0;
        }
        let locale_phrases = requested_language
            .as_deref()
            .and_then(|language| indexed.locale_phrases.get(language));
        for phrase in &indexed.phrases {
            if normalized.contains(&phrase.normalized)
                || phrase.normalized.contains(&normalized) && normalized.len() >= 4
            {
                let is_locale = locale_phrases
                    .map(|set| set.contains(&phrase.normalized))
                    .unwrap_or(false);
                score += if is_locale { 2.75 } else { 2.5 };
            }
        }
        if !normalized.is_empty() && normalized.contains(&indexed.id_phrase) {
            score += 2.0;
        }
        let mut max_similarity = if normalized.is_empty() {
            0.0
        } else if normalized == indexed.normalized_label {
            1.0
        } else {
            trigram_set_similarity(&query_trigrams, &indexed.label_trigrams)
        };
        for phrase in &indexed.phrases {
            let similarity = if normalized == phrase.normalized {
                1.0
            } else {
                trigram_set_similarity(&query_trigrams, &phrase.trigrams)
            };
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
                    "recipeId": indexed.id,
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
        assert!(cases.len() >= 400);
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
        assert!(matches >= 380);
    }

    #[test]
    fn matcher_benchmark_gate_meets_accuracy_and_latency_budget() {
        let fixture: Value = serde_json::from_str(include_str!("../fixtures/matching-golden.json"))
            .expect("matching fixture parses");
        let cases = fixture["cases"].as_array().expect("cases array");
        // Warm the static index once so the benchmark measures steady-state matching.
        let _ = match_intent_with_locale("warm up matcher", Some("en-US"));
        let iterations = 3usize;
        let started = std::time::Instant::now();
        let mut total = 0usize;
        let mut correct = 0usize;
        for _ in 0..iterations {
            for case in cases {
                let intent = case["intent"].as_str().expect("intent");
                let locale = case["locale"].as_str();
                let result = match_intent_with_locale(intent, locale);
                total += 1;
                let expected_kind = case["kind"].as_str().expect("kind");
                let kind_ok = result["kind"] == expected_kind;
                let recipe_ok = expected_kind != "match"
                    || result["recipeId"] == case["recipeId"];
                if kind_ok && recipe_ok {
                    correct += 1;
                }
            }
        }
        let elapsed = started.elapsed();
        let avg_ms = elapsed.as_secs_f64() * 1000.0 / total as f64;
        let accuracy = correct as f64 / total as f64;
        eprintln!(
            "matcher benchmark: {} cases x {} = {} matches, accuracy {:.4}, avg {:.3} ms",
            cases.len(),
            iterations,
            total,
            accuracy,
            avg_ms
        );
        assert_eq!(correct, total, "benchmark accuracy regression");
        assert!(
            avg_ms < 15.0,
            "matcher average latency {avg_ms:.3} ms exceeds 15 ms budget"
        );
    }
}
