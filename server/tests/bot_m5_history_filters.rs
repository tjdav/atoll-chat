mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};

#[tokio::test]
async fn bot_history_supports_sender_type_content_and_cursor_filters() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "bothistoryowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "History Bot",
        BotKeys::generate(150),
        &["read_commands", "read_content", "read_history"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "read_content", "read_history"],
    )
    .await;

    for (id, sender_type, bot_id, seq, content_type) in [
        ("msg_user_1", "user", None, 1i64, "application"),
        ("msg_bot_2", "bot", Some(bot.bot_id.as_str()), 2i64, "application"),
        ("msg_user_3", "user", None, 3i64, "commit"),
    ] {
        sqlx::query(
            "INSERT INTO room_messages (id, room_id, sender_user_id, sender_client_id, sender_type, bot_id, epoch, seq, content_type, ciphertext, created_at) VALUES (?, ?, ?, 'client', ?, ?, 1, ?, ?, X'01', datetime('now', '+5 seconds'))",
        )
        .bind(id)
        .bind(&room_id)
        .bind(&owner_id)
        .bind(sender_type)
        .bind(bot_id)
        .bind(seq)
        .bind(content_type)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Deleted messages and edit rows must not appear in bot history.
    sqlx::query(
        "INSERT INTO room_messages (id, room_id, sender_user_id, sender_client_id, sender_type, epoch, seq, content_type, ciphertext, deleted_at, created_at) VALUES ('msg_deleted', ?, ?, 'client', 'user', 1, 4, 'application', X'01', CURRENT_TIMESTAMP, datetime('now', '+6 seconds'))",
    )
    .bind(&room_id)
    .bind(&owner_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO room_messages (id, room_id, sender_user_id, sender_client_id, sender_type, epoch, seq, content_type, ciphertext, edit_of, edit_sequence, created_at) VALUES ('msg_edit', ?, ?, 'client', 'user', 1, 0, 'application', X'01', 'msg_user_1', 1, datetime('now', '+7 seconds'))",
    )
    .bind(&room_id)
    .bind(&owner_id)
    .execute(&pool)
    .await
    .unwrap();

    let base = format!("/api/v1/bots/me/rooms/{room_id}/messages");
    let (status, all) = request_json(&app, Method::GET, &format!("{base}?limit=50"), Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{all}");
    let ids = |value: &Value| -> Vec<String> {
        value.as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(ids(&all), vec!["msg_user_1", "msg_user_3"]);

    let (status, users) = request_json(&app, Method::GET, &format!("{base}?sender_type=user"), Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{users}");
    assert_eq!(ids(&users), vec!["msg_user_1", "msg_user_3"]);

    let (status, from_bot) = request_json(&app, Method::GET, &format!("{base}?sender_id={}", bot.bot_id), Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{from_bot}");
    assert_eq!(ids(&from_bot), Vec::<String>::new());

    let (status, text_only) = request_json(&app, Method::GET, &format!("{base}?content_type=commit"), Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{text_only}");
    assert_eq!(ids(&text_only), vec!["msg_user_3"]);

    let (status, before) = request_json(&app, Method::GET, &format!("{base}?before=msg_bot_2"), Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{before}");
    assert_eq!(ids(&before), vec!["msg_user_1"]);

    let (status, after) = request_json(&app, Method::GET, &format!("{base}?after=msg_bot_2"), Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{after}");
    assert_eq!(ids(&after), vec!["msg_user_3"]);

    let (status, latest) = request_json(&app, Method::GET, &format!("{base}?limit=1"), Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK, "{latest}");
    assert_eq!(ids(&latest), vec!["msg_user_3"]);
}
