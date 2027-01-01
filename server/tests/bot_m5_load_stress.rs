mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::json;
use std::collections::HashMap;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[tokio::test]
async fn command_burst_and_concurrent_idempotent_retries_stay_consistent() {
    let (app, pool, _) = common::setup_test_app_with_custom_config(|cfg| {
        cfg.bot.bots_enabled = true;
        cfg.bot.capsules_enabled = true;
        cfg.bot.runtime_enrollment_token = Some("test-runtime-token".to_string());
        cfg.bot.max_events_per_minute = 300;
    })
    .await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botloadowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Load Bot",
        BotKeys::generate(190),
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

    let invoke_uri = format!("/api/v1/rooms/{room_id}/bot-commands");
    let bursts = 48usize;
    let body = |request_id: &str| {
        json!({
            "bot_id": bot.bot_id,
            "ciphertext": b64(b"load-payload"),
            "request_id": request_id,
            "action": "shake"
        })
    };
    let responses = futures::future::join_all((0..bursts).map(|index| {
        let request_id = format!("load-{index}");
        request_json(
            &app,
            Method::POST,
            &invoke_uri,
            Some(&owner_token),
            Some(body(&request_id)),
        )
    }))
    .await;
    let mut created_by_request: HashMap<String, String> = HashMap::new();
    for (index, (status, value)) in responses.into_iter().enumerate() {
        assert_eq!(status, StatusCode::CREATED, "request {index}: {value}");
        let request_id = format!("load-{index}");
        created_by_request.insert(request_id, value["command_id"].as_str().unwrap().to_string());
    }
    assert_eq!(created_by_request.len(), bursts);
    let unique_ids: std::collections::HashSet<_> = created_by_request.values().collect();
    assert_eq!(unique_ids.len(), bursts, "commands must be unique per request id");

    let stored_commands: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_commands WHERE bot_id = ? AND request_id LIKE 'load-%'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored_commands, bursts as i64);
    let invoked_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND event_type = 'bot.command_invoked'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(invoked_events, bursts as i64);

    // Replaying every request id concurrently is idempotent and creates no new work.
    let retries = futures::future::join_all((0..bursts).map(|index| {
        let request_id = format!("load-{index}");
        request_json(
            &app,
            Method::POST,
            &invoke_uri,
            Some(&owner_token),
            Some(body(&request_id)),
        )
    }))
    .await;
    for (index, (status, value)) in retries.into_iter().enumerate() {
        assert_eq!(status, StatusCode::CREATED, "retry {index}: {value}");
        let request_id = format!("load-{index}");
        assert_eq!(
            value["command_id"].as_str().unwrap(),
            created_by_request[&request_id],
            "retry {index} must return the original command id"
        );
    }
    let stored_after_retries: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_commands WHERE bot_id = ? AND request_id LIKE 'load-%'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored_after_retries, bursts as i64);
    let invoked_after_retries: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND event_type = 'bot.command_invoked'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(invoked_after_retries, bursts as i64);
}
