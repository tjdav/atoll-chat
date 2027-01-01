mod common;

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use common::{login_user, login_user_with_device_name, register_user, setup_test_app};
use serde_json::{json, Value};
use tower::ServiceExt;

const CLIENT_A: &str = "client_a_123456789";
const CLIENT_B: &str = "client_b_123456789";

#[tokio::test]
async fn test_register_web_subscription() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "web_user", "password123", None).await;
    let (_, login_body) = login_user(&app, "web_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/test123",
                "p256dh": "dGVzdA",
                "auth": "dGVzdA",
                "browser_id": "browser-1",
                "user_agent": "Mozilla/5.0"
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();

    assert!(body["id"].is_string());
    assert_eq!(body["platform"], "web");
    assert_eq!(body["browser_id"], "browser-1");
    assert!(body.get("endpoint").is_none());
    assert!(body.get("p256dh").is_none());
    assert!(body.get("auth").is_none());
    assert!(body.get("push_token").is_none());
}

#[tokio::test]
async fn test_register_ios_subscription() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "ios_user", "password123", None).await;
    let (_, login_body) = login_user(&app, "ios_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "ios",
                "push_token": "apns-token-hex-123456"
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();

    assert_eq!(body["platform"], "ios");
    assert!(body.get("push_token").is_none());
}

#[tokio::test]
async fn test_register_invalid_platform() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "invalid_plat_user", "password123", None).await;
    let (_, login_body) =
        login_user(&app, "invalid_plat_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "linux",
                "endpoint": "https://example.com"
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();

    assert_eq!(body["error"], "invalid_platform");
    assert_eq!(body["details"]["received"], "linux");
}

#[tokio::test]
async fn test_register_web_missing_endpoint() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "no_ep_user", "password123", None).await;
    let (_, login_body) = login_user(&app, "no_ep_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "p256dh": "dGVzdA",
                "auth": "dGVzdA",
                "browser_id": "b1"
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();

    assert_eq!(body["error"], "missing_field");
    assert_eq!(body["details"]["field"], "endpoint");
}

#[tokio::test]
async fn test_register_ios_missing_push_token() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "no_token_user", "password123", None).await;
    let (_, login_body) = login_user(&app, "no_token_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "ios"
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();

    assert_eq!(body["error"], "missing_field");
    assert_eq!(body["details"]["field"], "push_token");
}

#[tokio::test]
async fn test_reregister_same_browser_id_updates() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "rereg_user", "password123", None).await;
    let (_, login_body) = login_user(&app, "rereg_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap();

    let req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/old_endpoint",
                "p256dh": "key1",
                "auth": "auth1",
                "browser_id": "browser-same"
            })
            .to_string(),
        ))
        .unwrap();

    let resp1 = app.clone().oneshot(req1).await.unwrap();
    assert_eq!(resp1.status(), StatusCode::CREATED);
    let bytes1 = axum::body::to_bytes(resp1.into_body(), usize::MAX)
        .await
        .unwrap();
    let body1: Value = serde_json::from_slice(&bytes1).unwrap();
    let id1 = body1["id"].as_str().unwrap().to_string();

    let req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/new_endpoint",
                "p256dh": "key2",
                "auth": "auth2",
                "browser_id": "browser-same"
            })
            .to_string(),
        ))
        .unwrap();

    let resp2 = app.clone().oneshot(req2).await.unwrap();
    assert_eq!(resp2.status(), StatusCode::CREATED);
    let bytes2 = axum::body::to_bytes(resp2.into_body(), usize::MAX)
        .await
        .unwrap();
    let body2: Value = serde_json::from_slice(&bytes2).unwrap();
    let id2 = body2["id"].as_str().unwrap().to_string();

    assert_eq!(id1, id2);

    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let list_resp = app.clone().oneshot(list_req).await.unwrap();
    let list_bytes = axum::body::to_bytes(list_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body: Value = serde_json::from_slice(&list_bytes).unwrap();
    let subs = list_body["subscriptions"].as_array().unwrap();
    assert_eq!(subs.len(), 1);
}

