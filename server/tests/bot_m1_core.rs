mod common;

use axum::http::{Method, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use serde_json::{json, Value};

#[tokio::test]
async fn bot_provision_grant_command_events_and_result_flow() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botownercore").await;
    let room_id = create_room(&app, &owner_token).await;

    let keys = BotKeys::generate(1);
    let settings = json!([
        {"key":"greeting","type":"text","scope":"user","secret":false},
        {"key":"api_token","type":"text","scope":"bot","secret":true}
    ]);
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Magic Core",
        keys,
        FULL_CAPABILITIES,
        settings.clone(),
    )
    .await;
    let grant = grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "manage_state", "manage_surfaces", "manage_schedules"],
    )
    .await;
    assert_eq!(grant["status"], "active");
    assert_eq!(grant["scopes"], json!(["manage_schedules", "manage_state", "manage_surfaces", "read_commands"]));

    // Invoke a command with opaque ciphertext.
    let ciphertext = URL_SAFE_NO_PAD.encode(b"encrypted-command-payload");
    let (status, cmd) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands"),
        Some(&owner_token),
        Some(json!({
            "bot_id": bot.bot_id,
            "ciphertext": ciphertext,
            "request_id": "req-core-1",
            "action": "shake",
            "origin": {"capsule_id": bot.capsule_id, "capsule_version": "1.0.0", "surface_id": "main", "action": "shake"},
            "locale": "en-US",
            "timezone": "UTC"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "invoke failed: {cmd}");
    let command_id = cmd["command_id"].as_str().unwrap().to_string();
    assert_eq!(cmd["state"], "queued");
    assert!(cmd.get("ciphertext").is_none());

    // Undeclared action is rejected by server-side declaration validation.
    let (status, bad_action) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands"),
        Some(&owner_token),
        Some(json!({
            "bot_id": bot.bot_id,
            "ciphertext": ciphertext,
            "request_id": "req-undeclared",
            "action": "not-declared"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad_action}");

    // Duplicate request_id is idempotent.
    let (status, dup) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bot-commands"),
        Some(&owner_token),
        Some(json!({
            "bot_id": bot.bot_id,
            "ciphertext": ciphertext,
            "request_id": "req-core-1",
            "action": "shake"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(dup["command_id"], command_id);

    // Bot reads durable signed event log.
    let (status, events_resp) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/events?since_seq=0",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{events_resp}");
    let events = events_resp["events"].as_array().unwrap();
    assert!(events.len() >= 1);
    let invoked = events
        .iter()
        .find(|e| e["type"] == "bot.command_invoked")
        .expect("command event");
    assert_eq!(invoked["botId"], bot.bot_id);
    assert_eq!(invoked["context"]["actor"]["id"], owner_id);
    assert_eq!(invoked["context"]["origin"]["surfaceId"], "main");
    assert_eq!(invoked["payload"]["commandId"], command_id);

    // Verify envelope signature against the capabilities signer key.
    let (_, caps) = request_json(&app, Method::GET, "/api/v1/capabilities", None, None).await;
    let pubkey = caps["bot_server_signing_key"].as_str().unwrap();
    let envelope: bot_proto::signing::SignedEventEnvelope =
        serde_json::from_value(invoked.clone()).unwrap();
    bot_proto::signing::verify_envelope(&envelope, pubkey).expect("valid server signature");

    let seq = invoked["seq"].as_i64().unwrap();
    let (status, acked) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/events/ack",
        Some(&bot.bot_token),
        Some(json!({ "seq": seq })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(acked["acked_seq"], seq);

    // Bot acks command and submits encrypted result to user.
    let (status, acked_cmd) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/commands/{command_id}/ack"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{acked_cmd}");
    assert_eq!(acked_cmd["state"], "acked");

    let result_ct = URL_SAFE_NO_PAD.encode(b"encrypted-result");
    let (status, result_resp) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/commands/{command_id}/result"),
        Some(&bot.bot_token),
        Some(json!({
            "result_ciphertext": result_ct,
            "result_type": "text"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result_resp}");
    assert_eq!(result_resp["state"], "completed");

    // Result submission is idempotent.
    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/commands/{command_id}/result"),
        Some(&bot.bot_token),
        Some(json!({ "result_ciphertext": result_ct, "result_type": "text" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Invoker fetches durable result, acks it, and sync includes bot updates.
    let (status, fetched) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/users/me/commands/{command_id}"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{fetched}");
    assert_eq!(fetched["state"], "completed");
    assert_eq!(fetched["result_ciphertext"], result_ct);
    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/users/me/commands/{command_id}/ack"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, sync) = request_json(
        &app,
        Method::GET,
        "/api/v1/users/me/sync?since_seq=0",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let updates = sync["bot_updates"].as_array().unwrap();
    assert!(updates.iter().any(|u| u["event_type"] == "bot.command_result"));

    // Opacity: database stores only decoded ciphertext bytes, never plaintext.
    let stored: Vec<u8> = sqlx::query_scalar("SELECT ciphertext FROM bot_commands WHERE id = ?")
        .bind(&command_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, b"encrypted-command-payload");
    let stored_result: Vec<u8> = sqlx::query_scalar(
        "SELECT result_ciphertext FROM bot_commands WHERE id = ?",
    )
    .bind(&command_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored_result, b"encrypted-result");

    // Runtime assignments endpoint sees the bot.
    let (status, assignments) = request_json(
        &app,
        Method::GET,
        "/api/v1/runtime/assignments",
        Some(&runtime_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(assignments["assignments"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["bot_id"] == bot.bot_id));

    // Bot profile advertises declarations and effective grants.
    let (status, me) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["bot_id"], bot.bot_id);
    assert_eq!(me["grants"][0]["scopes"], json!(["manage_schedules", "manage_state", "manage_surfaces", "read_commands"]));
    let _ = (owner_id, Value::Null);
}
