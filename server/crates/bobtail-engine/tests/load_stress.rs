use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use bobtail_engine::config::EngineConfig;
use bobtail_engine::ui::DeterministicReviewer;
use bobtail_engine::router_with_reviewer;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

async fn call(app: &axum::Router, uri: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(Method::POST)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_match_and_compose_burst_is_deterministic() {
    let app = router_with_reviewer(
        EngineConfig::test_default(),
        Arc::new(DeterministicReviewer),
    );
    let cases: &[(&str, &str)] = &[
        ("magic 8 ball", "magic-8-ball"),
        ("start a poll", "poll"),
        ("daily joke", "daily-joke"),
        ("translate this message", "translate-command"),
        ("set the room topic", "room-topic"),
        ("start a todo list", "todo-list"),
        ("daily headline", "daily-headline"),
        ("send feedback", "feedback-operator"),
    ];
    let workers = 16usize;
    let per_worker = 25usize;
    let mut set = tokio::task::JoinSet::new();
    for worker in 0..workers {
        let app = app.clone();
        set.spawn(async move {
            for offset in 0..per_worker {
                let (intent, expected_recipe) = cases[(worker + offset) % cases.len()];
                if (worker + offset) % 4 == 0 {
                    let (status, result) = call(
                        &app,
                        "/v1/compose",
                        json!({"intent": intent, "locale": "en-US"}),
                    )
                    .await;
                    assert_eq!(status, StatusCode::OK, "compose {intent}: {result}");
                    assert_eq!(result["kind"], "composition", "compose {intent}: {result}");
                    assert_eq!(result["recipeId"], expected_recipe, "compose {intent}: {result}");
                } else {
                    let (status, result) = call(
                        &app,
                        "/v1/match",
                        json!({"intent": intent, "locale": "en-US"}),
                    )
                    .await;
                    assert_eq!(status, StatusCode::OK, "match {intent}: {result}");
                    assert_eq!(result["kind"], "match", "match {intent}: {result}");
                    assert_eq!(result["recipeId"], expected_recipe, "match {intent}: {result}");
                }
            }
        });
    }
    let mut completed = 0usize;
    while let Some(result) = set.join_next().await {
        result.expect("load worker panicked");
        completed += 1;
    }
    assert_eq!(completed, workers);
    assert_eq!(completed * per_worker, 400);
}