#[tokio::test]
async fn test_reregister_different_browser_id_creates_new_row() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "multi_browser_user", "password123", None).await;
    let (_, login_body) =
        login_user(&app, "multi_browser_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap();

    let req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/ep1",
                "p256dh": "k1",
                "auth": "a1",
                "browser_id": "browser-a"
            })
            .to_string(),
        ))
        .unwrap();

    let resp1 = app.clone().oneshot(req1).await.unwrap();
    let bytes1 = axum::body::to_bytes(resp1.into_body(), usize::MAX)
        .await
        .unwrap();
    let body1: Value = serde_json::from_slice(&bytes1).unwrap();

    let req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/ep2",
                "p256dh": "k2",
                "auth": "a2",
                "browser_id": "browser-b"
            })
            .to_string(),
        ))
        .unwrap();

    let resp2 = app.clone().oneshot(req2).await.unwrap();
    let bytes2 = axum::body::to_bytes(resp2.into_body(), usize::MAX)
        .await
        .unwrap();
    let body2: Value = serde_json::from_slice(&bytes2).unwrap();

    assert_ne!(body1["id"].as_str().unwrap(), body2["id"].as_str().unwrap());

    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();

    let list_resp = app.clone().oneshot(list_req).await.unwrap();
    let list_bytes = axum::body::to_bytes(list_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body: Value = serde_json::from_slice(&list_bytes).unwrap();
    let subs = list_body["subscriptions"].as_array().unwrap();
    assert_eq!(subs.len(), 2);
}

