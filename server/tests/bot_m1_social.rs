mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::{json, Value};

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[tokio::test]
async fn bot_messages_reactions_history_publisher_keys_inbox_and_assets() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botsocialowner").await;
    let (other_id, other_token) = register_extra_user(&app, &pool, "botsocialother").await;
    let room_id = create_room(&app, &owner_token).await;
    sqlx::query("INSERT OR IGNORE INTO room_members (room_id, user_id, role) VALUES (?, ?, 'member')")
        .bind(&room_id)
        .bind(&other_id)
        .execute(&pool)
        .await
        .unwrap();

    let keys = BotKeys::generate(50);
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Social Bot",
        keys,
        FULL_CAPABILITIES,
        json!([
            {"key":"greeting","type":"text","scope":"user","secret":false}
        ]),
    )
    .await;
    grant_all(&app, &owner_token, &room_id, &bot.capsule_id, FULL_CAPABILITIES).await;

    // Member-tier bots appear in the member list after human members.
    let (status, members) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/members?limit=50"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{members}");
    let bot_member = members["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["type"] == "bot")
        .expect("member-tier bot in member list");
    assert_eq!(bot_member["bot_id"], bot.bot_id);
    assert_eq!(bot_member["display_name"], "Social Bot");
    assert_eq!(bot_member["role"], "bot");

    // Sign and post a bot message.
    let ct = b"opaque-bot-message";
    let signature = bot.keys.sign_message(&room_id, ct);
    let (status, posted) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-messages"),
        Some(&bot.bot_token),
        Some(json!({
            "ciphertext": b64(ct),
            "signature": signature,
            "request_id": "request-1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{posted}");
    let message_id = posted["message_id"].as_str().unwrap().to_string();
    // Idempotent request id.
    let (status, posted_dup) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-messages"),
        Some(&bot.bot_token),
        Some(json!({
            "ciphertext": b64(ct),
            "signature": signature,
            "request_id": "request-1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(posted_dup["message_id"], message_id);
    // Tampered signature rejected.
    let (status, bad) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-messages"),
        Some(&bot.bot_token),
        Some(json!({
            "ciphertext": b64(b"other"),
            "signature": signature
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{bad}");

    // Existing user message thread includes bot author metadata.
    let (status, thread) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/messages"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{thread}");
    let msgs = thread["messages"].as_array().unwrap();
    let bot_msg = msgs.iter().find(|m| m["id"] == message_id).expect("bot msg in thread");
    assert_eq!(bot_msg["sender_type"], "bot");
    assert_eq!(bot_msg["sender_id"], bot.bot_id);
    assert_eq!(bot_msg["bot_id"], bot.bot_id);
    assert_eq!(bot_msg["ciphertext"], b64(ct));
    assert_eq!(bot_msg["bot_key_leaf_index"], 1);
    assert_eq!(bot_msg["bot_signature"], signature);

    // Grant-time history filter: message before grant excluded, after included.
    let old_id = "old-pre-grant-message";
    sqlx::query(
        "INSERT INTO room_messages (id, room_id, sender_user_id, sender_client_id, epoch, seq, content_type, ciphertext, created_at) VALUES (?, ?, ?, 'client_old', 0, 99, 'application', ?, datetime('now', '-1 hour'))",
    )
    .bind(old_id)
    .bind(&room_id)
    .bind(&owner_id)
    .bind(b"old-ciphertext".as_slice())
    .execute(&pool)
    .await
    .unwrap();
    let user_after_id = "after-grant-user-message";
    sqlx::query(
        "INSERT INTO room_messages (id, room_id, sender_user_id, sender_client_id, epoch, seq, content_type, ciphertext, created_at) VALUES (?, ?, ?, 'client_owner', 0, 100, 'application', ?, datetime('now', '+1 minute'))",
    )
    .bind(user_after_id)
    .bind(&room_id)
    .bind(&owner_id)
    .bind(b"user-ciphertext".as_slice())
    .execute(&pool)
    .await
    .unwrap();
    let (status, history) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/messages"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{history}");
    let history_arr = history.as_array().unwrap();
    assert!(history_arr.iter().any(|m| m["id"] == user_after_id), "history={history}");
    assert!(
        !history_arr.iter().any(|m| m["id"] == message_id),
        "self-authored bot message must be excluded: {history}"
    );
    assert!(!history_arr.iter().any(|m| m["id"] == old_id));

    // Publisher keys published by user and read by both user and bot.
    let (status, key_resp) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/publisher-keys"),
        Some(&owner_token),
        Some(json!({
            "epoch": 0,
            "public_key": b64(&[9u8; 32]),
            "signature": "sig",
            "kt_leaf_index": 1
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{key_resp}");
    let (status, listed) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/rooms/{room_id}/publisher-keys?epoch=0"),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["keys"].as_array().unwrap().len(), 1);
    let (status, bot_listed) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/me/rooms/{room_id}/publisher-keys?epoch=0"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bot_listed["keys"][0]["public_key"], b64(&[9u8; 32]));

    // Reactions (signed add/remove).
    let reaction_sig = bot
        .keys
        .sign(format!("atoll-bot-reaction-add-v1\0{room_id}\0{message_id}\0👍").as_bytes());
    let (status, reaction) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-messages/{message_id}/reactions"),
        Some(&bot.bot_token),
        Some(json!({ "reaction": "👍", "signature": reaction_sig })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{reaction}");
    let remove_sig = bot
        .keys
        .sign(format!("atoll-bot-reaction-remove-v1\0{room_id}\0{message_id}\0👍").as_bytes());
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_id}/bot-messages/{message_id}/reactions"),
        Some(&bot.bot_token),
        Some(json!({ "reaction": "👍", "signature": remove_sig })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // Edit and delete own bot message (signed).
    let new_ct = b"edited-opaque-message";
    let mut edit_bytes = format!("atoll-bot-edit-v1\0{room_id}\0{message_id}\0").into_bytes();
    edit_bytes.extend_from_slice(new_ct);
    let edit_sig = bot.keys.sign(&edit_bytes);
    let (status, edited) = request_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/rooms/{room_id}/bot-messages/{message_id}"),
        Some(&bot.bot_token),
        Some(json!({ "ciphertext": b64(new_ct), "signature": edit_sig })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{edited}");
    let delete_sig = bot
        .keys
        .sign(format!("atoll-bot-delete-v1\0{room_id}\0{message_id}\0").as_bytes());
    let (status, deleted_resp) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_id}/bot-messages/{message_id}"),
        Some(&bot.bot_token),
        Some(json!({ "signature": delete_sig })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{deleted_resp}");

    // Bot -> owner local message and inbox ack.
    let dm_ct = b"owner-local-message";
    let dm_sig = bot.keys.sign(
        [
            format!("atoll-bot-user-message-v1\0{owner_id}\0local_message\0").as_bytes(),
            dm_ct.as_slice(),
        ]
        .concat()
        .as_slice(),
    );
    let (status, sent) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/messages",
        Some(&bot.bot_token),
        Some(json!({
            "target": "owner",
            "kind": "local_message",
            "ciphertext": b64(dm_ct),
            "signature": dm_sig,
            "reply_to": "msg-parent-1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{sent}");
    let message_inbox_id = sent["id"].as_str().unwrap().to_string();
    let (status, threads) = request_json(
        &app,
        Method::GET,
        "/api/v1/users/me/bot-inbox",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{threads}");
    assert_eq!(threads["threads"][0]["botId"], bot.bot_id);
    let (status, inbox) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/bot-inbox/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(inbox.as_array().unwrap()[0]["ciphertext"], b64(dm_ct));
    assert_eq!(inbox.as_array().unwrap()[0]["reply_to"], "msg-parent-1");
    let (status, acked) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/users/me/bot-inbox/{}/ack", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "message_ids": [message_inbox_id] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(acked["acknowledged"], 1);

    // Bot-initiated DM requires recipient opt-in; defaults are off.
    let (status, default_pref) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/bots/{}/preferences", bot.bot_id),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{default_pref}");
    assert_eq!(default_pref["allowDirectMessages"], false);
    assert_eq!(default_pref["blocked"], false);
    assert_eq!(default_pref["muted"], false);
    let dm2_ct = b"other-dm";
    let dm2_sig = bot.keys.sign(
        [
            format!("atoll-bot-user-message-v1\0{other_id}\0direct_message\0").as_bytes(),
            dm2_ct.as_slice(),
        ]
        .concat()
        .as_slice(),
    );
    let (status, denied) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/messages",
        Some(&bot.bot_token),
        Some(json!({
            "target": "user",
            "recipient_user_id": other_id,
            "kind": "direct_message",
            "ciphertext": b64(dm2_ct),
            "signature": dm2_sig
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");
    assert_eq!(denied["error"], "direct_messages_not_opted_in");
    // Blocking revokes consent and sends a distinct error.
    let (status, blocked_pref) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/users/me/bots/{}/preferences", bot.bot_id),
        Some(&other_token),
        Some(json!({ "allow_direct_messages": true, "blocked": true })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{blocked_pref}");
    assert_eq!(blocked_pref["allowDirectMessages"], false);
    assert_eq!(blocked_pref["blocked"], true);
    let (status, blocked_send) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/messages",
        Some(&bot.bot_token),
        Some(json!({
            "target": "user",
            "recipient_user_id": other_id,
            "kind": "direct_message",
            "ciphertext": b64(dm2_ct),
            "signature": dm2_sig
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{blocked_send}");
    assert_eq!(blocked_send["error"], "bot_blocked");
    let (status, pref) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/users/me/bots/{}/preferences", bot.bot_id),
        Some(&other_token),
        Some(json!({ "allow_direct_messages": true, "blocked": false })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{pref}");
    let (status, loaded_pref) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/bots/{}/preferences", bot.bot_id),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{loaded_pref}");
    assert_eq!(loaded_pref["allowDirectMessages"], true);
    let (status, allowed) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/messages",
        Some(&bot.bot_token),
        Some(json!({
            "target": "user",
            "recipient_user_id": other_id,
            "kind": "direct_message",
            "ciphertext": b64(dm2_ct),
            "signature": dm2_sig
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{allowed}");

    // Assets: upload, fetch, bind slot, list, rewrap, opaque blob.
    let asset_ct = b"encrypted-asset-blob";
    let (status, asset) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/assets", bot.capsule_id),
        Some(&owner_token),
        Some(json!({
            "scope_kind": "room",
            "scope_key": room_id,
            "mime_type": "image/png",
            "size_bytes": 12,
            "ciphertext": b64(asset_ct),
            "key_wraps": [{
                "recipient_kind": "room-epoch",
                "recipient_id": room_id,
                "epoch": 0,
                "wrapped_key": "wrap-epoch-0"
            }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{asset}");
    let asset_id = asset["id"].as_str().unwrap().to_string();
    let stored: Vec<u8> = sqlx::query_scalar("SELECT ciphertext FROM bot_assets WHERE id = ?")
        .bind(&asset_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, asset_ct);
    let (status, fetched) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/capsules/{}/assets/{asset_id}", bot.capsule_id),
        Some(&other_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{fetched}");
    assert_eq!(fetched["ciphertext"], b64(asset_ct));
    let (status, bound) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/capsules/{}/versions/1.0.0/assets/slot.cover", bot.capsule_id),
        Some(&owner_token),
        Some(json!({
            "scope_kind": "room",
            "scope_key": room_id,
            "asset_id": asset_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{bound}");
    let (status, bindings) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/capsules/{}/versions/1.0.0/assets", bot.capsule_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{bindings}");
    assert_eq!(bindings.as_array().unwrap().len(), 1);
    let (status, rewrap) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/assets/{asset_id}/wraps", bot.capsule_id),
        Some(&other_token),
        Some(json!({
            "recipient_kind": "room-epoch",
            "recipient_id": room_id,
            "epoch": 1,
            "wrapped_key": "wrap-epoch-1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rewrap}");
    let wrap_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_asset_key_wraps WHERE asset_id = ?")
        .bind(&asset_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(wrap_count, 2);
    let _: Value = Value::Null;
}
