mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use common::{login_user, register_user, setup_test_app};
use ed25519_dalek::{Signer, SigningKey};
use opaque_ke::{ClientRegistration, ClientRegistrationFinishParameters, RegistrationResponse};
use rand::rngs::OsRng;
use rand::RngCore;
use serde_json::{json, Value};
use server::opaque::DefaultCipherSuite;
use server::routes::password_change::rotation_payload;
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const OLD_PASSWORD: &str = "old_password-1234";
const NEW_PASSWORD: &str = "new_password-5678";

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn signing_key() -> SigningKey {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    SigningKey::from_bytes(&bytes)
}

async fn post_rotation_start(app: &axum::Router, token: &str, registration_request: &str) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/password/change/start")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::from(json!({ "registration_request": registration_request }).to_string()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

async fn post_rotation_finish(app: &axum::Router, token: &str, body: Value) -> StatusCode {
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/password/change/finish")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::from(body.to_string()))
        .unwrap();
    app.clone().oneshot(request).await.unwrap().status()
}

struct Rotation {
    upload: Vec<u8>,
    rotation_id: String,
    new_key: SigningKey,
}

async fn start_rotation(app: &axum::Router, token: &str) -> Rotation {
    let mut rng = OsRng;
    let client_start = ClientRegistration::<DefaultCipherSuite>::start(&mut rng, NEW_PASSWORD.as_bytes())
        .expect("registration start");
    let (status, body) =
        post_rotation_start(app, token, &STANDARD.encode(client_start.message.serialize())).await;
    eprintln!("start body: {body:?}");
    assert_eq!(status, StatusCode::OK);

    let rotation_id = body["rotation_id"].as_str().unwrap().to_string();
    let response_bytes = STANDARD
        .decode(body["registration_response"].as_str().unwrap())
        .unwrap();
    let registration_response =
        RegistrationResponse::<DefaultCipherSuite>::deserialize(&response_bytes).unwrap();
    let client_finish = client_start
        .state
        .finish(&mut rng, NEW_PASSWORD.as_bytes(), registration_response, ClientRegistrationFinishParameters::default())
        .expect("registration finish");

    Rotation {
        upload: client_finish.message.serialize().to_vec(),
        rotation_id,
        new_key: signing_key(),
    }
}

fn signed_finish(rotation: &Rotation, user_id: &str, old_key: &SigningKey, new_key: &SigningKey) -> Value {
    let upload_hash: [u8; 32] = Sha256::digest(&rotation.upload).into();
    let payload = rotation_payload(user_id, new_key.verifying_key().as_bytes(), &upload_hash, &rotation.rotation_id);
    json!({
        "rotation_id": rotation.rotation_id,
        "registration_upload": STANDARD.encode(&rotation.upload),
        "new_identity_pubkey": b64(new_key.verifying_key().as_bytes()),
        "old_signature": b64(&old_key.sign(&payload).to_bytes()),
        "new_signature": b64(&new_key.sign(&payload).to_bytes())
    })
}

#[tokio::test]
async fn password_change_rotates_identity_and_revokes_sessions() {
    let (app, pool) = setup_test_app().await;
    let username = "alice_pwchange";
    let user_id = register_user(&app, username, OLD_PASSWORD, None).await;

    let old_key = signing_key();
    sqlx::query("UPDATE users SET identity_pubkey = ? WHERE id = ?")
        .bind(b64(old_key.verifying_key().as_bytes()))
        .bind(&user_id)
        .execute(&pool)
        .await
        .unwrap();

    let session = server::session::create_session(&pool, &user_id, None, 30)
        .await
        .unwrap();

    let rotation = start_rotation(&app, &session.raw).await;
    let finish = signed_finish(&rotation, &user_id, &old_key, &rotation.new_key);
    assert_eq!(post_rotation_finish(&app, &session.raw, finish).await, StatusCode::NO_CONTENT);

    // Identity updated, sessions revoked.
    let stored: String = sqlx::query_scalar("SELECT identity_pubkey FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, b64(rotation.new_key.verifying_key().as_bytes()));

    let open_sessions: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE user_id = ? AND revoked_at IS NULL")
            .bind(&user_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(open_sessions, 0);

    // The old password no longer logs in; the new one does.
    let new_pubkey = b64(rotation.new_key.verifying_key().as_bytes());
    let (old_status, _) = login_user(&app, username, OLD_PASSWORD, "client-web-e2e-01", Some(&new_pubkey)).await;
    assert_ne!(old_status, StatusCode::OK);
    let (new_status, new_body) = login_user(&app, username, NEW_PASSWORD, "client-web-e2e-01", Some(&new_pubkey)).await;
    eprintln!("new login body: {new_body:?}");
    assert_eq!(new_status, StatusCode::OK);
}

#[tokio::test]
async fn password_change_rejects_a_bad_signature_without_changing_anything() {
    let (app, pool) = setup_test_app().await;
    let username = "alice_pwchange_bad";
    let user_id = register_user(&app, username, OLD_PASSWORD, None).await;

    let old_key = signing_key();
    sqlx::query("UPDATE users SET identity_pubkey = ? WHERE id = ?")
        .bind(b64(old_key.verifying_key().as_bytes()))
        .bind(&user_id)
        .execute(&pool)
        .await
        .unwrap();
    let session = server::session::create_session(&pool, &user_id, None, 30)
        .await
        .unwrap();
    let before: Vec<u8> = sqlx::query_scalar("SELECT opaque_registration FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_one(&pool)
        .await
        .unwrap();

    let rotation = start_rotation(&app, &session.raw).await;
    let attacker = signing_key();
    let finish = signed_finish(&rotation, &user_id, &attacker, &rotation.new_key);
    assert_eq!(
        post_rotation_finish(&app, &session.raw, finish).await,
        StatusCode::BAD_REQUEST
    );

    let after: Vec<u8> = sqlx::query_scalar("SELECT opaque_registration FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after);
}

#[tokio::test]
async fn kt_rotation_leaves_chain_to_the_previous_leaf() {
    let (_app, pool) = setup_test_app().await;
    let user_id = "kt_user";
    let username_token = "kt_token";
    sqlx::query("INSERT INTO users (id, username_token, opaque_registration, identity_pubkey) VALUES (?, ?, X'00', ?)")
        .bind(user_id)
        .bind(username_token)
        .bind("first")
        .execute(&pool)
        .await
        .unwrap();
    let first_hash = server::key_transparency::merkle::leaf_hash(username_token, "first");
    sqlx::query("INSERT INTO key_transparency_log (user_id, username_token, identity_pubkey, leaf_hash) VALUES (?, ?, ?, ?)")
        .bind(user_id)
        .bind(username_token)
        .bind("first")
        .bind(&first_hash[..])
        .execute(&pool)
        .await
        .unwrap();

    let first_leaf: i64 = sqlx::query_scalar("SELECT MAX(leaf_index) FROM key_transparency_log WHERE user_id = ?")
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .unwrap();

    let mut tx = pool.begin().await.unwrap();
    let leaf = server::key_transparency::log::append_user_rotation_leaf(
        &mut tx, user_id, username_token, "second", "password-rotation",
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let (reason, previous): (String, i64) = sqlx::query_as(
        "SELECT reason, previous_leaf_index FROM key_transparency_log WHERE leaf_index = ?",
    )
    .bind(leaf)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(reason, "password-rotation");
    assert_eq!(previous, first_leaf);
}