#[tokio::test]
async fn test_list_subscriptions_returns_non_secrets_and_excludes_revoked() {
    let (app, pool) = setup_test_app().await;
    let _user_a_id = register_user(&app, "user_list_a", "password123", None).await;

    sqlx::query("INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_list_b', 'INITCODE', 1, 0)")
        .execute(&pool)
        .await
        .unwrap();

    register_user(&app, "user_list_b", "password123", Some("INITCODE")).await;

    let (_, login_a) = login_user(&app, "user_list_a", "password123", CLIENT_A, None).await;
    let token1 = login_a["session_token"].as_str().unwrap();

    let (_, login_b) = login_user(&app, "user_list_b", "password123", CLIENT_B, None).await;
    let token2 = login_b["session_token"].as_str().unwrap();

    let req_a = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/secret_ep",
                "p256dh": "secret_key",
                "auth": "secret_auth",
                "browser_id": "b-secret"
            })
            .to_string(),
        ))
        .unwrap();

    let resp_a = app.clone().oneshot(req_a).await.unwrap();
    let bytes_a = axum::body::to_bytes(resp_a.into_body(), usize::MAX)
        .await
        .unwrap();
    let body_a: Value = serde_json::from_slice(&bytes_a).unwrap();
    let sub_id_a = body_a["id"].as_str().unwrap().to_string();

    let list_req_b = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token2}"))
        .body(Body::empty())
        .unwrap();

    let list_resp_b = app.clone().oneshot(list_req_b).await.unwrap();
    let list_bytes_b = axum::body::to_bytes(list_resp_b.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body_b: Value = serde_json::from_slice(&list_bytes_b).unwrap();
    assert_eq!(list_body_b["subscriptions"].as_array().unwrap().len(), 0);

    let list_req_a = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();

    let list_resp_a = app.clone().oneshot(list_req_a).await.unwrap();
    let list_bytes_a = axum::body::to_bytes(list_resp_a.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body_a: Value = serde_json::from_slice(&list_bytes_a).unwrap();
    let subs_a = list_body_a["subscriptions"].as_array().unwrap();
    assert_eq!(subs_a.len(), 1);
    assert_eq!(subs_a[0]["id"], sub_id_a);
    assert!(subs_a[0].get("endpoint").is_none());
    assert!(subs_a[0].get("p256dh").is_none());
    assert!(subs_a[0].get("auth").is_none());

    // Revoke
    let del_req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/users/me/push-subscriptions/{sub_id_a}"))
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();

    let del_resp = app.clone().oneshot(del_req).await.unwrap();
    assert_eq!(del_resp.status(), StatusCode::NO_CONTENT);

    let list_req_a2 = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();

    let list_resp_a2 = app.clone().oneshot(list_req_a2).await.unwrap();
    let list_bytes_a2 = axum::body::to_bytes(list_resp_a2.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body_a2: Value = serde_json::from_slice(&list_bytes_a2).unwrap();
    assert_eq!(list_body_a2["subscriptions"].as_array().unwrap().len(), 0);

    // Revoke twice -> 404
    let del_req2 = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/users/me/push-subscriptions/{sub_id_a}"))
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .body(Body::empty())
        .unwrap();

    let del_resp2 = app.clone().oneshot(del_req2).await.unwrap();
    assert_eq!(del_resp2.status(), StatusCode::NOT_FOUND);

    // Revoke as another user -> 404
    let del_req_other = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/users/me/push-subscriptions/{sub_id_a}"))
        .header(header::AUTHORIZATION, format!("Bearer {token2}"))
        .body(Body::empty())
        .unwrap();

    let del_resp_other = app.clone().oneshot(del_req_other).await.unwrap();
    assert_eq!(del_resp_other.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_device_revocation_deletes_linked_subscriptions() {
    let (app, _pool) = setup_test_app().await;
    register_user(&app, "cascade_user", "password123", None).await;
    let valid_dev_name = URL_SAFE_NO_PAD.encode([0u8; 32]);
    let (_, login_1) = login_user_with_device_name(
        &app,
        "cascade_user",
        "password123",
        CLIENT_A,
        None,
        Some(&valid_dev_name),
    )
    .await;
    let token1 = login_1["session_token"].as_str().unwrap();
    let device_id_1 = login_1["device_id"].as_str().unwrap();

    let req_linked = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "ios",
                "push_token": "token-1",
                "device_id": device_id_1
            })
            .to_string(),
        ))
        .unwrap();

    let resp_linked = app.clone().oneshot(req_linked).await.unwrap();
    assert_eq!(resp_linked.status(), StatusCode::CREATED);

    let req_unlinked = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token1}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://example.com/unlinked",
                "p256dh": "k",
                "auth": "a",
                "browser_id": "b-unlinked"
            })
            .to_string(),
        ))
        .unwrap();

    let resp_unlinked = app.clone().oneshot(req_unlinked).await.unwrap();
    assert_eq!(resp_unlinked.status(), StatusCode::CREATED);

    let (_, login_2) = login_user_with_device_name(
        &app,
        "cascade_user",
        "password123",
        CLIENT_B,
        None,
        Some(&valid_dev_name),
    )
    .await;
    let token2 = login_2["session_token"].as_str().unwrap();

    let del_dev_req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/users/me/devices/{device_id_1}"))
        .header(header::AUTHORIZATION, format!("Bearer {token2}"))
        .body(Body::empty())
        .unwrap();

    let del_dev_resp = app.clone().oneshot(del_dev_req).await.unwrap();
    assert_eq!(del_dev_resp.status(), StatusCode::NO_CONTENT);

    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token2}"))
        .body(Body::empty())
        .unwrap();

    let list_resp = app.clone().oneshot(list_req).await.unwrap();
    let list_bytes = axum::body::to_bytes(list_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body: Value = serde_json::from_slice(&list_bytes).unwrap();
    let subs = list_body["subscriptions"].as_array().unwrap();
    assert_eq!(subs.len(), 1);
    assert_eq!(subs[0]["browser_id"], "b-unlinked");
}

#[tokio::test]
async fn test_capabilities_push_fields() {
    let (app, _pool) = setup_test_app().await;

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/capabilities")
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();

    assert_eq!(body["push_enabled"], true);
    assert!(body["push_vapid_public_key"].is_string());
}

