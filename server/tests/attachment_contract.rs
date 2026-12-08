//! Contract tests for the v3.0.6 attachment validation rules.
//!
//! Rule 1 (bucket membership) and rule 6 (claimed id hash) are covered in
//! `attachments.rs`. Rule 5 (effective file-size limit) needs a body larger than
//! 150 MiB and is left to the storage configuration tests.

mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use common::{login_user, register_user, setup_test_app};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tower::ServiceExt;

struct Fixture {
    app: Router,
    room_id: String,
    token: String,
}

async fn setup() -> Fixture {
    let (app, _pool) = setup_test_app().await;
    let _user = register_user(&app, "alice", "password123", None).await;
    let (_, login) = login_user(&app, "alice", "password123", "client_a_123456789", None).await;
    let token = login["session_token"].as_str().unwrap().to_string();

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/rooms")
        .header(header::AUTHORIZATION, format!("Bearer {}", token))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{}"))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let room: Value = serde_json::from_slice(&bytes).unwrap();

    Fixture {
        app,
        room_id: room["id"].as_str().unwrap().to_string(),
        token,
    }
}

/// Uploads `blob` with a valid C2SP manifest, overriding individual headers.
async fn upload(fixture: &Fixture, blob: &[u8], overrides: &[(&str, String)]) -> (StatusCode, Value) {
    let blob_id = hex::encode(Sha256::digest(blob));
    let mut headers: Vec<(&str, String)> = vec![
        ("X-Claimed-Id", blob_id),
        ("X-Plaintext-Size", "65536".to_string()),
        ("X-Encrypted-Size", blob.len().to_string()),
        ("X-Chunk-Size", "16384".to_string()),
        ("X-Chunk-Count", "4".to_string()),
        ("X-Nonce-Prefix", BASE64.encode([1, 2, 3, 4, 5, 6, 7])),
        ("X-Base-Counter", "0".to_string()),
        ("X-Content-Type", "image/jpeg".to_string()),
    ];
    for (name, value) in overrides {
        match headers.iter_mut().find(|(key, _)| key == name) {
            Some(entry) => entry.1 = value.clone(),
            None => headers.push((name, value.clone())),
        }
    }

    let mut builder = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/rooms/{}/attachments", fixture.room_id))
        .header(header::AUTHORIZATION, format!("Bearer {}", fixture.token))
        .header(header::CONTENT_TYPE, "application/octet-stream");
    for (name, value) in headers {
        builder = builder.header(name, value);
    }

    let resp = fixture
        .app
        .clone()
        .oneshot(builder.body(Body::from(blob.to_vec())).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, body)
}

#[tokio::test]
async fn a_valid_manifest_is_accepted() {
    let fixture = setup().await;
    let blob = vec![0x42u8; 65536];
    let (status, body) = upload(&fixture, &blob, &[]).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
}

#[tokio::test]
async fn rule_2_encrypted_size_must_equal_the_body_length() {
    let fixture = setup().await;
    let blob = vec![0x42u8; 65536];
    let (status, body) = upload(&fixture, &blob, &[("X-Encrypted-Size", "65535".to_string())]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "invalid_manifest");
}

#[tokio::test]
async fn rule_3_plaintext_size_must_not_exceed_encrypted_size() {
    let fixture = setup().await;
    // 1024-byte body with a 64 KiB plaintext declaration.
    let small = vec![0x11u8; 1024];
    let (status, body) = upload(&fixture, &small, &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "invalid_manifest");
}

#[tokio::test]
async fn rule_4_overhead_is_bounded() {
    let fixture = setup().await;
    // 70000 > 65536 + 56 + 16*4 + 256 tolerance
    let oversized = vec![0x22u8; 70_000];
    let (status, body) = upload(&fixture, &oversized, &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "invalid_manifest");
}

#[tokio::test]
async fn rule_7_chunk_parameters_are_validated() {
    let fixture = setup().await;
    let blob = vec![0x42u8; 65536];

    let short_nonce = BASE64.encode([1, 2, 3, 4, 5, 6]);
    let cases: Vec<(&str, String)> = vec![
        ("X-Chunk-Size", "8192".to_string()),
        ("X-Chunk-Count", "0".to_string()),
        ("X-Chunk-Count", String::new()),
        ("X-Nonce-Prefix", short_nonce),
        ("X-Base-Counter", "-1".to_string())
    ];

    for (name, value) in cases {
        let (status, body) = upload(&fixture, &blob, &[(name, value.clone())]).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{name}={value}");
        assert_eq!(body["error"], "invalid_manifest", "{name}={value}");
    }
}
