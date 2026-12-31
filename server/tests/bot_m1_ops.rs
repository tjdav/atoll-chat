mod common;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use common::bot_helpers::*;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use tower::ServiceExt;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[tokio::test]
async fn operators_webhooks_and_grant_upgrade_reapproval() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botopsowner").await;
    let (operator_id, operator_token) = register_extra_user(&app, &pool, "botopsoperator").await;
    let room_id = create_room(&app, &owner_token).await;

    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Ops Bot",
        BotKeys::generate(70),
        &["read_commands", "use_operator_queue", "receive_webhooks", "manage_state"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "use_operator_queue", "receive_webhooks", "manage_state"],
    )
    .await;

    // Bind/list/unbind operators (owner only).
    let (status, bound) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/operators", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "user_id": operator_id })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{bound}");
    let (status, forbidden) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/operators", bot.bot_id),
        Some(&operator_token),
        Some(json!({ "user_id": owner_id.clone() })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{forbidden}");
    let (status, ops) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/operators", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ops.as_array().unwrap().len(), 1);

    let (status, operator_bots) = request_json(
        &app,
        Method::GET,
        "/api/v1/users/me/operator-bots",
        Some(&operator_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{operator_bots}");
    let listed = operator_bots.as_array().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["bot_id"], bot.bot_id);
    assert_eq!(listed[0]["handle"], bot.handle);
    assert_eq!(listed[0]["display_name"], "Ops Bot");
    let (status, owner_operator_bots) = request_json(
        &app,
        Method::GET,
        "/api/v1/users/me/operator-bots",
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{owner_operator_bots}");
    assert_eq!(owner_operator_bots.as_array().unwrap().len(), 0);

    // Enqueue with operator payload wrap.
    let (status, entry) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/operator-queue",
        Some(&bot.bot_token),
        Some(json!({
            "room_id": room_id,
            "requester_user_id": owner_id.clone(),
            "request_id": "q-1",
            "timeout_policy": "never",
            "payload_wraps": [{
                "operator_user_id": operator_id,
                "envelope": { "alg": "x25519-hkdf-sha256-aes256gcm", "ciphertext": "wrap" }
            }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{entry}");
    assert_eq!(entry["status"], "pending");
    assert_eq!(entry["requester_user_id"], owner_id);

    let (status, queue) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/operator-queue?status=pending", bot.bot_id),
        Some(&operator_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{queue}");
    assert_eq!(queue.as_array().unwrap().len(), 1);
    assert_eq!(queue[0]["requester_user_id"], owner_id);
    assert_eq!(queue[0]["payload_wraps"], json!([]));
    assert_eq!(queue[0]["operator_wrap"]["envelope"]["ciphertext"], "wrap");

    let (status, detail) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/operator-queue/q-1", bot.bot_id),
        Some(&operator_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(detail["operator_wrap"]["envelope"]["ciphertext"], "wrap");

    let (status, answered) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/operator-queue/q-1/respond", bot.bot_id),
        Some(&operator_token),
        Some(json!({ "response_ciphertext": b64(b"operator-response"), "note": "done" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{answered}");
    assert_eq!(answered["status"], "answered");
    assert_eq!(answered["responded_by"], operator_id);
    let (status, conflict) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/operator-queue/q-1/respond", bot.bot_id),
        Some(&operator_token),
        Some(json!({ "response_ciphertext": b64(b"second") })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflict}");

    // Timeout policy expiry emits event.
    let (status, entry2) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/operator-queue",
        Some(&bot.bot_token),
        Some(json!({
            "room_id": room_id,
            "request_id": "q-timeout",
            "timeout_policy": 60,
            "payload_wraps": [{
                "operator_user_id": operator_id,
                "envelope": { "ciphertext": "wrap2" }
            }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{entry2}");
    sqlx::query("UPDATE bot_operator_queue SET expires_at = datetime('now', '-1 second') WHERE request_id = 'q-timeout'")
        .execute(&pool)
        .await
        .unwrap();
    let (status, gone) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/{}/operator-queue/q-timeout/respond", bot.bot_id),
        Some(&operator_token),
        Some(json!({ "response_ciphertext": b64(b"late") })),
    )
    .await;
    assert_eq!(status, StatusCode::GONE, "{gone}");
    let status_in_db: String = sqlx::query_scalar(
        "SELECT status FROM bot_operator_queue WHERE request_id = 'q-timeout'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(status_in_db, "expired");
    let (status, events) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/events?since_seq=0",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let event_types: Vec<String> = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["type"].as_str().unwrap().to_string())
        .collect();
    assert!(event_types.contains(&"bot.operator_response".to_string()));
    assert!(event_types.contains(&"operator.queue.expired".to_string()));

    // Webhook provision, HMAC ingress, replay rejection, rotate secret.
    let (status, hook) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/webhooks",
        Some(&bot.bot_token),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{hook}");
    let hook_id = hook["hook_id"].as_str().unwrap().to_string();
    let secret = hook["secret"].as_str().unwrap().to_string();
    let (status, listed_hooks) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/webhooks",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(listed_hooks[0].get("secret").is_none());
    assert_eq!(listed_hooks[0]["secret_configured"], true);

    let body = b"{\"event\":\"ping\"}";
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(body);
    let sig = hex::encode(mac.finalize().into_bytes());
    let req = Request::builder()
        .method(Method::POST)
        .uri(format!("/api/v1/webhooks/bot/{hook_id}?room_id={room_id}"))
        .header("x-atoll-webhook-request-id", "wh-req-1")
        .header("x-atoll-webhook-signature", format!("sha256={sig}"))
        .body(Body::from(body.to_vec()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::ACCEPTED);
    // Replay same request id rejected.
    let req2 = Request::builder()
        .method(Method::POST)
        .uri(format!("/api/v1/webhooks/bot/{hook_id}?room_id={room_id}"))
        .header("x-atoll-webhook-request-id", "wh-req-1")
        .header("x-atoll-webhook-signature", format!("sha256={sig}"))
        .body(Body::from(body.to_vec()))
        .unwrap();
    let resp2 = app.clone().oneshot(req2).await.unwrap();
    assert_eq!(resp2.status(), StatusCode::CONFLICT);
    // Bad signature rejected.
    let req3 = Request::builder()
        .method(Method::POST)
        .uri(format!("/api/v1/webhooks/bot/{hook_id}?room_id={room_id}"))
        .header("x-atoll-webhook-request-id", "wh-req-2")
        .header("x-atoll-webhook-signature", "sha256=deadbeef")
        .body(Body::from(body.to_vec()))
        .unwrap();
    let resp3 = app.clone().oneshot(req3).await.unwrap();
    assert_eq!(resp3.status(), StatusCode::UNAUTHORIZED);
    let (status, rotated) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/bots/me/webhooks/{hook_id}/rotate-secret"),
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rotated}");
    assert_ne!(rotated["secret"].as_str().unwrap(), secret);
    let (status, events) = request_json(
        &app,
        Method::GET,
        "/api/v1/bots/me/events?since_seq=0",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let webhook_event = events["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["type"] == "bot.webhook_received")
        .expect("webhook event");
    assert_eq!(webhook_event["payload"]["signatureVerified"], true);
    assert_eq!(webhook_event["context"]["actor"]["kind"], "webhook");

    // Version upgrade with expanded capabilities -> room reapproval pending.
    let m2 = manifest(&bot.capsule_id, "2.0.0", &["read_commands", "post_message"], json!([]));
    let (status, v2) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/versions", bot.capsule_id),
        Some(&owner_token),
        Some(m2),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{v2}");
    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{}/versions/2.0.0/activate", bot.capsule_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let grant_status: String = sqlx::query_scalar(
        "SELECT status FROM room_bot_grants WHERE room_id = ? AND bot_id = ?",
    )
    .bind(&room_id)
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(grant_status, "upgrade_pending");
    let (status, reapproved) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/rooms/{room_id}/bots/{}/reapprove", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "scopes": ["read_commands", "post_message"] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{reapproved}");
    assert_eq!(reapproved["status"], "active");
    assert!(reapproved["scopes"].as_array().unwrap().iter().any(|s| s == "post_message"));

    // Grant revocation queues MLS remove and schedules room state expiry.
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/rooms/{room_id}/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let remove_triggers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_mls_triggers WHERE room_id = ? AND bot_id = ? AND kind = 'remove'",
    )
    .bind(&room_id)
    .bind(&bot.bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(remove_triggers >= 1);

    // Unbind operator.
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/bots/{}/operators/{operator_id}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, denied) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/operator-queue", bot.bot_id),
        Some(&operator_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{denied}");
    let (status, empty_bots) = request_json(
        &app,
        Method::GET,
        "/api/v1/users/me/operator-bots",
        Some(&operator_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{empty_bots}");
    assert_eq!(empty_bots.as_array().unwrap().len(), 0);
    let _: Value = Value::Null;
}

#[tokio::test]
async fn admin_controls_kill_switch_activity_health_and_remote_proxy_guard() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botadminowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Admin Bot",
        BotKeys::generate(90),
        &["read_commands", "network_http", "use_llm"],
        json!([]),
    )
    .await;
    grant_all(
        &app,
        &owner_token,
        &room_id,
        &bot.capsule_id,
        &["read_commands", "network_http", "use_llm"],
    )
    .await;

    let (status, bots) = request_json(&app, Method::GET, "/api/v1/admin/bots", Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{bots}");
    assert_eq!(bots["bots"].as_array().unwrap().len(), 1);
    let (status, meta) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/admin/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{meta}");
    assert_eq!(meta["keyBundles"][0]["botCommandPubkey"], bot.keys.command_pub);
    assert!(meta.get("privateKey").is_none());
    assert!(meta["keyBundles"].as_array().unwrap().iter().all(|k| k.get("privateKey").is_none()));

    // Activity and health.
    let (status, activity) = request_json(
        &app,
        Method::GET,
        &format!("/api/v1/bots/{}/activity", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{activity}");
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

    // Disable blocks bot API; enable restores.
    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/admin/bots/{}/disable", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "reason": "test" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, blocked) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{blocked}");
    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/admin/bots/{}/enable", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::OK);

    // Kill switch blocks all bots.
    let (status, _) = request_json(
        &app,
        Method::POST,
        "/api/v1/admin/bots/kill-switch",
        Some(&owner_token),
        Some(json!({ "disabled": true })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, killed) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{killed}");
    let (status, _) = request_json(
        &app,
        Method::POST,
        "/api/v1/admin/bots/kill-switch",
        Some(&owner_token),
        Some(json!({ "disabled": false })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Suspend blocks bot API.
    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/admin/bots/{}/suspend", bot.bot_id),
        Some(&owner_token),
        Some(json!({ "reason": "abuse" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, suspended) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{suspended}");
    let _ = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/admin/bots/{}/enable", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;

    // Proxy: allowlist required, then private address blocked.
    let (status, deny_allowlist) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/proxy",
        Some(&bot.bot_token),
        Some(json!({ "url": "http://127.0.0.1:9/secret" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{deny_allowlist}");
    sqlx::query("UPDATE bot_capsule_versions SET network_allowlist_json = ? WHERE id = ?")
        .bind(json!(["127.0.0.1"]).to_string())
        .bind(&bot.version_id)
        .execute(&pool)
        .await
        .unwrap();
    let (status, deny_private) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/proxy",
        Some(&bot.bot_token),
        Some(json!({ "url": "http://127.0.0.1:9/secret" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{deny_private}");

    // LLM proxy disabled by default.
    let (status, llm_disabled) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/llm/complete",
        Some(&bot.bot_token),
        Some(json!({ "prompt": "hi" })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{llm_disabled}");

    // Revoke credentials -> 401; admin remove -> capsule gone.
    let (status, _) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/admin/bots/{}/revoke", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, revoked) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{revoked}");
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/admin/bots/{}", bot.bot_id),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_capsules WHERE id = ?")
        .bind(&bot.capsule_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    let _: Value = Value::Null;
}

#[tokio::test]
async fn account_deletion_cascades_bot_data_and_preserves_other_owners() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (owner_id, owner_token) = register_and_login(&app, "botdeleteowner").await;
    let (other_id, other_token) = register_extra_user(&app, &pool, "botdeleteother").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Delete Bot",
        BotKeys::generate(110),
        FULL_CAPABILITIES,
        json!([]),
    )
    .await;
    grant_all(&app, &owner_token, &room_id, &bot.capsule_id, FULL_CAPABILITIES).await;
    let (status, _) = request_json(
        &app,
        Method::PUT,
        "/api/v1/users/me/encryption-key",
        Some(&owner_token),
        Some(json!({ "encryption_pubkey": b64(&[6u8; 32]) })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = request_json(
        &app,
        Method::PUT,
        &format!("/api/v1/bots/me/state/user/{owner_id}/ns/key"),
        Some(&bot.bot_token),
        Some(json!({ "value_ciphertext": b64(b"user-state") })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Second owner (regular user) owns a separate bot that must survive.
    let other_room = create_room(&app, &other_token).await;
    let other_bot = provision_bot(
        &app,
        &pool,
        &other_token,
        &runtime_token,
        "Keep Bot",
        BotKeys::generate(120),
        &["read_commands"],
        json!([]),
    )
    .await;
    grant_all(&app, &other_token, &other_room, &other_bot.capsule_id, &["read_commands"]).await;

    // Promote second user to owner so first user is not the last owner.
    sqlx::query("INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, 'role_owner')")
        .bind(&other_id)
        .execute(&pool)
        .await
        .unwrap();

    // Delete first user's account.
    let (status, _) = request_json(
        &app,
        Method::DELETE,
        "/api/v1/users/me",
        Some(&owner_token),
        Some(json!({ "confirm": "DELETE" })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let deleted_capsules: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM bot_capsules WHERE id = ?",
    )
    .bind(&bot.capsule_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(deleted_capsules, 0);
    let bot_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_identities WHERE id = ?")
        .bind(&bot.bot_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(bot_count, 0);
    let user_key_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM user_encryption_keys WHERE pubkey = ?",
    )
    .bind(b64(&[6u8; 32]))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(user_key_count, 0);
    let keep_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bot_capsules WHERE id = ?")
        .bind(&other_bot.capsule_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(keep_count, 1);
    let _ = (other_id, other_room);
}

#[tokio::test]
async fn bot_token_and_runtime_key_rotation() {
    let (app, pool) = setup_bot_app().await;
    let runtime_token = enroll_runtime(&app).await;
    let (_owner_id, owner_token) = register_and_login(&app, "botrotateowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let bot = provision_bot(
        &app,
        &pool,
        &owner_token,
        &runtime_token,
        "Rotate Bot",
        BotKeys::generate(140),
        &["read_commands", "manage_state"],
        json!([]),
    )
    .await;
    grant_all(&app, &owner_token, &room_id, &bot.capsule_id, &["read_commands", "manage_state"]).await;

    // Bot API token rotation revokes the old token.
    let (status, rotated_token) = request_json(
        &app,
        Method::POST,
        "/api/v1/bots/me/tokens/rotate",
        Some(&bot.bot_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rotated_token}");
    let token2 = rotated_token["bot_token"].as_str().unwrap().to_string();
    assert_ne!(token2, bot.bot_token);
    let (status, _) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&bot.bot_token), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&token2), None).await;
    assert_eq!(status, StatusCode::OK);

    // Runtime key rotation increments key bundle version, binds proof, and rotates token.
    let new_keys = BotKeys::generate(150);
    let version = 2i64;
    let challenge = format!("atoll-bot-key-rotate-v1\0{}\0{}", bot.bot_id, version);
    let proof = new_keys.sign(challenge.as_bytes());
    let body = json!({
        "bot_identity_pubkey": new_keys.identity_pub,
        "bot_command_pubkey": new_keys.command_pub,
        "bot_mls_identity_pubkey": new_keys.mls_pub,
        "proof": proof,
        "version": version
    });
    let (status, rotation_resp) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/runtime/bots/{}/keys/rotate", bot.bot_id),
        Some(&runtime_token),
        Some(body.clone()),
    ).await;
    assert_eq!(status, StatusCode::OK, "{rotation_resp}");
    assert_eq!(rotation_resp["version"], 2);
    let token3 = rotation_resp["bot_token"].as_str().unwrap().to_string();
    let (status, _) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&token2), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = request_json(&app, Method::GET, "/api/v1/bots/me", Some(&token3), None).await;
    assert_eq!(status, StatusCode::OK);

    let (status, kt) = request_json(&app, Method::GET, &format!("/api/v1/kt/bot/{}", bot.bot_id), Some(&owner_token), None).await;
    assert_eq!(status, StatusCode::OK, "{kt}");
    let keys = kt["keys"].as_array().unwrap();
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0]["active"], false);
    assert_eq!(keys[1]["active"], true);
    assert_eq!(keys[1]["bot_identity_pubkey"], new_keys.identity_pub);
    assert_eq!(keys[1]["bot_command_pubkey"], new_keys.command_pub);

    // Reusing an old version conflicts.
    let (status, conflict) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/runtime/bots/{}/keys/rotate", bot.bot_id),
        Some(&runtime_token),
        Some(body),
    ).await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflict}");
}
