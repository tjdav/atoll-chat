use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use bobtail_engine::config::EngineConfig;
use bobtail_engine::ui::DeterministicReviewer;
use bobtail_engine::router_with_reviewer;
use http_body_util::BodyExt;
use serde_json::{json, Map, Value};
use std::sync::Arc;
use tower::ServiceExt;

fn config() -> EngineConfig {
    let mut cfg = EngineConfig::test_default();
    cfg.service_token = Some("fuzz-secret".into());
    cfg
}

async fn call(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-bot-engine-token", "fuzz-secret");
    let req = match body {
        Some(value) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(value.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value)
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn below(&mut self, max: usize) -> usize {
        if max == 0 {
            0
        } else {
            (self.next() as usize) % max
        }
    }

    fn text(&mut self, max_len: usize) -> String {
        const CHARS: &[char] = &[
            'a', 'z', 'A', '0', '9', ' ', '-', '_', '/', '\\', '"', '\'', '<', '>', '{', '}',
            'é', 'ß', '中', '🙂', '\n', '\0', '&', '=', ':', '.',
        ];
        let len = self.below(max_len + 1);
        (0..len).map(|_| CHARS[self.below(CHARS.len())]).collect()
    }

    fn value(&mut self, depth: usize) -> Value {
        match self.below(if depth == 0 { 6 } else { 9 }) {
            0 => Value::Null,
            1 => Value::Bool(self.below(2) == 0),
            2 => json!(self.below(1000) as i64 - 500),
            3 => json!((self.below(1000) as f64) / 10.0),
            4 | 5 => Value::String(self.text(24)),
            6 | 7 if depth > 0 => {
                let len = self.below(5);
                Value::Array((0..len).map(|_| self.value(depth - 1)).collect())
            }
            _ if depth > 0 => {
                let len = self.below(5);
                let mut map = Map::new();
                for _ in 0..len {
                    map.insert(self.text(12), self.value(depth - 1));
                }
                Value::Object(map)
            }
            _ => Value::String(self.text(24)),
        }
    }
}

#[tokio::test]
async fn engine_endpoints_survive_deterministic_malformed_input_fuzz() {
    let app = router_with_reviewer(config(), Arc::new(DeterministicReviewer));
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);

    for iteration in 0..180usize {
        let intent = if iteration % 37 == 0 {
            "a".repeat(2100)
        } else {
            rng.text(80)
        };
        let locale = if iteration % 5 == 0 {
            Some(rng.text(16))
        } else {
            None
        };

        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some(json!({
                "intent": intent,
                "locale": locale,
            })),
        )
        .await;
        assert!(!status.is_server_error(), "match iteration {iteration}: {matched}");
        if status == StatusCode::OK {
            let kind = matched["kind"].as_str().unwrap_or("");
            assert!(
                matches!(kind, "match" | "ambiguous" | "refusal"),
                "unexpected match kind at {iteration}: {matched}"
            );
        }

        for field in ["recipe", "ast", "manifest", "primitive"] {
            let (status, validation) = call(
                &app,
                Method::POST,
                "/v1/validate",
                Some(json!({ field: rng.value(3) })),
            )
            .await;
            assert!(!status.is_server_error(), "validate {field} {iteration}: {validation}");
            if status == StatusCode::OK {
                assert!(
                    validation["valid"].is_boolean(),
                    "missing valid bool for {field} {iteration}: {validation}"
                );
            }
        }

        let (status, validation) = call(
            &app,
            Method::POST,
            "/v1/validate",
            Some(json!({ "uiSource": format!("<template>{}</template>", rng.text(120)) })),
        )
        .await;
        assert!(!status.is_server_error(), "validate ui {iteration}: {validation}");
        assert!(validation["valid"].is_boolean(), "{validation}");

        if iteration % 3 == 0 {
            let (status, composed) = call(
                &app,
                Method::POST,
                "/v1/compose",
                Some(json!({
                    "intent": intent,
                    "locale": locale,
                    "slots": rng.value(2),
                    "recipeId": if iteration % 9 == 0 { Some(rng.text(24)) } else { None },
                })),
            )
            .await;
            assert!(!status.is_server_error(), "compose {iteration}: {composed}");
            if status == StatusCode::OK {
                let kind = composed["kind"].as_str().unwrap_or("");
                assert!(
                    matches!(
                        kind,
                        "composition" | "ambiguous" | "refusal" | "needs_slots"
                    ),
                    "unexpected compose kind at {iteration}: {composed}"
                );
            }
        }

        let (status, preview) = call(
            &app,
            Method::POST,
            "/v1/preview",
            Some(json!({
                "ast": rng.value(2),
                "composition": rng.value(2),
                "command": rng.text(16),
                "args": rng.value(2),
            })),
        )
        .await;
        assert!(!status.is_server_error(), "preview {iteration}: {preview}");
    }

    // Deep nesting stays bounded and returns a validation result rather than overflowing.
    let mut deep = json!({"op": "exists", "path": "ctx.room"});
    for _ in 0..96 {
        deep = json!({"op": "not", "value": deep});
    }
    let (status, nested) = call(
        &app,
        Method::POST,
        "/v1/validate",
        Some(json!({
            "ast": {
                "schemaVersion": "1.0",
                "nodes": [{"id": "cmd", "type": "expose-command", "config": {"name": "run"}, "children": [
                    {"id": "gate", "type": "interlock", "config": {"require": deep}}
                ]}]
            }
        })),
    )
    .await;
    assert!(!status.is_server_error(), "{nested}");
}

#[tokio::test]
async fn engine_ui_validation_rejects_unsafe_markup_attributes_and_tags() {
    let app = router_with_reviewer(config(), Arc::new(DeterministicReviewer));
    let valid_source = concat!(
        "<template>\n",
        "  <div class=\"magic-8-ball\">\n",
        "    <ui-text token=\"result\"></ui-text>\n",
        "    <ui-button action=\"shake\">Ask</ui-button>\n",
        "  </div>\n",
        "</template>\n",
        "<script type=\"module\">\n",
        "export const getters = { result: ({ state }) => state.result ?? 'Ask' }\n",
        "</script>\n",
        "<style>\n.magic-8-ball { display: flex; }\n</style>\n"
    );
    let (status, valid) = call(
        &app,
        Method::POST,
        "/v1/validate",
        Some(json!({"uiSource": valid_source})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{valid}");
    assert_eq!(valid["valid"], true, "{valid}");

    let cases = [
        (
            "<template><div onmouseover=\"steal()\">x</div></template>",
            "banned_attribute",
        ),
        (
            "<template><div style=\"position:fixed;inset:0\">x</div></template>",
            "banned_attribute",
        ),
        (
            "<template><script>alert(1)</script></template>",
            "unsupported_tag",
        ),
        (
            "<template><ui-button action=\"shake\" unknown=\"x\">Ask</ui-button></template>",
            "unsupported_attribute",
        ),
        (
            "<template><ui-button action=\"shake\" aria-label=\"Ask\">Ask</ui-button></template>",
            "",
        ),
    ];
    for (source, expected_code) in cases {
        let (status, result) = call(
            &app,
            Method::POST,
            "/v1/validate",
            Some(json!({"uiSource": source})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{result}");
        if expected_code.is_empty() {
            assert_eq!(result["valid"], true, "{source}: {result}");
        } else {
            assert_eq!(result["valid"], false, "{source}: {result}");
            assert!(
                result["errors"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|error| error["code"] == expected_code),
                "{source}: {result}"
            );
        }
    }
}
