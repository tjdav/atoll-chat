mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use common::{create_test_user_and_session, setup_test_app};
use serde_json::{json, Value};
use tower::ServiceExt;

fn authed(method: &str, uri: &str, token: &str, body: Option<Value>) -> Request<Body> {
    let builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {}", token));
    match body {
        Some(value) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(value.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

async fn body_json(resp: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap_or(json!({}))
}

#[tokio::test]
async fn test_01_passkey_routes_require_authentication() {
    let (app, _pool) = setup_test_app().await;

    for req in [
        Request::builder()
            .method("GET")
            .uri("/api/v1/users/me/passkeys")
            .body(Body::empty())
            .unwrap(),
        Request::builder()
            .method("POST")
            .uri("/api/v1/users/me/passkeys/register/start")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap(),
        Request::builder()
            .method("DELETE")
            .uri("/api/v1/users/me/passkeys/whatever")
            .body(Body::empty())
            .unwrap(),
    ] {
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn test_02_register_start_returns_creation_options() {
    let (app, pool) = setup_test_app().await;
    let (token, user_id) = create_test_user_and_session(&app, &pool).await;

    let resp = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/register/start",
            &token,
            Some(json!({ "name": "Laptop" })),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let json = body_json(resp).await;

    assert!(json["ceremony_id"].as_str().unwrap().len() >= 16);
    let public_key = &json["options"]["publicKey"];
    assert_eq!(public_key["rp"]["id"], "localhost");
    assert_eq!(public_key["rp"]["name"], "Atoll Chat");
    assert!(public_key["challenge"].is_string());
    assert_eq!(public_key["user"]["name"], user_id);
    assert!(public_key["user"]["id"].is_string());
    assert_eq!(public_key["excludeCredentials"], json!([]));
}

#[tokio::test]
async fn test_03_register_finish_rejects_unknown_ceremony() {
    let (app, pool) = setup_test_app().await;
    let (token, _user_id) = create_test_user_and_session(&app, &pool).await;

    let resp = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/register/finish",
            &token,
            Some(json!({ "ceremony_id": "does-not-exist", "credential": {} })),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let json = body_json(resp).await;
    assert_eq!(json["error"], "invalid_or_expired_ceremony");
}

#[tokio::test]
async fn test_04_register_finish_rejects_invalid_credential() {
    let (app, pool) = setup_test_app().await;
    let (token, _user_id) = create_test_user_and_session(&app, &pool).await;

    let start = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/register/start",
            &token,
            Some(json!({})),
        ))
        .await
        .unwrap();
    let ceremony_id = body_json(start).await["ceremony_id"]
        .as_str()
        .unwrap()
        .to_string();

    let resp = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/register/finish",
            &token,
            Some(json!({ "ceremony_id": ceremony_id, "credential": {} })),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let json = body_json(resp).await;
    assert_eq!(json["error"], "invalid_passkey_credential");
}

#[tokio::test]
async fn test_05_registration_ceremony_is_user_bound_and_single_use() {
    let (app, pool) = setup_test_app().await;
    let (token_a, _user_a) = create_test_user_and_session(&app, &pool).await;
    let (token_b, _user_b) = create_test_user_and_session(&app, &pool).await;

    let start = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/register/start",
            &token_a,
            Some(json!({})),
        ))
        .await
        .unwrap();
    let ceremony_id = body_json(start).await["ceremony_id"]
        .as_str()
        .unwrap()
        .to_string();

    // Another account cannot finish A's ceremony...
    let cross = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/register/finish",
            &token_b,
            Some(json!({ "ceremony_id": ceremony_id, "credential": {} })),
        ))
        .await
        .unwrap();
    assert_eq!(cross.status(), StatusCode::BAD_REQUEST);

    // ...and the ceremony is consumed even by the failed attempt.
    let replay = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/register/finish",
            &token_a,
            Some(json!({ "ceremony_id": ceremony_id, "credential": {} })),
        ))
        .await
        .unwrap();
    assert_eq!(replay.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(replay).await["error"], "invalid_or_expired_ceremony");
}

