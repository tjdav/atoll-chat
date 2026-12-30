mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};

#[tokio::test]
async fn runtime_failures_are_durable_auto_suspend_and_owner_can_resume() {
    let (app, pool, _) = common::setup_test_app_with_custom_config(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.auto_suspend_failure_threshold = 2;
        cfg.bot.max_asset_bytes = 1_000_000;
        cfg.bot.max_state_bytes_per_bot = 100_000;
        cfg.bot.max_state_keys_per_bot = 100;
        cfg.bot.max_timers_per_bot = 20;
    })
    .await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botfailowner").await;
    let (_other_id, other_token) = register_extra_user(&app, &pool, "botfailother").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Failure Bot",
        BotKeys::generate(110),
        &["read_commands"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands"],
    )
    .await;

    // Threshold is advertised.
    let (status, caps) = request_json(&app, Method::GET, "/api/v1/capabilities", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(caps["bot_limits"]["auto_suspend_failure_threshold"], 2);

    // A failure is persisted and increments consecutive failures.
    let (status, first) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/events/outcome",
        Some(&bot.bot_token),
        Some(json!({
            "event_id": "evt_fail_1",
            "event_seq": 1,
            "outcome": "failed",
            "attempts": 1,
            "error_code": "execution_error",
            "message": "primitive failed"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["consecutiveFailures"], 1);
    assert_eq!(first["autoSuspended"], false);
    assert_eq!(first["status"], "retrying");

    // Successful processing resets the consecutive-failure counter.
    let (status, processed) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/events/outcome",
        Some(&bot.bot_token),
        Some(json!({
            "event_id": "evt_ok_1",
            "event_seq": 2,
            "outcome": "processed"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{processed}");
    assert_eq!(processed["consecutiveFailures"], 0);

    // Two consecutive dead letters reach the threshold and auto-suspend.
    let (status, dead1) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/events/outcome",
        Some(&bot.bot_token),
        Some(json!({
            "event_id": "evt_dead_1",
            "event_seq": 3,
            "outcome": "dead_letter",
            "attempts": 3,
            "error_code": "execution_error",
            "message": "retry exhausted"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{dead1}");
    assert_eq!(dead1["consecutiveFailures"], 1);
    assert_eq!(dead1["autoSuspended"], false);
    assert_eq!(dead1["status"], "dead_letter");

    let (status, dead2) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/events/outcome",
        Some(&bot.bot_token),
        Some(json!({
            "event_id": "evt_dead_2",
            "event_seq": 4,
            "outcome": "dead_letter",
            "attempts": 3,
            "error_code": "execution_error",
            "message": "retry exhausted"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{dead2}");
    assert_eq!(dead2["consecutiveFailures"], 2);
    assert_eq!(dead2["autoSuspended"], true);
    assert_eq!(dead2["botStatus"], "suspended");

    // Suspended bot API is blocked.
    let (status, blocked) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{blocked}");
    assert_eq!(blocked["error"], "bot_suspended");

    // Owner health and activity expose durable failure metadata without secrets.
    let (status, health) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/health", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{health}");
    assert_eq!(health["status"], "suspended");
    assert_eq!(health["consecutiveFailures"], 2);
    assert_eq!(health["deadLetterCount"], 2);
    assert!(!health["lastFailureAt"].is_null());

    let (status, activity) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/activity", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{activity}");
    let kinds: Vec<String> = activity["activity"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|a| a["kind"].as_str().map(str::to_string))
        .collect();
    assert!(kinds.iter().any(|k| k == "error"), "{kinds:?}");
    assert!(kinds.iter().any(|k| k == "dead_letter"), "{kinds:?}");
    assert!(kinds.iter().any(|k| k == "auto_suspend"), "{kinds:?}");

    // Owner notification hint is persisted for sync.
    let notification: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_sync_events WHERE user_id = ? AND event_type = 'bot.auto_suspended'",
    )
    .bind(&owner_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(notification, 1);

    // Non-owner cannot resume; owner can resume and clears consecutive failures.
    let (status, denied) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/resume", bot.bot_id),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    let (status, resumed) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/resume", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{resumed}");
    assert_eq!(resumed["status"], "active");

    let (status, health) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/health", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{health}");
    assert_eq!(health["status"], "active");
    assert_eq!(health["consecutiveFailures"], 0);
    assert_eq!(health["deadLetterCount"], 2);

    let (status, me) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{me}");

    // Invalid outcome requests are rejected.
    let (status, bad) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/events/outcome",
        Some(&bot.bot_token),
        Some(json!({ "event_id": "", "outcome": "weird" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    let _: Value = Value::Null;
}
