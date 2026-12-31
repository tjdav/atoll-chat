use serde_json::json;
use std::collections::HashMap;
use server::config::Config;
use server::push::delivery::DeliveryCoordinator;
use server::push::subscriptions::{register_subscription, RegisterRequest};
use server::push::vapid::VapidKeys;
use sqlx::SqlitePool;
use std::sync::Arc;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

mod common;

const RSA_PRIVATE_KEY: &str = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCyy6CREL6/k47T\n5/g9UE7UN184i7G7tT47otbeRjwZFKs+laPJ0C302tg848QxkrCJ9+B6RYGT+dKq\nJ3CVqh5ndIeHO/HEZPxIjyzE8It7SoahcKq+PP8x2wKvvFGK4adXeK0e/x6GN8tm\n2ySH76yzYdeaPZQPJ+uQBegZBhwEHNQHlYfygDwwZV0aiIfGhkupP2X32LVauyL1\nAeWNrYD4Bu6vMa0XBTCHRmd1jXfj3VPXL9RLmDZl8vNEemVu3TKS/qs9uKS2xECP\n6PpA8aLzP8BBk6T+2gmFr04seL3o1PWjwfcGRUGljIHsCaRWxsD8HPQJ4eKZ/FRM\nUNY3z59RAgMBAAECgf95SlSivw6nknJR+WDC4g1ClE2vDmqD7BqhBNa+nZF8x4i5\nQXTbHglkZxGfkjkwvVJa8M0CJXoXPbgBC2r/chMuG4nVM9UkZggUhmGDOFYRotJc\nsmch/D8ikxrqHIE0td/PzGL6TsIQ9ciw/fjKPs0+43ZfgWaaNs/r5BXk4+rIM6Po\ndTiVpVk6XFY/uUWmWJDY/NE7fBFbjuTAHdCx89gfqJpobS6JkmiqiZ/rAVYSWVAj\njV6OL+GXhnDsQMkhzA8fK/sQ+WzGdW70X6i85Sv5G8FCYwD+KGfKqgeqdq8WxM87\ncr7xOMrLF3VXqbGqm+fXRb90Y/mHWAOvGwm8dAECgYEA3ENodXTxcqsCs4uSQqK7\nk40G0ZNM+U4KuA2dhjgCZc7etKw2TaIByry0mFDh9RbNUavqmpnrPWENJ+9fRKiS\nyLmV/Q0Br70G1wlfkDFDvNmrwzkTMNaGRHkgjqbnY2JK5XoOhTdn9wqo9D6113T3\nIRlEgo2ZnL7NY586JPji1ZECgYEAz83bzp6s2+MsRWeQSAddUZ8XK2iF4xmGSA20\nHz5s5AQOGIA8WKGZV66kDV245PXRh5eRnsGP1H4oFGBd5EK6p2OiBM99uePM1AiK\neZ7U2YTGBFpZvU1usvFuFv05YBlH4P2W+lKY5GEUUZUSZTXg9jGxP8TMzJvRw24E\nbimQTcECgYEA1tUEYHOUP+Rd+SLroAS68Xo+qVCDZjHhMI1PFCcy53uzKgNB38xg\n9Q3DE0DocrUvwzXr16jCkZZET6wgfoXwzMh+a1cxSugScNBanff++oZQClRzzFGg\nmc6Om7RcwUmQhWvcF8DnrUN/cOJtV91kYKsVcESODBzplP4rpv39uJECgYEAnVqK\nqWjqCA97xIppbMF23omTZ+FcEN2RGxqVXFtO5VJUwiTIjWzAyu6Jdz2S9n1VzlDt\nicOUgBmPi+506pXE9V+yneXolEx1G9Hj2bh2AMhTkZRBA+GQg5vh+zKAsc4y6aHd\nI2xMLhN86VHyfgVQddynFVyWoBEVw+CZJjn+9YECgYEA0RAztKxklLT6Y2+hQGvc\nYT0/0qOFBl7Re7VsjfvVX/3dvquXdcu3zLDnd5shlthIHPkKVR6SNX6XN3sHl7dJ\nbGRFNO/y12jzddQcDpAqIIne0GwrZLZUvO61FDkNdKMuTz1qpqw+h3D4fkYtkHM6\nWDPTJJnpkNvnukVsNAaT2Kk=\n-----END PRIVATE KEY-----";

