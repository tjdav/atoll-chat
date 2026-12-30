mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::Value;
use tower::ServiceExt;

#[tokio::test]
async fn capabilities_advertise_bot_flags_and_limits() {
    let (app, _pool) = common::setup_test_app().await;
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/capabilities")
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = serde_json::from_slice(
        &axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap(),
    )
    .unwrap();

    assert_eq!(body["bots_enabled"], false);
    assert_eq!(body["capsules_enabled"], false);
    assert_eq!(body["engine_available"], false);
    assert_eq!(body["llm_proxy_enabled"], false);
    assert_eq!(body["operator_queue_enabled"], false);
    assert_eq!(body["webhooks_enabled"], false);

    let limits = &body["bot_limits"];
    assert_eq!(limits["max_capsules_per_user"], 100);
    assert_eq!(limits["max_bots_per_room"], 25);
    assert_eq!(limits["max_bots_per_user"], 100);
    assert_eq!(limits["max_state_bytes_per_bot"], 10 * 1024 * 1024);
    assert_eq!(limits["max_state_keys_per_bot"], 10_000);
    assert_eq!(limits["max_timers_per_bot"], 100);
    assert_eq!(limits["max_manifest_bytes"], 262_144);
    assert_eq!(limits["max_ui_source_bytes"], 262_144);
    assert_eq!(limits["max_asset_bytes"], 52_428_800);
    assert_eq!(limits["max_command_payload_bytes"], 65_536);
    assert_eq!(limits["max_events_per_minute"], 600);
    assert_eq!(limits["max_webhooks_per_minute"], 120);
    assert_eq!(limits["auto_suspend_failure_threshold"], 5);
    assert_eq!(limits["llm_daily_budget_units"], 100_000);
    assert_eq!(limits["event_log_retention_days"], 30);
    assert_eq!(limits["command_ttl_hours"], 24);
    assert_eq!(limits["state_revoke_grace_days"], 30);
}

#[tokio::test]
async fn capabilities_reflect_bot_config_flags() {
    let (app, _pool, _) = common::setup_test_app_with_custom_config(|cfg| {
        cfg.bot = server::bot_config::BotConfig {
            bots_enabled: true,
            capsules_enabled: true,
            engine_available: true,
            llm_proxy_enabled: true,
            operator_queue_enabled: true,
            webhooks_enabled: true,
            max_bots_per_room: 7,
            ..server::bot_config::BotConfig::default()
        };
    })
    .await;
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/capabilities")
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = serde_json::from_slice(
        &axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap(),
    )
    .unwrap();
    assert_eq!(body["bots_enabled"], true);
    assert_eq!(body["capsules_enabled"], true);
    assert_eq!(body["engine_available"], true);
    assert_eq!(body["llm_proxy_enabled"], true);
    assert_eq!(body["operator_queue_enabled"], true);
    assert_eq!(body["webhooks_enabled"], true);
    assert_eq!(body["bot_limits"]["max_bots_per_room"], 7);
}
