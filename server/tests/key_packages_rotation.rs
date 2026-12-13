mod common;

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use common::{login_user, register_user, setup_test_app};
use serde_json::{json, Value};
use tower::ServiceExt;

const CLIENT_A: &str = "client_a_123456789";
const CLIENT_B: &str = "client_b_123456789";

fn dummy_kp_b64() -> String {
    STANDARD.encode(b"dummy_key_package_data_for_test")
}

fn upload_request(token: &str, client_id: &str, count: usize, last_resort: bool) -> Request<Body> {
    let packages: Vec<Value> = (0..count)
        .map(|_| {
            json!({
                "client_id": client_id,
                "cipher_suite": 1,
                "key_package_data": dummy_kp_b64(),
                "is_last_resort": last_resort
            })
        })
        .collect();
    Request::builder()
        .method("POST")
        .uri("/api/v1/keypackages")
        .header(header::AUTHORIZATION, format!("Bearer {}", token))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "packages": packages }).to_string()))
        .unwrap()
}

fn delete_request(token: &str, client_id: &str, before: Option<&str>) -> Request<Body> {
    let mut body = json!({ "client_id": client_id });
    if let Some(before) = before {
        body["before"] = json!(before);
    }
    Request::builder()
        .method("DELETE")
        .uri("/api/v1/keypackages")
        .header(header::AUTHORIZATION, format!("Bearer {}", token))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

async fn deleted_count(resp: axum::response::Response) -> u64 {
    let body: Value = serde_json::from_slice(
        &axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap(),
    )
    .unwrap();
    body["deleted"].as_u64().unwrap()
}

#[tokio::test]
async fn test_delete_unconsumed_packages_for_rotation() {
    let (app, pool) = setup_test_app().await;

    let user_id = register_user(&app, "alice_rot", "password123", None).await;
    let (_, login_body) = login_user(&app, "alice_rot", "password123", CLIENT_A, None).await;
    let token = login_body["session_token"].as_str().unwrap().to_string();

    app.clone().oneshot(upload_request(&token, CLIENT_A, 3, false)).await.unwrap();
    app.clone().oneshot(upload_request(&token, CLIENT_A, 1, true)).await.unwrap();

    // A future cutoff deletes everything unconsumed for this device.
    let future = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    let resp = app
        .clone()
        .oneshot(delete_request(&token, CLIENT_A, Some(&future)))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(deleted_count(resp).await, 4);

    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM key_packages WHERE user_id = ?")
        .bind(&user_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
async fn test_delete_keeps_consumed_and_other_devices_and_validates_input() {
    let (app, pool) = setup_test_app().await;

    register_user(&app, "alice_keep", "password123", None).await;
    let (_, login_a) = login_user(&app, "alice_keep", "password123", CLIENT_A, None).await;
    let token_a = login_a["session_token"].as_str().unwrap().to_string();
    let (_, login_b) = login_user(&app, "alice_keep", "password123", CLIENT_B, None).await;
    let token_b = login_b["session_token"].as_str().unwrap().to_string();

    app.clone().oneshot(upload_request(&token_a, CLIENT_A, 1, false)).await.unwrap();
    app.clone().oneshot(upload_request(&token_b, CLIENT_B, 1, false)).await.unwrap();

    // Consume the CLIENT_A package.
    sqlx::query("UPDATE key_packages SET consumed = 1 WHERE client_id = ?")
        .bind(CLIENT_A)
        .execute(&pool)
        .await
        .unwrap();

    // A past cutoff deletes nothing.
    let past = (chrono::Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
    let resp = app
        .clone()
        .oneshot(delete_request(&token_a, CLIENT_A, Some(&past)))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(deleted_count(resp).await, 0);

    // A client id that belongs to another account is rejected...
    let other_client = "client_c_123456789";
    sqlx::query("INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_bob', 'INV_BOB', 10, 0)")
        .execute(&pool)
        .await
        .unwrap();
    register_user(&app, "bob_keep", "password123", Some("INV_BOB")).await;
    let resp = app.clone().oneshot(delete_request(&token_a, other_client, None)).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    // ...and so is a malformed one or an invalid cutoff.
    let resp = app.clone().oneshot(delete_request(&token_a, "short", None)).await.unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let resp = app
        .clone()
        .oneshot(delete_request(&token_a, CLIENT_A, Some("not-a-date")))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // Without a cutoff, consumed packages are kept and only CLIENT_A's go.
    let resp = app.clone().oneshot(delete_request(&token_a, CLIENT_A, None)).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(deleted_count(resp).await, 0);

    let other: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM key_packages WHERE client_id = ?")
        .bind(CLIENT_B)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(other, 1);
}