fn synthetic_fcm_sa(token_uri: &str) -> String {
    json!({
        "type": "service_account",
        "project_id": "native-push-project",
        "private_key": RSA_PRIVATE_KEY,
        "client_email": "test@native-push-project.iam.gserviceaccount.com",
        "token_uri": token_uri
    })
    .to_string()
}

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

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

#[tokio::test]
async fn test_android_subscription_dispatches_to_fcm() {
    let pool = common::setup_test_db().await;
    let mock_server = MockServer::start().await;

    Mock::given(method("POST"))
        .and(path("/oauth2/token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": "native-oauth-token",
            "token_type": "Bearer",
            "expires_in": 3600
        })))
        .mount(&mock_server)
        .await;

    Mock::given(method("POST"))
        .and(path("/v1/projects/native-push-project/messages:send"))
        .and(header("Authorization", "Bearer native-oauth-token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"name": "msg1"})))
        .expect(1)
        .mount(&mock_server)
        .await;

    let token_uri = format!("{}/oauth2/token", mock_server.uri());
    let sa_json = synthetic_fcm_sa(&token_uri);

    let mut config = Config::test_default();
    config.push_enabled = true;
    config.push_delivery_enabled = true;
    config.push_fcm_service_account_json = Some(sa_json);
    config.push_gateway_url = Some(mock_server.uri());

    let vapid_keys = VapidKeys::load_or_generate(&pool, &config)
        .await
        .unwrap()
        .map(Arc::new)
        .unwrap();

    let coordinator = DeliveryCoordinator::new(pool.clone(), &config, vapid_keys)
        .await
        .unwrap();

    assert!(coordinator.has_sender("android"));
    assert!(coordinator.has_sender("web"));
    assert!(!coordinator.has_sender("ios"));

    setup_user(&pool, "user-a", "alice").await;
    setup_user(&pool, "user-b", "bob").await;
    setup_room(&pool, "room-native", "user-a").await;
    add_member(&pool, "room-native", "user-b").await;

    register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "android".to_string(),
            device_id: None,
            endpoint: None,
            p256dh: None,
            auth: None,
            push_token: Some("android-device-push-token-123".to_string()),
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
        .dispatch_message_notification("room-native", "user-a")
        .await;
}

#[tokio::test]
async fn test_fcm_unregistered_deletes_subscription() {
    let pool = common::setup_test_db().await;
    let mock_server = MockServer::start().await;

    Mock::given(method("POST"))
        .and(path("/oauth2/token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": "token1",
            "token_type": "Bearer",
            "expires_in": 3600
        })))
        .mount(&mock_server)
        .await;

    Mock::given(method("POST"))
        .and(path("/v1/projects/native-push-project/messages:send"))
        .respond_with(ResponseTemplate::new(404).set_body_json(json!({
            "error": { "code": 404, "status": "UNREGISTERED" }
        })))
        .expect(1)
        .mount(&mock_server)
        .await;

    let sa_json = synthetic_fcm_sa(&format!("{}/oauth2/token", mock_server.uri()));

    let mut config = Config::test_default();
    config.push_enabled = true;
    config.push_delivery_enabled = true;
    config.push_fcm_service_account_json = Some(sa_json);
    config.push_gateway_url = Some(mock_server.uri());

    let vapid_keys = VapidKeys::load_or_generate(&pool, &config)
        .await
        .unwrap()
        .map(Arc::new)
        .unwrap();

    let coordinator = DeliveryCoordinator::new(pool.clone(), &config, vapid_keys)
        .await
        .unwrap();

    setup_user(&pool, "user-a", "alice").await;
    setup_user(&pool, "user-b", "bob").await;
    setup_room(&pool, "room-native", "user-a").await;
    add_member(&pool, "room-native", "user-b").await;

    let sub = register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "android".to_string(),
            device_id: None,
            endpoint: None,
            p256dh: None,
            auth: None,
            push_token: Some("android-device-push-token-expired".to_string()),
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
        .dispatch_message_notification("room-native", "user-a")
        .await;

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM push_subscriptions WHERE id = ?")
        .bind(&sub.id)
        .fetch_one(&pool)
        .await
        .unwrap();

    assert_eq!(count, 0);
}

