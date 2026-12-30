mod common;

use axum::http::{Method, StatusCode};
use common::bot_helpers::*;
use serde_json::{json, Value};

#[tokio::test]
async fn public_bot_metadata_respects_owner_operator_and_room_grant_access() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botpublicowner").await;
    let (other_id, other_token) = register_extra_user(&app, &pool, "botpublicother").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Public Metadata Bot",
        BotKeys::generate(160),
        &["read_commands", "manage_state"],
        json!([{"key":"greeting","type":"text","scope":"user","secret":false}]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "manage_state"],
    )
    .await;

    let uri = format!("/api/v1/bots/{}", bot.bot_id);
    let (status, meta) = request_json(&app, Method::GET, &uri, Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{meta}");
    assert_eq!(meta["botId"], bot.bot_id);
    assert_eq!(meta["capsuleId"], bot.capsule_id);
    assert_eq!(meta["displayName"], "Public Metadata Bot");
    assert_eq!(meta["handle"], bot.handle);
    assert_eq!(meta["activeVersion"], "1.0.0");
    assert_eq!(meta["commands"][0]["name"], "shake");
    assert_eq!(meta["settings"][0]["key"], "greeting");
    assert_eq!(meta["capabilities"], json!(["read_commands", "manage_state"]));
    assert_eq!(meta["keyBundle"]["botCommandPubkey"], bot.keys.command_pub);
    assert!(meta.get("encrypted").is_none());
    assert!(meta.get("encrypted_bot_bundle_json").is_none());
    assert!(meta.get("owner_user_id").is_none());

    // Unrelated user has no access.
    let (status, denied) = request_json(&app, Method::GET, &uri, Some(&other_token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");

    // Operators can read metadata without room membership.
    let (status, bound) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/operators", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "user_id": other_id })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{bound}");
    let (status, operator_meta) =
        request_json(&app, Method::GET, &uri, Some(&other_token), None).await;
    assert_eq!(status, StatusCode::OK, "{operator_meta}");

    // Room members with an active grant can read metadata too.
    let (owner_id_unused, _) = (owner_id, ());
    let _ = owner_id_unused;
    sqlx::query("INSERT OR IGNORE INTO room_members (room_id, user_id, role) VALUES (?, ?, 'member')")
        .bind(&room_id)
        .bind(&other_id)
        .execute(&pool)
        .await
        .unwrap();
    let (status, member_meta) =
        request_json(&app, Method::GET, &uri, Some(&other_token), None).await;
    assert_eq!(status, StatusCode::OK, "{member_meta}");

    let (status, missing) = request_json(&app, Method::GET, "/api/v1/bots/missing_bot", Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");
    let _: Value = Value::Null;
}
