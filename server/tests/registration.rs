mod common;

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
    Router,
};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use common::{fetch_and_solve_altcha, obtain_username_token, setup_test_app};
use opaque_ke::{ClientRegistration, ClientRegistrationFinishParameters, RegistrationResponse};
use rand::rngs::OsRng;
use serde_json::{json, Value};
use server::opaque::DefaultCipherSuite;
use server::roles;
use tower::ServiceExt;

async fn do_register_with_proof(
    app: &Router,
    username: &str,
    password: &str,
    invite_code: Option<&str>,
    invite_ticket: Option<&str>,
) -> (StatusCode, Value) {
    let altcha1 = if invite_ticket.is_some() {
        None
    } else {
        Some(fetch_and_solve_altcha(app).await)
    };
    let lookup_token = obtain_username_token(app, username).await;

    let mut rng = OsRng;
    let client_start =
        ClientRegistration::<DefaultCipherSuite>::start(&mut rng, password.as_bytes())
            .expect("ClientRegistration::start failed");

    let reg_req_b64 = STANDARD.encode(client_start.message.serialize());

    let start_body = if let Some(ticket) = invite_ticket {
        json!({
            "lookup_token": lookup_token,
            "registration_request": reg_req_b64,
            "invite_ticket": ticket,
        })
    } else {
        json!({
            "lookup_token": lookup_token,
            "registration_request": reg_req_b64,
            "altcha": altcha1,
        })
    };
    let req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register/start")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(start_body.to_string()))
        .unwrap();

    let resp1 = app.clone().oneshot(req1).await.unwrap();
    let status1 = resp1.status();
    let body_bytes1 = axum::body::to_bytes(resp1.into_body(), usize::MAX)
        .await
        .unwrap();
    let json1: Value = serde_json::from_slice(&body_bytes1).unwrap_or(json!({}));

    if status1 != StatusCode::OK {
        return (status1, json1);
    }

    let reg_id = json1["registration_id"]
        .as_str()
        .expect("missing registration_id");
    let reg_resp_b64 = json1["registration_response"]
        .as_str()
        .expect("missing registration_response");

    let reg_resp_bytes = STANDARD
        .decode(reg_resp_b64)
        .or_else(|_| URL_SAFE_NO_PAD.decode(reg_resp_b64))
        .unwrap();
    let reg_resp = RegistrationResponse::<DefaultCipherSuite>::deserialize(&reg_resp_bytes)
        .expect("failed to deserialize registration response");

    let client_finish = client_start
        .state
        .finish(
            &mut rng,
            password.as_bytes(),
            reg_resp,
            ClientRegistrationFinishParameters::default(),
        )
        .expect("ClientRegistration::finish failed");

    let upload_b64 = STANDARD.encode(client_finish.message.serialize());

    let finish_body = if let Some(ticket) = invite_ticket {
        json!({
            "registration_id": reg_id,
            "registration_upload": upload_b64,
            "invite_code": invite_code,
            "invite_ticket": ticket,
        })
    } else {
        let altcha2 = fetch_and_solve_altcha(app).await;
        json!({
            "registration_id": reg_id,
            "registration_upload": upload_b64,
            "invite_code": invite_code,
            "altcha": altcha2,
        })
    };
    let req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register/finish")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(finish_body.to_string()))
        .unwrap();

    let resp2 = app.clone().oneshot(req2).await.unwrap();
    let status2 = resp2.status();
    let body_bytes2 = axum::body::to_bytes(resp2.into_body(), usize::MAX)
        .await
        .unwrap();
    let json2: Value = serde_json::from_slice(&body_bytes2).unwrap_or(json!({}));

    (status2, json2)
}

async fn do_register(
    app: &Router,
    username: &str,
    password: &str,
    invite_code: Option<&str>,
) -> (StatusCode, Value) {
    do_register_with_proof(app, username, password, invite_code, None).await
}