#[tokio::test]
async fn test_recent_session_suppresses_fcm_until_window_elapses() {
    let pool = common::setup_test_db().await;
    let mock_server = MockServer::start().await;

    Mock::given(method("POST"))
        .and(path("/oauth2/token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": "native-oauth-token",
            "token_type": "Bearer",
            "expires_in": 3600
        })))
        .mount(&mock_server)
        .await;

    Mock::given(method("POST"))
        .and(path("/v1/projects/native-push-project/messages:send"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"name": "msg1"})))
        .expect(1)
        .mount(&mock_server)
        .await;

    let token_uri = format!("{}/oauth2/token", mock_server.uri());
    let sa_json = synthetic_fcm_sa(&token_uri);

    let mut config = Config::test_default();
    config.push_enabled = true;
    config.push_delivery_enabled = true;
    config.push_fcm_service_account_json = Some(sa_json);
    config.push_gateway_url = Some(mock_server.uri());
    config.push_suppression_window_secs = 30;

    let vapid_keys = VapidKeys::load_or_generate(&pool, &config)
        .await
        .unwrap()
        .map(Arc::new)
        .unwrap();

    let coordinator = DeliveryCoordinator::new(pool.clone(), &config, vapid_keys)
        .await
        .unwrap();

    setup_user(&pool, "user-a", "alice").await;
    setup_user(&pool, "user-b", "bob").await;
    setup_room(&pool, "room-suppressed", "user-a").await;
    add_member(&pool, "room-suppressed", "user-b").await;

    sqlx::query(
        "INSERT INTO devices (id, user_id, client_id, platform) VALUES ('device-1', 'user-b', 'client_device-1', 'android')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO sessions (id, token_hash, user_id, device_id, created_at, expires_at, last_seen_at) \
         VALUES ('sess-1', 'hash_1', 'user-b', 'device-1', datetime('now'), datetime('now', '+30 days'), datetime('now'))",
    )
    .execute(&pool)
    .await
    .unwrap();

    register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "android".to_string(),
            device_id: Some("device-1".to_string()),
            endpoint: None,
            p256dh: None,
            auth: None,
            push_token: Some("android-device-push-token-suppressed".to_string()),
            notification_preview_key: None,
            notification_previews_enabled: None,
            voip_token: None,
            browser_id: None,
            user_agent: None,
        },
    )
    .await
    .unwrap();

    // A session seen within the window suppresses the push (the app is still
    // active; realtime delivers instead).
    coordinator
        .dispatch_message_notification("room-suppressed", "user-a")
        .await;

    // Once the device has been inactive past the window, FCM delivery runs.
    sqlx::query("UPDATE sessions SET last_seen_at = datetime('now', '-120 seconds') WHERE id = 'sess-1'")
        .execute(&pool)
        .await
        .unwrap();

    coordinator
        .dispatch_message_notification("room-suppressed", "user-a")
        .await;
}