#[tokio::test]
async fn test_instance_push_disabled_preserves_subscriptions_and_blocks_endpoints() {
    let (app, pool) = setup_test_app().await;
    register_user(&app, "push_toggle_user", "password123", None).await;
    let (_, login_body) = login_user(&app, "push_toggle_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap().to_string();

    let register_req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/toggle",
                "p256dh": "dGVzdA",
                "auth": "dGVzdA",
                "browser_id": "browser-toggle"
            })
            .to_string(),
        ))
        .unwrap();
    let register_resp = app.clone().oneshot(register_req).await.unwrap();
    assert_eq!(register_resp.status(), StatusCode::CREATED);
    let register_bytes = axum::body::to_bytes(register_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let register_body: Value = serde_json::from_slice(&register_bytes).unwrap();
    let sub_id = register_body["id"].as_str().unwrap().to_string();

    sqlx::query(
        "INSERT INTO server_config (key, value, is_secret) VALUES ('push_enabled', 'false', 0)
         ON CONFLICT(key) DO UPDATE SET value = 'false'",
    )
    .execute(&pool)
    .await
    .unwrap();

    let caps_req = Request::builder()
        .method("GET")
        .uri("/api/v1/capabilities")
        .body(Body::empty())
        .unwrap();
    let caps_resp = app.clone().oneshot(caps_req).await.unwrap();
    let caps_bytes = axum::body::to_bytes(caps_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let caps_body: Value = serde_json::from_slice(&caps_bytes).unwrap();
    assert_eq!(caps_body["push_enabled"], false);
    assert_eq!(caps_body["push_vapid_public_key"], Value::Null);

    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let list_resp = app.clone().oneshot(list_req).await.unwrap();
    assert_eq!(list_resp.status(), StatusCode::NOT_IMPLEMENTED);
    let list_bytes = axum::body::to_bytes(list_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body: Value = serde_json::from_slice(&list_bytes).unwrap();
    assert_eq!(list_body["error"], "push_disabled");

    let blocked_register = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://fcm.googleapis.com/fcm/send/toggle2",
                "p256dh": "dGVzdA",
                "auth": "dGVzdA",
                "browser_id": "browser-toggle-2"
            })
            .to_string(),
        ))
        .unwrap();
    let blocked_register_resp = app.clone().oneshot(blocked_register).await.unwrap();
    assert_eq!(blocked_register_resp.status(), StatusCode::NOT_IMPLEMENTED);

    let revoke_req = Request::builder()
        .method("DELETE")
        .uri(format!("/api/v1/users/me/push-subscriptions/{sub_id}"))
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let revoke_resp = app.clone().oneshot(revoke_req).await.unwrap();
    assert_eq!(revoke_resp.status(), StatusCode::NOT_IMPLEMENTED);

    sqlx::query("UPDATE server_config SET value = 'true' WHERE key = 'push_enabled'")
        .execute(&pool)
        .await
        .unwrap();

    let list_after_req = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let list_after_resp = app.oneshot(list_after_req).await.unwrap();
    assert_eq!(list_after_resp.status(), StatusCode::OK);
    let list_after_bytes = axum::body::to_bytes(list_after_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_after_body: Value = serde_json::from_slice(&list_after_bytes).unwrap();
    let subs = list_after_body["subscriptions"].as_array().unwrap();
    assert_eq!(subs.len(), 1);
    assert_eq!(subs[0]["id"], sub_id);
}

