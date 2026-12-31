mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::json;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[tokio::test]
async fn concurrent_command_retries_and_result_finalization_are_race_safe() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botraceowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Race Bot",
        BotKeys::generate(184),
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
    let body = json!({
        "bot_id": bot.bot_id,
        "ciphertext": b64(b"payload"),
        "request_id": "same-request",
        "action": "shake"
    });
    let responses = futures::future::join_all((0..8).map(|_| {
        request_json(
            &app,
            Method::POST,
            &invoke_uri,
            Some(&owner_token),
            Some(body.clone()),
        )
    }))
    .await;
    let mut command_ids = Vec::new();
    for (status, value) in responses {
        assert_eq!(status, StatusCode::CREATED, "{value}");
        command_ids.push(value["command_id"].as_str().unwrap().to_string());
    }
    assert!(command_ids.windows(2).all(|pair| pair[0] == pair[1]));
    let command_id = command_ids[0].clone();
    let command_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_commands WHERE bot_id = ? AND sender_user_id = ? AND request_id = 'same-request'",
    )
    .bind(&bot.bot_id)
    .bind(&_owner_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(command_count, 1);
    let invoked_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_events WHERE bot_id = ? AND event_type = 'bot.command_invoked'",
    )
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(invoked_events, 1);

    let result_uri = format!("/api/v1/bots/me/commands/{command_id}/result");
    let result_types = ["text", "markdown"];
    let responses = futures::future::join_all(result_types.iter().map(|result_type| {
        request_json(
            &app,
            Method::POST,
            &result_uri,
            Some(&bot.bot_token),
            Some(json!({
                "result_ciphertext": b64(result_type.as_bytes()),
                "result_type": result_type
            })),
        )
    }))
    .await;
    let successes: Vec<_> = responses
        .iter()
        .filter(|(status, _)| *status == StatusCode::OK)
        .collect();
    let conflicts: Vec<_> = responses
        .iter()
        .filter(|(status, _)| *status == StatusCode::CONFLICT)
        .collect();
    assert_eq!(successes.len(), 1, "{responses:?}");
    assert_eq!(conflicts.len(), 1, "{responses:?}");
    let (stored_type, stored_result): (String, Vec<u8>) =
        sqlx::query_as("SELECT result_type, result_ciphertext FROM bot_commands WHERE id = ?")
            .bind(&command_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    let winner_index = responses
        .iter()
        .position(|(status, _)| *status == StatusCode::OK)
        .unwrap();
    assert_eq!(stored_type, result_types[winner_index]);
    assert_eq!(stored_result, result_types[winner_index].as_bytes());
}
