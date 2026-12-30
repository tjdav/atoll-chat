mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::json;

#[tokio::test]
async fn bot_uploads_encrypted_attachment_and_posts_message_with_reference() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botattachowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Attachment Bot",
        BotKeys::generate(130),
        &["read_commands", "post_message", "post_attachment"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "post_message", "post_attachment"],
    )
    .await;

    let encrypted = bot_runtime::attachment::encrypt_attachment(
        b"hello encrypted attachment",
        "message",
        &room_id,
    )
    .unwrap();
    let upload_body = json!({
        "ciphertext": URL_SAFE_NO_PAD.encode(&encrypted.ciphertext),
        "claimed_id": encrypted.file_id,
        "plaintext_size": encrypted.padded_size,
        "encrypted_size": encrypted.encrypted_size,
        "chunk_size": bot_runtime::attachment::CHUNK_SIZE,
        "chunk_count": encrypted.chunk_count,
        "nonce_prefix": encrypted.nonce_prefix_b64(),
        "base_counter": encrypted.base_counter,
        "content_type": "image/png",
        "filename": "test.png"
    });
    let upload_uri = format!("/api/v1/bots/me/rooms/{room_id}/attachments");
    let (status, view) = request_json(
        &app,
        Method::POST,
        &upload_uri,
        Some(&bot.bot_token),
        Some(upload_body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{view}");
    assert_eq!(view["id"], encrypted.file_id);
    assert_eq!(view["room_id"], room_id);
    assert_eq!(view["uploader_id"], owner_id);
    assert_eq!(view["uploader_client_id"], bot.bot_id);
    assert_eq!(view["content_type"], "image/png");
    assert_eq!(view["padded_size"], 65656);
    assert_eq!(view["encrypted_size"], 65656);
    assert_eq!(view["plaintext_size"], 65536);
    assert_eq!(view["chunk_size"], 16384);
    assert_eq!(view["chunk_count"], 4);

    // Idempotent retry of the same ciphertext succeeds.
    let (status, again) = request_json(
        &app,
        Method::POST,
        &upload_uri,
        Some(&bot.bot_token),
        Some(upload_body),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{again}");
    assert_eq!(again["id"], encrypted.file_id);

    // Room members can download the stored ciphertext bytes.
    let (status, _download) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/attachments/{}", encrypted.file_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Post a signed bot message referencing the attachment id.
    let message_ct = b"opaque-bot-message-with-attachment";
    let signature = bot.keys.sign_message(&room_id, message_ct);
    let (status, posted) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-messages"),
        Some(&bot.bot_token),
        Some(json!({
            "ciphertext": URL_SAFE_NO_PAD.encode(message_ct),
            "signature": signature,
            "attachment_ids": [encrypted.file_id],
            "request_id": "attach-msg-1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{posted}");
    let message_id = posted["message_id"].as_str().unwrap().to_string();
    let stored: String =
        sqlx::query_scalar("SELECT attachment_ids_json FROM room_messages WHERE id = ?")
            .bind(&message_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(stored.contains(&encrypted.file_id), "{stored}");

    // Removing post_attachment capability denies uploads.
    let (status, patched) = request_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "scopes": ["read_commands", "post_message"] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{patched}");
    let encrypted2 =
        bot_runtime::attachment::encrypt_attachment(b"second attachment", "message", &room_id)
            .unwrap();
    let (status, denied) = request_json(
        &app,
        Method::POST,
        &upload_uri,
        Some(&bot.bot_token),
        Some(json!({
            "ciphertext": URL_SAFE_NO_PAD.encode(&encrypted2.ciphertext),
            "claimed_id": encrypted2.file_id,
            "plaintext_size": encrypted2.padded_size,
            "encrypted_size": encrypted2.encrypted_size,
            "chunk_size": bot_runtime::attachment::CHUNK_SIZE,
            "chunk_count": encrypted2.chunk_count,
            "nonce_prefix": encrypted2.nonce_prefix_b64(),
            "base_counter": encrypted2.base_counter,
            "content_type": "image/png"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");
}