#[tokio::test]
async fn test_notification_preview_keys_excludes_disabled_subscriptions() {
    let (app, pool) = setup_test_app().await;
    let user_a = register_user(&app, "preview_owner", "password123", None).await;
    sqlx::query("INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_preview_b', 'PREVIEWB', 1, 0)")
        .execute(&pool)
        .await
        .unwrap();
    let user_b = register_user(&app, "preview_member", "password123", Some("PREVIEWB")).await;

    let (_, login_a) = login_user(&app, "preview_owner", "password123", CLIENT_A, None).await;
    let token_a = login_a["session_token"].as_str().unwrap();
    let (_, login_b) = login_user(&app, "preview_member", "password123", CLIENT_B, None).await;
    let token_b = login_b["session_token"].as_str().unwrap();

    sqlx::query("INSERT INTO rooms (id, owner_id) VALUES ('room-preview', ?)")
        .bind(&user_a)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO room_members (room_id, user_id, role) VALUES ('room-preview', ?, 'owner')")
        .bind(&user_a)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO room_members (room_id, user_id, role) VALUES ('room-preview', ?, 'member')")
        .bind(&user_b)
        .execute(&pool)
        .await
        .unwrap();

    let register = |token: String, push_token: &'static str, key: &'static str, enabled: bool| {
        let app = app.clone();
        async move {
        let req = Request::builder()
            .method("POST")
            .uri("/api/v1/users/me/push-subscriptions")
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "platform": "android",
                    "push_token": push_token,
                    "notification_preview_key": key,
                    "notification_previews_enabled": enabled
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        body["id"].as_str().unwrap().to_string()
        }
    };

    let enabled_id = register(token_b.to_string(), "preview-token-enabled", "enabled-key", true).await;
    let disabled_id = register(token_b.to_string(), "preview-token-disabled", "disabled-key", false).await;

    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/rooms/room-preview/notification-preview-keys")
        .header(header::AUTHORIZATION, format!("Bearer {token_a}"))
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    let keys = body["keys"].as_array().unwrap();
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0]["subscription_id"], enabled_id);
    assert_eq!(keys[0]["public_key"], "enabled-key");
    assert_ne!(keys[0]["subscription_id"], disabled_id);
}


