mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[tokio::test]
async fn builder_proxy_strips_tenant_ids_and_llm_proxy_enforces_budget() {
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
    Mock::given(method("POST"))
        .and(path("/v1/compose"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "kind": "composition",
            "recipeId": "magic-8-ball",
            "slots": {}
        })))
        .mount(&mock)
        .await;
    Mock::given(method("POST"))
        .and(path("/v1/preview"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "kind": "preview",
            "effects": []
        })))
        .mount(&mock)
        .await;
    Mock::given(method("POST"))
        .and(path("/chat/completions"))
        .and(header("authorization", "Bearer llm-server-key"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "model": "stub-model",
            "choices": [{"message": {"content": "stub answer"}}],
            "usage": {"total_tokens": 5}
        })))
        .mount(&mock)
        .await;

    let uri = mock.uri();
    let (app, pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.engine_available = true;
        cfg.bot.engine_url = Some(uri.clone());
        cfg.bot.engine_service_token = Some("engine-secret".to_string());
        cfg.bot.llm_proxy_enabled = true;
        cfg.bot.llm_base_url = Some(uri.clone());
        cfg.bot.llm_api_key = Some("llm-server-key".to_string());
        cfg.bot.llm_daily_budget_units = 5;
    })
    .await;

    let (owner_id, owner_token) = register_and_login(&app, "botengineowner").await;
    let (status, matched) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({ "intent": "magic 8 ball", "locale": "en-US" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{matched}");
    assert_eq!(matched["recipeId"], "magic-8-ball");

    let (status, composed) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/compose",
        Some(&owner_token),
        Some(json!({ "intent": "magic 8 ball", "recipeId": "magic-8-ball" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    let draft_id = composed["draftId"].as_str().unwrap().to_string();

    let (status, preview) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/preview",
        Some(&owner_token),
        Some(json!({ "draftId": draft_id, "locale": "en-US" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");

    // Verify engine requests never contained tenant identifiers and used service auth.
    let requests = mock.received_requests().await.unwrap();
    for req in requests
        .iter()
        .filter(|r| r.url.path().starts_with("/v1/"))
    {
        let body = String::from_utf8_lossy(&req.body);
        assert!(!body.contains(&owner_id), "tenant ID leaked to engine: {body}");
        assert!(!body.contains("room"), "room context leaked to engine: {body}");
        assert_eq!(
            req.headers.get("x-bot-engine-token").unwrap().to_str().unwrap(),
            "engine-secret"
        );
    }

    // Configure the deployed bot's LLM proxy and check budget enforcement.
    let runtime_token = enroll_runtime(&app).await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "LLM Bot",
        BotKeys::generate(100),
        &["read_commands", "use_llm", "manage_schedules"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "use_llm", "manage_schedules"],
    )
    .await;

    let (status, llm) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/llm/complete",
        Some(&bot.bot_token),
        Some(json!({ "prompt": "hello", "max_tokens": 32 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{llm}");
    assert_eq!(llm["text"], "stub answer");
    assert_eq!(llm["usage"]["total_tokens"], 5);
    let (status, budget) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/llm/complete",
        Some(&bot.bot_token),
        Some(json!({ "prompt": "again" })),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{budget}");

    // Timer firing at a supplied clock instant emits a durable signed event.
    let future = chrono::Utc::now() + chrono::Duration::seconds(30);
    let (status, timer) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/timers",
        Some(&bot.bot_token),
        Some(json!({
            "kind": "once",
            "when": future.to_rfc3339(),
            "scope": "bot",
            "name": "fire-me"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{timer}");
    let timer_id = timer["id"].as_str().unwrap().to_string();
    let signing_key = server::bot_signing::ServerSigningKey::ephemeral();
    let fired = server::bot::timers::fire_due_timers_with(
        &pool,
        &signing_key,
        future + chrono::Duration::seconds(1),
    )
    .await
    .unwrap();
    assert!(fired.contains(&timer_id));
    let timer_status: String =
        sqlx::query_scalar("SELECT status FROM bot_timers WHERE id = ?")
            .bind(&timer_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(timer_status, "fired");
    let (_, events) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/events?since_seq=0",
        Some(&bot.bot_token),
        None,
    )
    .await;
    let timer_event = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["type"] == "bot.timer_fired")
        .expect("timer event");
    assert_eq!(timer_event["payload"]["timerId"], timer_id);
    assert_eq!(timer_event["context"]["actor"]["kind"], "schedule");

    let _: Value = Value::Null;
}


#[tokio::test]
async fn builder_catalog_proxies_engine_filters_and_locale_without_tenant_data() {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v1/catalog"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "catalogVersion": "1.0",
            "engineVersion": "0.1.0",
            "primitives": [{"id": "branch", "kind": "control"}],
            "recipes": [{
                "id": "magic-8-ball",
                "label": "Boule magique",
                "description": "Répond aux questions par oui ou non."
            }]
        })))
        .expect(1)
        .mount(&mock)
        .await;

    let uri = mock.uri();
    let (app, _pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.engine_available = true;
        cfg.bot.engine_url = Some(uri.clone());
        cfg.bot.engine_service_token = Some("engine-secret".to_string());
    })
    .await;
    let (owner_id, owner_token) = register_and_login(&app, "botcatalogowner").await;

    let (status, body) = request_json(
        &app,
        Method::GET,
        "/api/v1/capsules/build/catalog?capabilities=read_commands&kind=control&locale=fr-FR&category=fun&tag=dice",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["recipes"][0]["label"], "Boule magique");

    let received = mock.received_requests().await.unwrap();
    assert_eq!(received.len(), 1);
    let request = &received[0];
    assert_eq!(request.url.path(), "/v1/catalog");
    let query: Vec<(String, String)> = request.url.query_pairs().into_owned().collect();
    assert!(query.contains(&("capabilities".to_string(), "read_commands".to_string())));
    assert!(query.contains(&("kind".to_string(), "control".to_string())));
    assert!(query.contains(&("locale".to_string(), "fr-FR".to_string())));
    assert!(query.contains(&("category".to_string(), "fun".to_string())));
    assert!(query.contains(&("tag".to_string(), "dice".to_string())));
    assert_eq!(
        request.headers.get("x-bot-engine-token").unwrap().to_str().unwrap(),
        "engine-secret"
    );
    let raw = format!("{}?{}", request.url.path(), request.url.query().unwrap_or(""));
    assert!(!raw.contains(&owner_id));

    let (status, body) = request_json(
        &app,
        Method::GET,
        "/api/v1/capsules/build/catalog?locale=fr%20bad",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "invalid_catalog_locale");

    let (status, body) = request_json(
        &app,
        Method::GET,
        "/api/v1/capsules/build/catalog?category=bad%20category",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "invalid_catalog_category");

    let (status, body) = request_json(
        &app,
        Method::GET,
        "/api/v1/capsules/build/catalog?tag=bad%20tag",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "invalid_catalog_tag");
}