#[tokio::test]
async fn test_06_list_and_delete_passkeys() {
    let (app, pool) = setup_test_app().await;
    let (token, user_id) = create_test_user_and_session(&app, &pool).await;

    let empty = app
        .clone()
        .oneshot(authed("GET", "/api/v1/users/me/passkeys", &token, None))
        .await
        .unwrap();
    assert_eq!(empty.status(), StatusCode::OK);
    assert_eq!(body_json(empty).await["passkeys"], json!([]));

    sqlx::query(
        "INSERT INTO passkey_credentials (id, user_id, credential_id, passkey, name) VALUES ('pk_1', ?, X'0102', '{}', 'Laptop')",
    )
    .bind(&user_id)
    .execute(&pool)
    .await
    .unwrap();

    let listed = app
        .clone()
        .oneshot(authed("GET", "/api/v1/users/me/passkeys", &token, None))
        .await
        .unwrap();
    let json = body_json(listed).await;
    assert_eq!(json["passkeys"].as_array().unwrap().len(), 1);
    assert_eq!(json["passkeys"][0]["id"], "pk_1");
    assert_eq!(json["passkeys"][0]["name"], "Laptop");

    let deleted = app
        .clone()
        .oneshot(authed("DELETE", "/api/v1/users/me/passkeys/pk_1", &token, None))
        .await
        .unwrap();
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);

    let missing = app
        .clone()
        .oneshot(authed("DELETE", "/api/v1/users/me/passkeys/pk_1", &token, None))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_07_assert_requires_auth_and_registered_passkeys() {
    let (app, pool) = setup_test_app().await;

    let unauth = Request::builder()
        .method("POST")
        .uri("/api/v1/users/me/passkeys/assert/start")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(unauth).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );

    let (token, _user_id) = create_test_user_and_session(&app, &pool).await;
    let no_passkeys = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/assert/start",
            &token,
            None,
        ))
        .await
        .unwrap();
    assert_eq!(no_passkeys.status(), StatusCode::BAD_REQUEST);
    assert_eq!(body_json(no_passkeys).await["error"], "no_passkeys");

    let unknown = app
        .clone()
        .oneshot(authed(
            "POST",
            "/api/v1/users/me/passkeys/assert/finish",
            &token,
            Some(json!({ "ceremony_id": "nope", "credential": {} })),
        ))
        .await
        .unwrap();
    assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        body_json(unknown).await["error"],
        "invalid_or_expired_ceremony"
    );
}

#[tokio::test]
async fn test_08_passkeys_gate_sensitive_actions_until_stepup() {
    let (app, pool) = setup_test_app().await;
    let (token, user_id) = create_test_user_and_session(&app, &pool).await;
    let session_id: String =
        sqlx::query_scalar("SELECT id FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1")
            .bind(&user_id)
            .fetch_one(&pool)
            .await
            .unwrap();

    let regenerate = || {
        authed(
            "POST",
            "/api/v1/users/me/recovery-codes/regenerate",
            &token,
            None,
        )
    };

    // No passkeys: the action is not gated.
    let allowed = app.clone().oneshot(regenerate()).await.unwrap();
    assert_eq!(allowed.status(), StatusCode::OK);

    // A registered passkey requires a recent assertion on this session.
    sqlx::query(
        "INSERT INTO passkey_credentials (id, user_id, credential_id, passkey, name) VALUES ('pk_gate', ?, X'0A0B', '{}', 'Laptop')",
    )
    .bind(&user_id)
    .execute(&pool)
    .await
    .unwrap();
    let gated = app.clone().oneshot(regenerate()).await.unwrap();
    assert_eq!(gated.status(), StatusCode::FORBIDDEN);
    assert_eq!(body_json(gated).await["error"], "passkey_required");

    // A fresh step-up unlocks it.
    sqlx::query("INSERT INTO passkey_stepups (session_id, user_id) VALUES (?, ?)")
        .bind(&session_id)
        .bind(&user_id)
        .execute(&pool)
        .await
        .unwrap();
    let unlocked = app.clone().oneshot(regenerate()).await.unwrap();
    assert_eq!(unlocked.status(), StatusCode::OK);

    // ...and it expires.
    sqlx::query("UPDATE passkey_stepups SET verified_at = datetime('now', '-10 minutes') WHERE session_id = ?")
        .bind(&session_id)
        .execute(&pool)
        .await
        .unwrap();
    let expired = app.clone().oneshot(regenerate()).await.unwrap();
    assert_eq!(expired.status(), StatusCode::FORBIDDEN);
}
