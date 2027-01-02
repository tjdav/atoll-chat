use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::elliptic_curve::sec1::ToEncodedPoint;
use rand::rngs::OsRng;
use std::sync::Arc;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use server::config::Config;
use server::push::delivery::DeliveryCoordinator;
use server::push::subscriptions::{
    register_subscription, validate_unifiedpush_endpoint, RegisterRequest,
};
use server::push::vapid::VapidKeys;
use sqlx::SqlitePool;

mod common;

fn dummy_p256dh() -> String {
    let secret = p256::SecretKey::random(&mut OsRng);
    let public = secret.public_key().to_encoded_point(false);
    URL_SAFE_NO_PAD.encode(public.as_bytes())
}

fn dummy_auth() -> String {
    let mut bytes = [0u8; 16];
    rand::RngCore::fill_bytes(&mut OsRng, &mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

async fn setup_user(pool: &SqlitePool, user_id: &str, username: &str) {
    let mut token_bytes = [0u8; 64];
    let user_bytes = username.as_bytes();
    let len = user_bytes.len().min(64);
    token_bytes[..len].copy_from_slice(&user_bytes[..len]);
    let token = URL_SAFE_NO_PAD.encode(token_bytes);
    sqlx::query(
        "INSERT INTO users (id, username_token, opaque_registration, identity_pubkey) VALUES (?, ?, X'00', '')",
    )
    .bind(user_id)
    .bind(token)
    .execute(pool)
    .await
    .unwrap();
}

async fn setup_room(pool: &SqlitePool, room_id: &str, owner_id: &str) {
    sqlx::query("INSERT INTO rooms (id, owner_id) VALUES (?, ?)")
        .bind(room_id)
        .bind(owner_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'owner')")
        .bind(room_id)
        .bind(owner_id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO room_epochs (room_id, epoch, sequence) VALUES (?, 0, 0)")
        .bind(room_id)
        .execute(pool)
        .await
        .unwrap();
}

async fn add_member(pool: &SqlitePool, room_id: &str, user_id: &str) {
    sqlx::query("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'member')")
        .bind(room_id)
        .bind(user_id)
        .execute(pool)
        .await
        .unwrap();
}

#[test]
fn unifiedpush_endpoint_must_match_configured_ntfy_server() {
    assert!(validate_unifiedpush_endpoint(
        "https://ntfy.example.com/up/abc",
        "https://ntfy.example.com"
    )
    .is_ok());
    assert!(validate_unifiedpush_endpoint(
        "https://ntfy.sh/up/abc",
        "https://ntfy.example.com"
    )
    .is_err());
    assert!(validate_unifiedpush_endpoint(
        "http://ntfy.example.com/up/abc",
        "https://ntfy.example.com"
    )
    .is_err());
}

#[tokio::test]
async fn test_unifiedpush_subscription_dispatches_encrypted_web_push() {
    let pool = common::setup_test_db().await;
    let mock_server = MockServer::start().await;

    Mock::given(method("POST"))
        .and(path("/up/sub1"))
        .respond_with(ResponseTemplate::new(201))
        .expect(1)
        .mount(&mock_server)
        .await;

    let mut config = Config::test_default();
    config.push_enabled = true;
    config.push_delivery_enabled = true;
    config.push_ntfy_url = Some(mock_server.uri());

    let vapid_keys = VapidKeys::load_or_generate(&pool, &config)
        .await
        .unwrap()
        .map(Arc::new)
        .unwrap();
    let coordinator = DeliveryCoordinator::new(pool.clone(), &config, vapid_keys)
        .await
        .unwrap();

    assert!(coordinator.has_sender("unifiedpush"));
    assert!(coordinator.has_sender("web"));
    assert!(!coordinator.has_sender("android"));

    setup_user(&pool, "user-a", "alice").await;
    setup_user(&pool, "user-b", "bob").await;
    setup_room(&pool, "room-up", "user-a").await;
    add_member(&pool, "room-up", "user-b").await;

    register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "unifiedpush".to_string(),
            device_id: None,
            endpoint: Some(format!("{}/up/sub1", mock_server.uri())),
            p256dh: Some(dummy_p256dh()),
            auth: Some(dummy_auth()),
            push_token: None,
            notification_preview_key: None,
            notification_previews_enabled: None,
            voip_token: None,
            browser_id: None,
            user_agent: None,
        },
    )
    .await
    .unwrap();

    coordinator
        .dispatch_message_notification("room-up", "user-a")
        .await;
}
