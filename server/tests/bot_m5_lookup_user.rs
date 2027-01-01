mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};

#[tokio::test]
async fn bot_lookup_user_returns_public_metadata_with_read_metadata_grant() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botlookupowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Lookup Bot",
        BotKeys::generate(160),
        &["read_commands", "read_metadata"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "read_metadata"],
    )
    .await;

    let user_lookup = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/users/{owner_id}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(user_lookup.0, StatusCode::OK, "{}", user_lookup.1);
    let user_meta = &user_lookup.1;
    assert_eq!(user_meta["userId"], owner_id);
    assert_eq!(user_meta["isBot"], false);
    assert!(user_meta["displayName"].is_null());
    assert!(user_meta["roles"]
        .as_array()
        .unwrap()
        .iter()
        .any(|role| role == "owner"));
    assert!(user_meta["identityPubkey"].as_str().is_some());

    let bot_lookup = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/users/{}", bot.bot_id),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(bot_lookup.0, StatusCode::OK, "{}", bot_lookup.1);
    let bot_meta = &bot_lookup.1;
    assert_eq!(bot_meta["userId"], bot.bot_id);
    assert_eq!(bot_meta["isBot"], true);
    assert_eq!(bot_meta["displayName"], "Lookup Bot");
    assert_eq!(bot_meta["handle"], bot.handle);
    assert!(bot_meta["identityPubkey"].as_str().is_some());

    let missing = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/users/usr_does_not_exist",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(missing.0, StatusCode::NOT_FOUND, "{}", missing.1);

    let (status, patched): (StatusCode, Value) = request_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "scopes": ["read_commands"] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{patched}");
    let denied = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/users/{owner_id}"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(denied.0, StatusCode::FORBIDDEN, "{}", denied.1);
}