async fn capabilities(app: &Router) -> Value {
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/capabilities")
        .body(Body::empty())
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn bootstrap_registration_succeeds_without_invite() {
    let (app, pool) = setup_test_app().await;

    // Initially no users
    assert!(!roles::has_any_users(&pool).await.unwrap());

    let (status, body) = do_register(&app, "alice", "password123", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["username_token"], obtain_username_token(&app, "alice").await);
    assert_eq!(body["is_owner"], true);

    let user_id = body["user_id"].as_str().expect("missing user_id");

    // Check that user exists with owner role
    let has_owner = roles::user_has_permission(&pool, user_id, "*")
        .await
        .unwrap();
    assert!(has_owner);
}

#[tokio::test]
async fn second_user_requires_invite() {
    let (app, pool) = setup_test_app().await;

    // First user succeeds as owner
    let (status1, _) = do_register(&app, "alice", "password123", None).await;
    assert_eq!(status1, StatusCode::OK);

    // Second registration without invite fails with 403
    let (status2, body2) = do_register(&app, "bob", "password456", None).await;
    assert_eq!(status2, StatusCode::FORBIDDEN);
    assert_eq!(body2["error"], "invalid or expired invite");

    // Insert valid invite row directly into DB
    sqlx::query(
        "INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv1', 'INVITE123', 1, 0)",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Retry second registration with invite code
    let (status3, body3) = do_register(&app, "bob", "password456", Some("INVITE123")).await;
    assert_eq!(status3, StatusCode::OK);
    assert_eq!(body3["username_token"], obtain_username_token(&app, "bob").await);
    assert_eq!(body3["is_owner"], false);

    // Assert current_uses incremented to 1
    let current_uses: i64 =
        sqlx::query_scalar("SELECT current_uses FROM server_invites WHERE code = 'INVITE123'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(current_uses, 1);
}

#[tokio::test]
async fn expired_invite_is_rejected() {
    let (app, pool) = setup_test_app().await;

    // First user
    do_register(&app, "alice", "password123", None).await;

    // Insert expired invite (expires_at in past)
    sqlx::query(
        "INSERT INTO server_invites (id, code, max_uses, current_uses, expires_at) VALUES ('inv_exp', 'EXPIRED123', 1, 0, datetime('now', '-1 day'))",
    )
    .execute(&pool)
    .await
    .unwrap();

    let (status, body) = do_register(&app, "bob", "password456", Some("EXPIRED123")).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"], "invalid or expired invite");
}

#[tokio::test]
async fn revoked_invite_is_rejected() {
    let (app, pool) = setup_test_app().await;

    // First user
    do_register(&app, "alice", "password123", None).await;

    // Insert revoked invite
    sqlx::query(
        "INSERT INTO server_invites (id, code, max_uses, current_uses, revoked_at) VALUES ('inv_rev', 'REVOKED123', 1, 0, datetime('now'))",
    )
    .execute(&pool)
    .await
    .unwrap();

    let (status, body) = do_register(&app, "bob", "password456", Some("REVOKED123")).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"], "invalid or expired invite");
}

#[tokio::test]
async fn exhausted_invite_is_rejected() {
    let (app, pool) = setup_test_app().await;

    // First user
    do_register(&app, "alice", "password123", None).await;

    // Insert exhausted invite (max_uses = 1, current_uses = 1)
    sqlx::query(
        "INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_exh', 'EXHAUSTED123', 1, 1)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let (status, body) = do_register(&app, "bob", "password456", Some("EXHAUSTED123")).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"], "invalid or expired invite");
}

#[tokio::test]
async fn capabilities_advertise_invite_requirement_after_owner_bootstrap() {
    let (app, _pool) = setup_test_app().await;
    assert_eq!(capabilities(&app).await["registration"]["invite_required"], false);
    let (status, _) = do_register(&app, "alice", "password123", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(capabilities(&app).await["registration"]["invite_required"], true);
}

#[tokio::test]
async fn invite_validation_requires_altcha_and_issues_single_use_ticket() {
    let (app, pool) = setup_test_app().await;
    let (status1, _) = do_register(&app, "alice", "password123", None).await;
    assert_eq!(status1, StatusCode::OK);

    sqlx::query(
        "INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES ('inv_ticket', 'TICKET1', 1, 0)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let post_validate = |body: Value| {
        Request::builder()
            .method("POST")
            .uri("/api/v1/invites/validate")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };

    let no_altcha = app
        .clone()
        .oneshot(post_validate(json!({ "code": "TICKET1" })))
        .await
        .unwrap();
    assert_eq!(no_altcha.status(), StatusCode::BAD_REQUEST);
    let no_altcha_body: Value = serde_json::from_slice(
        &axum::body::to_bytes(no_altcha.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(no_altcha_body["error"], "altcha_required");

    let bad_altcha = app
        .clone()
        .oneshot(post_validate(json!({
            "code": "TICKET1",
            "altcha": "invalid_base64_payload_here"
        })))
        .await
        .unwrap();
    assert_eq!(bad_altcha.status(), StatusCode::BAD_REQUEST);
    let bad_altcha_body: Value = serde_json::from_slice(
        &axum::body::to_bytes(bad_altcha.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(bad_altcha_body["error"], "invalid_altcha");

    let altcha = fetch_and_solve_altcha(&app).await;
    let validated = app
        .clone()
        .oneshot(post_validate(json!({ "code": "TICKET1", "altcha": altcha })))
        .await
        .unwrap();
    assert_eq!(validated.status(), StatusCode::OK);
    let validated_body: Value = serde_json::from_slice(
        &axum::body::to_bytes(validated.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(validated_body["valid"], true);
    let ticket = validated_body["invite_ticket"]
        .as_str()
        .expect("missing invite_ticket")
        .to_string();

    // Registration with the ticket needs no second ALTCHA solve and consumes the invite.
    let (status2, body2) = do_register_with_proof(
        &app,
        "bob",
        "password456",
        Some("TICKET1"),
        Some(&ticket),
    )
    .await;
    assert_eq!(status2, StatusCode::OK, "{body2}");
    assert_eq!(body2["is_owner"], false);
    let current_uses: i64 =
        sqlx::query_scalar("SELECT current_uses FROM server_invites WHERE code = 'TICKET1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(current_uses, 1);

    // The ticket is single-use and cannot satisfy another registration start.
    let (status_replay, body_replay) =
        do_register_with_proof(&app, "carol", "password789", Some("TICKET1"), Some(&ticket)).await;
    assert_eq!(status_replay, StatusCode::BAD_REQUEST);
    assert_eq!(body_replay["error"], "invalid_invite_ticket");
}

#[tokio::test]
async fn duplicate_username_returns_409() {
    let (app, _pool) = setup_test_app().await;

    // First registration for alice
    let (status1, _) = do_register(&app, "alice", "password123", None).await;
    assert_eq!(status1, StatusCode::OK);

    // Second registration attempt for alice
    let altcha = fetch_and_solve_altcha(&app).await;
    let mut rng = OsRng;
    let client_start = ClientRegistration::<DefaultCipherSuite>::start(&mut rng, b"password123")
        .expect("ClientRegistration::start failed");
    let reg_req_b64 = STANDARD.encode(client_start.message.serialize());

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register/start")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "lookup_token": obtain_username_token(&app, "alice").await,
                "registration_request": reg_req_b64,
                "altcha": altcha,
            })
            .to_string(),
        ))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body_bytes).unwrap();
    assert_eq!(body["error"], "username_taken");
}

#[tokio::test]
async fn invalid_registration_id_returns_400() {
    let (app, _pool) = setup_test_app().await;

    let altcha = fetch_and_solve_altcha(&app).await;

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register/finish")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "registration_id": "nonexistent_id",
                "registration_upload": STANDARD.encode(b"dummy"),
                "invite_code": null,
                "altcha": altcha,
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
    assert_eq!(body["error"], "unknown_registration_id");
}

#[tokio::test]
async fn lookup_token_validation() {
    let (app, _pool) = setup_test_app().await;

    let long_token = "a".repeat(87);
    let invalid_tokens = vec!["a", "has spaces", "has/slash", "ab", long_token.as_str()];

    for invalid_token in invalid_tokens {
        let altcha = fetch_and_solve_altcha(&app).await;
        let req = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/register/start")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "lookup_token": invalid_token,
                    "registration_request": STANDARD.encode(b"dummy_req"),
                    "altcha": altcha,
                })
                .to_string(),
            ))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::BAD_REQUEST,
            "Token '{}' should have failed validation",
            invalid_token
        );
    }
}