#[tokio::test]
async fn test_web_subscription_stores_preview_key_and_account_preview_switch_applies_to_all_devices()
{
    let (app, pool) = setup_test_app().await;
    let user_id = register_user(&app, "preview_switch_owner", "password123", None).await;
    let (_, login_body) =
        login_user(&app, "preview_switch_owner", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap().to_string();

    let post_subscription = |token: String, body: Value| {
        let app = app.clone();
        async move {
            let req = Request::builder()
                .method("POST")
                .uri("/api/v1/users/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let resp = app.oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::CREATED);
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            serde_json::from_slice::<Value>(&bytes).unwrap()
        }
    };

    let web = post_subscription(
        token.clone(),
        json!({
            "platform": "web",
            "endpoint": "https://push.example/web-1",
            "p256dh": "web-p256dh",
            "auth": "web-auth",
            "browser_id": "browser-preview",
            "notification_preview_key": "web-key-1",
            "notification_previews_enabled": true
        }),
    )
    .await;
    let web_id = web["id"].as_str().unwrap().to_string();

    // Updating the existing web subscription replaces the key and preserves
    // the legacy preview flag when the account override is still unset.
    let web_updated = post_subscription(
        token.clone(),
        json!({
            "platform": "web",
            "endpoint": "https://push.example/web-1",
            "p256dh": "web-p256dh",
            "auth": "web-auth",
            "browser_id": "browser-preview",
            "notification_preview_key": "web-key-2"
        }),
    )
    .await;
    assert_eq!(web_updated["id"], web_id);
    let (key, enabled): (String, i64) = sqlx::query_as(
        "SELECT notification_preview_key, notification_previews_enabled FROM push_subscriptions WHERE id = ?",
    )
    .bind(&web_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(key, "web-key-2");
    assert_eq!(enabled, 1);

    let android = post_subscription(
        token.clone(),
        json!({
            "platform": "android",
            "push_token": "android-preview-switch",
            "notification_preview_key": "android-key",
            "notification_previews_enabled": false
        }),
    )
    .await;
    let android_id = android["id"].as_str().unwrap().to_string();

    let patch_previews = |enabled: bool| {
        let app = app.clone();
        let token = token.clone();
        async move {
            let req = Request::builder()
                .method("PATCH")
                .uri("/api/v1/users/me/notification-previews")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "enabled": enabled }).to_string()))
                .unwrap();
            let resp = app.oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            serde_json::from_slice::<Value>(&bytes).unwrap()
        }
    };

    let off = patch_previews(false).await;
    assert_eq!(off["notification_previews_enabled"], false);
    let (account_off,): (i64,) = sqlx::query_as(
        "SELECT notification_previews_enabled FROM users WHERE id = ?",
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(account_off, 0);
    let flags: Vec<(String, i64)> = sqlx::query_as(
        "SELECT id, notification_previews_enabled FROM push_subscriptions WHERE id IN (?, ?) ORDER BY id",
    )
    .bind(&web_id)
    .bind(&android_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(flags.len(), 2);
    assert!(flags.iter().all(|(_, enabled)| *enabled == 0));

    let on = patch_previews(true).await;
    assert_eq!(on["notification_previews_enabled"], true);
    let flags: Vec<(i64,)> = sqlx::query_as(
        "SELECT notification_previews_enabled FROM push_subscriptions WHERE id IN (?, ?)",
    )
    .bind(&web_id)
    .bind(&android_id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(flags.len(), 2);
    assert!(flags.iter().all(|(enabled,)| *enabled == 1));

    // The account-level choice is authoritative for later device updates.
    let android_updated = post_subscription(
        token,
        json!({
            "platform": "android",
            "push_token": "android-preview-switch",
            "notification_preview_key": "android-key",
            "notification_previews_enabled": false
        }),
    )
    .await;
    assert_eq!(android_updated["id"], android_id);
    let (android_enabled,): (i64,) = sqlx::query_as(
        "SELECT notification_previews_enabled FROM push_subscriptions WHERE id = ?",
    )
    .bind(&android_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(android_enabled, 1);
}

#[tokio::test]
async fn test_notification_preview_keys_include_web_and_respect_account_switch() {
    let (app, pool) = setup_test_app().await;
    let user_a = register_user(&app, "web_preview_owner", "password123", None).await;
    sqlx::query("INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_web_preview', 'WEBPREVIEW', 1, 0)")
        .execute(&pool)
        .await
        .unwrap();
    let _user_b = register_user(&app, "web_preview_member", "password123", Some("WEBPREVIEW")).await;

    let (_, login_a) = login_user(&app, "web_preview_owner", "password123", CLIENT_A, None).await;
    let token_a = login_a["session_token"].as_str().unwrap().to_string();
    let (_, login_b) = login_user(&app, "web_preview_member", "password123", CLIENT_B, None).await;
    let token_b = login_b["session_token"].as_str().unwrap().to_string();
    let user_b = login_b["user_id"].as_str().unwrap().to_string();

    sqlx::query("INSERT INTO rooms (id, owner_id) VALUES ('room-web-preview', ?)")
        .bind(&user_a)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO room_members (room_id, user_id, role) VALUES ('room-web-preview', ?, 'owner')")
        .bind(&user_a)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO room_members (room_id, user_id, role) VALUES ('room-web-preview', ?, 'member')")
        .bind(&user_b)
        .execute(&pool)
        .await
        .unwrap();

    let register_req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token_b}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://push.example/web-preview",
                "p256dh": "web-p256dh",
                "auth": "web-auth",
                "browser_id": "browser-web-preview",
                "notification_preview_key": "web-preview-public-key",
                "notification_previews_enabled": true
            })
            .to_string(),
        ))
        .unwrap();
    let register_resp = app.clone().oneshot(register_req).await.unwrap();
    assert_eq!(register_resp.status(), StatusCode::CREATED);
    let register_bytes = axum::body::to_bytes(register_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let register_body: Value = serde_json::from_slice(&register_bytes).unwrap();
    let web_id = register_body["id"].as_str().unwrap().to_string();

    let get_keys = || {
        let app = app.clone();
        let token_a = token_a.clone();
        async move {
            let req = Request::builder()
                .method("GET")
                .uri("/api/v1/rooms/room-web-preview/notification-preview-keys")
                .header(header::AUTHORIZATION, format!("Bearer {token_a}"))
                .body(Body::empty())
                .unwrap();
            let resp = app.oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            serde_json::from_slice::<Value>(&bytes).unwrap()
        }
    };

    let keys = get_keys().await;
    let entries = keys["keys"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["subscription_id"], web_id);
    assert_eq!(entries[0]["public_key"], "web-preview-public-key");

    let patch_req = Request::builder()
        .method("PATCH")
        .uri("/api/v1/users/me/notification-previews")
        .header(header::AUTHORIZATION, format!("Bearer {token_b}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "enabled": false }).to_string()))
        .unwrap();
    let patch_resp = app.clone().oneshot(patch_req).await.unwrap();
    assert_eq!(patch_resp.status(), StatusCode::OK);
    let keys = get_keys().await;
    assert_eq!(keys["keys"].as_array().unwrap().len(), 0);
}
#[tokio::test]
async fn test_duplicate_web_endpoint_rows_merge_into_current_registration() {
    let (app, pool) = setup_test_app().await;
    let user_id = register_user(&app, "dedupe_web_user", "password123", None).await;
    let (_, login_body) = login_user(&app, "dedupe_web_user", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap().to_string();

    sqlx::query(
        "INSERT INTO push_subscriptions (
            id, user_id, platform, endpoint, p256dh, auth, browser_id,
            notification_preview_key, notification_previews_enabled, created_at
         ) VALUES
            ('dup-old', ?, 'web', 'https://push.example/shared', 'old-p', 'old-a', 'browser-old',
             'old-key', 1, '2024-01-01 00:00:00'),
            ('dup-current', ?, 'web', 'https://push.example/shared', 'old-p', 'old-a', 'browser-current',
             'current-stale-key', 1, '2024-02-01 00:00:00')",
    )
    .bind(&user_id)
    .bind(&user_id)
    .execute(&pool)
    .await
    .unwrap();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "platform": "web",
                "endpoint": "https://push.example/shared",
                "p256dh": "new-p",
                "auth": "new-a",
                "browser_id": "browser-current",
                "notification_preview_key": "fresh-key",
                "notification_previews_enabled": true
            })
            .to_string(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["id"], "dup-current");

    let rows: Vec<(String, Option<String>, Option<String>, Option<String>, Option<String>, i64)> =
        sqlx::query_as(
            "SELECT id, revoked_at, p256dh, auth, notification_preview_key, notification_previews_enabled
             FROM push_subscriptions
             WHERE user_id = ? AND endpoint = 'https://push.example/shared'
             ORDER BY id",
        )
        .bind(&user_id)
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    let old = rows.iter().find(|row| row.0 == "dup-old").unwrap();
    assert!(old.1.is_some(), "stale duplicate should be soft-revoked");
    let current = rows.iter().find(|row| row.0 == "dup-current").unwrap();
    assert!(current.1.is_none(), "canonical row stays active");
    assert_eq!(current.2.as_deref(), Some("new-p"));
    assert_eq!(current.3.as_deref(), Some("new-a"));
    assert_eq!(current.4.as_deref(), Some("fresh-key"));
    assert_eq!(current.5, 1);

    let list_req = Request::builder()
        .method("GET")
        .uri("/api/v1/users/me/push-subscriptions")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let list_resp = app.clone().oneshot(list_req).await.unwrap();
    let list_bytes = axum::body::to_bytes(list_resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let list_body: Value = serde_json::from_slice(&list_bytes).unwrap();
    assert_eq!(list_body["subscriptions"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn test_web_registration_updates_preview_flag_and_keeps_other_accounts() {
    let (app, pool) = setup_test_app().await;
    register_user(&app, "dedupe_owner_a", "password123", None).await;
    sqlx::query("INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_dedupe_b', 'DEDUPEB', 1, 0)")
        .execute(&pool)
        .await
        .unwrap();
    register_user(&app, "dedupe_owner_b", "password123", Some("DEDUPEB")).await;

    let (_, login_a) = login_user(&app, "dedupe_owner_a", "password123", CLIENT_A, None).await;
    let token_a = login_a["session_token"].as_str().unwrap().to_string();
    let (_, login_b) = login_user(&app, "dedupe_owner_b", "password123", CLIENT_B, None).await;
    let token_b = login_b["session_token"].as_str().unwrap().to_string();

    let post = |token: String, enabled: bool, key: Option<&'static str>| {
        let app = app.clone();
        async move {
            let mut body = json!({
                "platform": "web",
                "endpoint": "https://push.example/shared-across-users",
                "p256dh": "p",
                "auth": "a",
                "browser_id": "browser-shared",
                "notification_previews_enabled": enabled
            });
            if let Some(key) = key {
                body["notification_preview_key"] = json!(key);
            }
            let req = Request::builder()
                .method("POST")
                .uri("/api/v1/users/me/push-subscriptions")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let resp = app.oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::CREATED);
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            serde_json::from_slice::<Value>(&bytes).unwrap()
        }
    };

    let a_first = post(token_a.clone(), true, Some("a-key")).await;
    let a_id = a_first["id"].as_str().unwrap().to_string();
    let b_row = post(token_b, true, Some("b-key")).await;
    let b_id = b_row["id"].as_str().unwrap().to_string();
    assert_ne!(a_id, b_id);

    // Disabling previews updates the existing row without removing its key,
    // and does not touch another account using the same browser endpoint.
    let a_updated = post(token_a, false, None).await;
    assert_eq!(a_updated["id"], a_id);
    let (a_enabled, a_key): (i64, Option<String>) = sqlx::query_as(
        "SELECT notification_previews_enabled, notification_preview_key FROM push_subscriptions WHERE id = ?",
    )
    .bind(&a_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(a_enabled, 0);
    assert_eq!(a_key.as_deref(), Some("a-key"));
    let (b_enabled, b_revoked): (i64, Option<String>) = sqlx::query_as(
        "SELECT notification_previews_enabled, revoked_at FROM push_subscriptions WHERE id = ?",
    )
    .bind(&b_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(b_enabled, 1);
    assert!(b_revoked.is_none());
}

#[tokio::test]
async fn test_dedupe_migration_keeps_newest_keyed_web_row_per_user_endpoint() {
    let (app, pool) = setup_test_app().await;
    let user_a = register_user(&app, "migration_web_a", "password123", None).await;
    sqlx::query("INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_migration_web_b', 'MIGWEB', 1, 0)")
        .execute(&pool)
        .await
        .unwrap();
    let user_b = register_user(&app, "migration_web_b", "password123", Some("MIGWEB")).await;

    sqlx::query(
        "INSERT INTO push_subscriptions (
            id, user_id, platform, endpoint, p256dh, auth, browser_id,
            notification_preview_key, notification_previews_enabled, created_at
         ) VALUES
            ('mig-a-old-keyed', ?, 'web', 'https://push.example/mig', 'p', 'a', 'b1', 'key-old', 1, '2024-01-01 00:00:00'),
            ('mig-a-new-keyless', ?, 'web', 'https://push.example/mig', 'p', 'a', 'b2', NULL, 1, '2024-03-01 00:00:00'),
            ('mig-a-new-keyed', ?, 'desktop', 'https://push.example/mig', 'p', 'a', 'b3', 'key-new', 1, '2024-02-01 00:00:00'),
            ('mig-b-only', ?, 'web', 'https://push.example/mig', 'p', 'a', 'b4', 'key-b', 1, '2024-01-01 00:00:00')",
    )
    .bind(&user_a)
    .bind(&user_a)
    .bind(&user_a)
    .bind(&user_b)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(include_str!(
        "../migrations/0021_dedupe_web_push_subscriptions.sql"
    ))
    .execute(&pool)
    .await
    .unwrap();

    let active: Vec<(String, String)> = sqlx::query_as(
        "SELECT user_id, id FROM push_subscriptions WHERE revoked_at IS NULL ORDER BY user_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        active,
        vec![
            (user_a.clone(), "mig-a-new-keyed".to_string()),
            (user_b, "mig-b-only".to_string())
        ]
    );
    let revoked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ? AND revoked_at IS NOT NULL",
    )
    .bind(&user_a)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(revoked, 2);
}