#[tokio::test]
async fn test_call_notification_dispatches_encrypted_preview_and_action_token() {
    let pool = common::setup_test_db().await;
    let mock_server = MockServer::start().await;

    Mock::given(method("POST"))
        .and(path("/oauth2/token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": "native-oauth-token",
            "token_type": "Bearer",
            "expires_in": 3600
        })))
        .mount(&mock_server)
        .await;

    Mock::given(method("POST"))
        .and(path("/v1/projects/native-push-project/messages:send"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"name": "call-msg"})))
        .expect(1)
        .mount(&mock_server)
        .await;

    let sa_json = synthetic_fcm_sa(&format!("{}/oauth2/token", mock_server.uri()));
    let mut config = Config::test_default();
    config.push_enabled = true;
    config.push_delivery_enabled = true;
    config.push_fcm_service_account_json = Some(sa_json);
    config.push_gateway_url = Some(mock_server.uri());
    let vapid_keys = VapidKeys::load_or_generate(&pool, &config)
        .await
        .unwrap()
        .map(Arc::new)
        .unwrap();
    let coordinator = DeliveryCoordinator::new(pool.clone(), &config, vapid_keys)
        .await
        .unwrap();

    setup_user(&pool, "user-a", "alice").await;
    setup_user(&pool, "user-b", "bob").await;
    setup_room(&pool, "room-call", "user-a").await;
    add_member(&pool, "room-call", "user-b").await;

    let sub = register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "android".to_string(),
            device_id: None,
            endpoint: None,
            p256dh: None,
            auth: None,
            push_token: Some("android-device-call-token".to_string()),
            notification_preview_key: Some("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtest".to_string()),
            notification_previews_enabled: None,
            voip_token: None,
            browser_id: None,
            user_agent: None,
        },
    )
    .await
    .unwrap();

    let mut previews = HashMap::new();
    previews.insert(sub.id.clone(), "encrypted-preview".to_string());
    coordinator
        .dispatch_call_notification("call-1", "room-call", "video", "user-a", &previews)
        .await;

    let requests = mock_server.received_requests().await.unwrap();
    let fcm = requests
        .iter()
        .find(|r| r.url.path().contains("messages:send"))
        .expect("FCM send request");
    let body = String::from_utf8(fcm.body.clone()).unwrap();
    let value: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["message"]["data"]["type"], "call");
    assert_eq!(value["message"]["data"]["call_id"], "call-1");
    assert_eq!(value["message"]["data"]["room_id"], "room-call");
    assert_eq!(value["message"]["data"]["mode"], "video");
    assert_eq!(value["message"]["data"]["encrypted_payload"], "encrypted-preview");
    assert_eq!(value["message"]["data"]["subscription_id"], sub.id);
    assert!(value["message"]["data"]["action_token"].as_str().unwrap().len() >= 32);
    assert!(value["message"].get("notification").is_none());

    let token_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM call_action_tokens WHERE call_id = ?")
        .bind("call-1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(token_count, 1);
}


async fn setup_fcm_delivery() -> (sqlx::SqlitePool, wiremock::MockServer, DeliveryCoordinator, String) {
    let pool = common::setup_test_db().await;
    let mock_server = MockServer::start().await;

    Mock::given(method("POST"))
        .and(path("/oauth2/token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": "native-oauth-token",
            "token_type": "Bearer",
            "expires_in": 3600
        })))
        .mount(&mock_server)
        .await;

    Mock::given(method("POST"))
        .and(path("/v1/projects/native-push-project/messages:send"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"name": "msg"})))
        .expect(1)
        .mount(&mock_server)
        .await;

    let sa_json = synthetic_fcm_sa(&format!("{}/oauth2/token", mock_server.uri()));
    let mut config = Config::test_default();
    config.push_enabled = true;
    config.push_delivery_enabled = true;
    config.push_fcm_service_account_json = Some(sa_json);
    config.push_gateway_url = Some(mock_server.uri());
    let vapid_keys = VapidKeys::load_or_generate(&pool, &config)
        .await
        .unwrap()
        .map(Arc::new)
        .unwrap();
    let coordinator = DeliveryCoordinator::new(pool.clone(), &config, vapid_keys)
        .await
        .unwrap();

    setup_user(&pool, "user-a", "alice").await;
    setup_user(&pool, "user-b", "bob").await;
    setup_room(&pool, "room-message", "user-a").await;
    add_member(&pool, "room-message", "user-b").await;
    (pool, mock_server, coordinator, "room-message".to_string())
}

