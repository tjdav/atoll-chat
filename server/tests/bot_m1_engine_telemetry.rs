mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[tokio::test]
async fn builder_engine_proxy_enforces_telemetry_consent_and_forwards_opt_in() {
    let mock = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/match"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "kind": "match",
            "recipeId": "magic-8-ball",
            "confidence": 0.99
        })))
        .mount(&mock)
        .await;

    let uri = mock.uri();
    let (app, _pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.engine_available = true;
        cfg.bot.engine_url = Some(uri.clone());
        cfg.bot.engine_service_token = Some("engine-secret".to_string());
    })
    .await;

    let (owner_id, owner_token) = register_and_login(&app, "bottelemetryowner").await;

    // Non-default tiers require explicit consent and must not reach the engine.
    let (status, body) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({
            "intent": "magic 8 ball",
            "telemetryTier": "intent_match"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "telemetry_consent_required");
    assert!(mock.received_requests().await.unwrap().is_empty());

    let (status, body) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({
            "intent": "magic 8 ball",
            "telemetryTier": { "tier": "match_only", "consent": false }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "telemetry_consent_required");
    assert!(mock.received_requests().await.unwrap().is_empty());

    // Preview acknowledgement false is rejected for intent_match.
    let (status, body) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({
            "intent": "magic 8 ball",
            "telemetryTier": "intent_match",
            "telemetryConsent": true,
            "telemetryPreviewAcknowledged": false
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "telemetry_preview_not_acknowledged");
    assert!(mock.received_requests().await.unwrap().is_empty());

    // Compile adapter rejects missing consent before touching capsule resolution.
    let (status, body) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/compile",
        Some(&owner_token),
        Some(json!({
            "intent": "magic 8 ball",
            "telemetryTier": "intent_match"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "telemetry_consent_required");

    // Explicit opt-in is forwarded with the request and remains tenant-free.
    let (status, matched) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({
            "intent": "magic 8 ball",
            "locale": "en-US",
            "telemetryTier": "match_only",
            "telemetryConsent": true
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{matched}");
    assert_eq!(matched["recipeId"], "magic-8-ball");

    let (status, matched) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({
            "intent": "magic 8 ball",
            "telemetryTier": {
                "tier": "intent_match",
                "consent": true,
                "previewAcknowledged": true
            }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{matched}");

    let requests = mock.received_requests().await.unwrap();
    assert_eq!(requests.len(), 2);
    let first: Value = serde_json::from_slice(&requests[0].body).unwrap();
    assert_eq!(first["telemetryTier"], "match_only");
    assert_eq!(first["telemetryConsent"], true);
    let first_raw = String::from_utf8_lossy(&requests[0].body);
    assert!(!first_raw.contains(&owner_id));
    assert!(!first_raw.contains("room"));

    let second: Value = serde_json::from_slice(&requests[1].body).unwrap();
    assert_eq!(second["telemetryTier"]["tier"], "intent_match");
    assert_eq!(second["telemetryTier"]["consent"], true);
    assert_eq!(second["telemetryTier"]["previewAcknowledged"], true);
}
