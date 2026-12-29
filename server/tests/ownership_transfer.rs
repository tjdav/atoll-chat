mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use common::{login_user, register_user, setup_test_app};
use serde_json::Value;
use tower::ServiceExt;

struct User {
    id: String,
    token: String,
}

async fn create_user(app: &Router, pool: &sqlx::SqlitePool, name: &str) -> User {
    let invite = format!("INV-{name}");
    if name != "alice" {
        sqlx::query("INSERT INTO server_invites (id, code, max_uses, current_uses) VALUES (?, ?, 1, 0)")
            .bind(format!("inv_{name}"))
            .bind(&invite)
            .execute(pool)
            .await
            .unwrap();
    }
    let id = register_user(app, name, "password123", if name == "alice" { None } else { Some(&invite) }).await;
    let client = format!("client_{name}_1234567890");
    let (_, login) = login_user(app, name, "password123", &client, None).await;
    common::seed_last_resort_key_package(pool, &id).await;
    User {
        id,
        token: login["session_token"].as_str().unwrap().to_string(),
    }
}

async fn post_json(app: &Router, path: &str, token: &str, body: &str) -> StatusCode {
    let req = Request::builder()
        .method("POST")
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {}", token))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    app.clone().oneshot(req).await.unwrap().status()
}

async fn create_room(app: &Router, token: &str) -> String {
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
    room["id"].as_str().unwrap().to_string()
}

async fn member_role(pool: &sqlx::SqlitePool, room_id: &str, user_id: &str) -> Option<String> {
    sqlx::query_scalar("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
        .bind(room_id)
        .bind(user_id)
        .fetch_optional(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_transfer_is_initiated_accepted_and_cancelled() {
    let (app, pool) = setup_test_app().await;
    let alice = create_user(&app, &pool, "alice").await;
    let bob = create_user(&app, &pool, "bob").await;
    let carol = create_user(&app, &pool, "carol").await;

    let room_id = create_room(&app, &alice.token).await;
    for member in [&bob, &carol] {
        let status = post_json(
            &app,
            &format!("/api/v1/rooms/{room_id}/members"),
            &alice.token,
            &format!("{{\"user_id\":\"{}\"}}", member.id),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
    }

    // Only the owner may initiate.
    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership"),
        &bob.token,
        &format!("{{\"user_id\":\"{}\"}}", alice.id),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Initiate, then a non-target cannot accept.
    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership"),
        &alice.token,
        &format!("{{\"user_id\":\"{}\"}}", bob.id),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership/accept"),
        &carol.token,
        "",
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // The target accepts: roles and rooms.owner_id swap.
    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership/accept"),
        &bob.token,
        "",
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    assert_eq!(member_role(&pool, &room_id, &bob.id).await.as_deref(), Some("owner"));
    assert_eq!(member_role(&pool, &room_id, &alice.id).await.as_deref(), Some("member"));
    let owner_id: String = sqlx::query_scalar("SELECT owner_id FROM rooms WHERE id = ?")
        .bind(&room_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(owner_id, bob.id);

    // No pending transfer left.
    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership/accept"),
        &alice.token,
        "",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Initiate again (Bob -> Alice) and cancel as the initiator.
    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership"),
        &bob.token,
        &format!("{{\"user_id\":\"{}\"}}", alice.id),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership/cancel"),
        &bob.token,
        "",
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    assert_eq!(member_role(&pool, &room_id, &bob.id).await.as_deref(), Some("owner"));
    let status = post_json(
        &app,
        &format!("/api/v1/rooms/{room_id}/transfer-ownership/cancel"),
        &bob.token,
        "",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