#[tokio::test]
async fn test_message_notification_dispatches_encrypted_preview_to_enabled_subscription() {
    let (pool, mock_server, coordinator, room_id) = setup_fcm_delivery().await;
    let sub = register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "android".to_string(),
            device_id: None,
            endpoint: None,
            p256dh: None,
            auth: None,
            push_token: Some("android-message-token".to_string()),
            notification_preview_key: Some("message-public-key".to_string()),
            notification_previews_enabled: Some(true),
            voip_token: None,
            browser_id: None,
            user_agent: None,
        },
    )
    .await
    .unwrap();

    let mut previews = HashMap::new();
    previews.insert(sub.id.clone(), "message-ciphertext".to_string());
    coordinator
        .dispatch_message_notification_with_previews(&room_id, "user-a", Some("preview-1"), &previews)
        .await;

    let requests = mock_server.received_requests().await.unwrap();
    let fcm = requests
        .iter()
        .find(|r| r.url.path().contains("messages:send"))
        .expect("FCM send request");
    let body: serde_json::Value = serde_json::from_slice(&fcm.body).unwrap();
    assert!(body["message"].get("notification").is_none());
    assert_eq!(body["message"]["data"]["type"], "message");
    assert_eq!(body["message"]["data"]["title"], "Atoll Chat");
    assert_eq!(body["message"]["data"]["body"], "New message");
    assert_eq!(body["message"]["data"]["encrypted_payload"], "message-ciphertext");
    assert_eq!(body["message"]["data"]["preview_id"], "preview-1");
    assert_eq!(body["message"]["data"]["subscription_id"], sub.id);
    assert_eq!(body["message"]["android"]["ttl"], "86400s");
}

#[tokio::test]
async fn test_message_notification_omits_preview_for_disabled_subscription() {
    let (pool, mock_server, coordinator, room_id) = setup_fcm_delivery().await;
    register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "android".to_string(),
            device_id: None,
            endpoint: None,
            p256dh: None,
            auth: None,
            push_token: Some("android-message-token-disabled".to_string()),
            notification_preview_key: Some("message-public-key".to_string()),
            notification_previews_enabled: Some(false),
            voip_token: None,
            browser_id: None,
            user_agent: None,
        },
    )
    .await
    .unwrap();

    // Even if the sender includes ciphertext for the subscription id, the
    // server drops it when the recipient disabled previews.
    let sub_id: String = sqlx::query_scalar(
        "SELECT id FROM push_subscriptions WHERE user_id = 'user-b' AND platform = 'android'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let mut previews = HashMap::new();
    previews.insert(sub_id, "should-not-leave-server".to_string());
    coordinator
        .dispatch_message_notification_with_previews(&room_id, "user-a", Some("preview-2"), &previews)
        .await;

    let requests = mock_server.received_requests().await.unwrap();
    let fcm = requests
        .iter()
        .find(|r| r.url.path().contains("messages:send"))
        .expect("FCM send request");
    let body: serde_json::Value = serde_json::from_slice(&fcm.body).unwrap();
    assert_eq!(body["message"]["data"]["type"], "message");
    assert_eq!(body["message"]["data"]["encrypted_payload"], "");
    assert!(body["message"]["data"].get("preview_id").is_none());
}


#[tokio::test]
async fn test_account_preview_switch_removes_message_preview_from_fcm_payload() {
    let (pool, mock_server, coordinator, room_id) = setup_fcm_delivery().await;
    let sub = register_subscription(
        &pool,
        RegisterRequest {
            user_id: "user-b".to_string(),
            platform: "android".to_string(),
            device_id: None,
            endpoint: None,
            p256dh: None,
            auth: None,
            push_token: Some("android-account-preview-off".to_string()),
            notification_preview_key: Some("message-public-key".to_string()),
            notification_previews_enabled: Some(true),
            voip_token: None,
            browser_id: None,
            user_agent: None,
        },
    )
    .await
    .unwrap();

    server::push::set_notification_previews(&pool, "user-b", false)
        .await
        .unwrap();
    let mut previews = HashMap::new();
    previews.insert(sub.id.clone(), "must-not-be-delivered".to_string());
    coordinator
        .dispatch_message_notification_with_previews(
            &room_id,
            "user-a",
            Some("preview-account-off"),
            &previews,
        )
        .await;

    let requests = mock_server.received_requests().await.unwrap();
    let fcm = requests
        .iter()
        .find(|r| r.url.path().contains("messages:send"))
        .expect("FCM send request");
    let body: serde_json::Value = serde_json::from_slice(&fcm.body).unwrap();
    assert_eq!(body["message"]["data"]["encrypted_payload"], "");
    assert!(body["message"]["data"].get("preview_id").is_none());
}
