mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use common::{register_user, setup_test_app};
use rand::rngs::OsRng;
use rand::RngCore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn random_bytes(len: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; len];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

async fn post(app: &axum::Router, uri: &str, bearer: Option<&str>, body: Value) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(token) = bearer {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let response = app
        .clone()
        .oneshot(builder.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn get_link(app: &axum::Router, link_id: &str, secret: &[u8]) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("GET")
        .uri(format!("/api/v1/devices/link/{link_id}"))
        .header(header::AUTHORIZATION, format!("Link {}", b64(secret)))
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn device_link_relays_an_end_to_end_bundle() {
    let (app, pool) = setup_test_app().await;
    let user_id = register_user(&app, "alice_link", "link_password-1", None).await;
    let approver = server::session::create_session(&pool, &user_id, None, 30)
        .await
        .unwrap();

    // Cross-language vector, pinned identically in packages/app/tests/device-link.test.js.
    assert_eq!(server::routes::device_links::link_code(&[0u8; 32]), "CSM7-NBFR");

    let new_device_pubkey = random_bytes(32);
    let secret = random_bytes(32);
    let secret_hash = Sha256::digest(&secret);
    let client_id = "new-device-client-01";

    let (status, started) = post(&app, "/api/v1/devices/link", None, json!({
        "client_id": client_id,
        "platform": "web",
        "ephemeral_pubkey": b64(&new_device_pubkey),
        "secret_hash": b64(&secret_hash)
    })).await;
    assert_eq!(status, StatusCode::CREATED, "{started:?}");
    let link_id = started["link_id"].as_str().unwrap().to_string();
    let code = started["code"].as_str().unwrap().to_string();
    assert_eq!(code, server::routes::device_links::link_code(&new_device_pubkey));

    // The new device polls with its secret.
    let (status, pending) = get_link(&app, &link_id, &secret).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(pending["status"], "pending");
    assert_eq!(pending["ephemeral_pubkey"], b64(&new_device_pubkey));
    assert!(pending["sealed_bundle"].is_null());

    // A wrong secret is rejected.
    let (status, _) = get_link(&app, &link_id, &random_bytes(32)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // A wrong code cannot approve.
    let approver_pubkey = random_bytes(32);
    let (status, _) = post(&app, &format!("/api/v1/devices/link/{link_id}/approve"), Some(&approver.raw), json!({
        "code": "WRONG-00",
        "approver_pubkey": b64(&approver_pubkey)
    })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // The signed-in device approves: a device row and session are created.
    let (status, approved) = post(&app, &format!("/api/v1/devices/link/{link_id}/approve"), Some(&approver.raw), json!({
        "code": code,
        "approver_pubkey": b64(&approver_pubkey)
    })).await;
    assert_eq!(status, StatusCode::OK, "{approved:?}");
    assert!(approved["session_token"].as_str().unwrap().len() > 20);
    assert!(approved["device_id"].as_str().unwrap().starts_with("dev_"));

    let (status, _) = post(&app, &format!("/api/v1/devices/link/{link_id}/approve"), Some(&approver.raw), json!({
        "code": code,
        "approver_pubkey": b64(&approver_pubkey)
    })).await;
    assert_eq!(status, StatusCode::CONFLICT);

    let device_id: String = sqlx::query_scalar("SELECT id FROM devices WHERE client_id = ?")
        .bind(client_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(approved["device_id"], device_id);

    // The approver uploads the sealed bundle; the new device can then fetch it.
    let sealed = b64(b"sealed-bundle-bytes");
    let (status, _) = post(&app, &format!("/api/v1/devices/link/{link_id}/bundle"), Some(&approver.raw), json!({
        "sealed_bundle": sealed
    })).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, approved_state) = get_link(&app, &link_id, &secret).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(approved_state["status"], "approved");
    assert_eq!(approved_state["sealed_bundle"], sealed);
    assert_eq!(approved_state["approver_pubkey"], b64(&approver_pubkey));
}
