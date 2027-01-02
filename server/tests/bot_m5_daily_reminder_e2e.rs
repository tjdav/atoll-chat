mod common;

use axum::http::{Method, StatusCode};
use bobtail_engine::config::EngineConfig;
use bot_runtime::config::RuntimeConfig;
use bot_runtime::engine::RuntimeEngine;
use bot_runtime::server_api::RuntimeJob;
use common::bot_helpers::*;
use serde_json::{json, Value};
use sqlx::Row;

#[tokio::test]
async fn daily_reminder_build_schedule_fire_and_post_e2e() {
    let engine_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let engine_addr = engine_listener.local_addr().unwrap();
    let mut engine_cfg = EngineConfig::test_default();
    engine_cfg.service_token = Some("engine-secret".into());
    let engine_app = bobtail_engine::router(engine_cfg);
    tokio::spawn(async move {
        let _ = axum::serve(engine_listener, engine_app).await;
    });
    let engine_url = format!("http://{engine_addr}");

    let (app, pool) = {
        let engine_url = engine_url.clone();
        let (app, pool, _) = common::setup_test_app_with_custom_config(move |cfg| {
            cfg.bot.bots_enabled = true;
            cfg.bot.capsules_enabled = true;
            cfg.bot.runtime_enrollment_token = Some("test-runtime-token".into());
            cfg.bot.engine_available = true;
            cfg.bot.engine_url = Some(engine_url.clone());
            cfg.bot.engine_service_token = Some("engine-secret".into());
            cfg.bot.max_timers_per_bot = 20;
        })
        .await;
        (app, pool)
    };
    let server_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server_addr = server_listener.local_addr().unwrap();
    let server_app = app.clone();
    tokio::spawn(async move {
        let _ = axum::serve(server_listener, server_app).await;
    });

    let (_owner_id, owner_token) = register_and_login(&app, "botremindere2eowner").await;
    let room_id = create_room(&app, &owner_token).await;
    let slots = json!({
        "cron": "30 8 * * 1-5",
        "timezone": "Europe/Paris",
        "message": "Standup at 8:30"
    });

    let (status, matched) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/match",
        Some(&owner_token),
        Some(json!({ "intent": "remind me every day", "locale": "en-US" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{matched}");
    assert_eq!(matched["kind"], "match");
    assert_eq!(matched["recipeId"], "daily-reminder");

    let (status, composed) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/compose",
        Some(&owner_token),
        Some(json!({ "intent": "remind me every day", "recipeId": "daily-reminder", "slots": slots })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    let draft_id = composed["draftId"].as_str().unwrap().to_string();
    let (status, preview) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/preview",
        Some(&owner_token),
        Some(json!({ "draft_id": draft_id, "locale": "en-US" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");

    let dir = tempfile::tempdir().unwrap();
    let mut engine = RuntimeEngine::from_config(RuntimeConfig {
        server_url: format!("http://{server_addr}"),
        runtime_id: Some("rt_reminder_e2e".into()),
        enrollment_token: Some("test-runtime-token".into()),
        master_key: [41u8; 32],
        keystore_path: dir.path().join("runtime.enc"),
        poll_interval_ms: 50,
        heartbeat_interval_ms: 15000,
        max_steps_per_event: 1000,
        max_nodes: 200,
        max_depth: 20,
        mls_content_enabled: false,
    })
    .unwrap();
    engine.ensure_enrolled().await.unwrap();

    let (status, deployed) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules",
        Some(&owner_token),
        Some(json!({
            "name": "Daily Reminder",
            "handle": "daily-reminder",
            "draft_id": draft_id
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{deployed}");
    let capsule_id = deployed["id"].as_str().unwrap().to_string();
    let bot_id = deployed["bot_id"].as_str().unwrap().to_string();
    let row = sqlx::query(
        "SELECT id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.provision_bot' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let payload: Value = serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: row.get("id"),
            kind: "runtime.provision_bot".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: None,
            payload,
        })
        .await
        .unwrap();

    let (status, compiled) = request_json(
        &app,
        Method::POST,
        "/api/v1/capsules/build/compile",
        Some(&owner_token),
        Some(json!({
            "recipeId": "daily-reminder",
            "slots": slots,
            "capsuleId": capsule_id,
            "handle": "daily-reminder",
            "name": "Daily Reminder"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["kind"], "compiled", "{compiled}");
    let manifest = compiled["manifest"].clone();
    let (status, version_resp) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions"),
        Some(&owner_token),
        Some(manifest),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{version_resp}");
    let (status, activated) = request_json(
        &app,
        Method::POST,
        &format!("/api/v1/capsules/{capsule_id}/versions/1.0.0/activate"),
        Some(&owner_token),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{activated}");
    let act_row = sqlx::query(
        "SELECT id, capsule_version_id, payload_json FROM runtime_jobs WHERE bot_id = ? AND kind = 'runtime.activate_capsule_version' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let act_payload: Value =
        serde_json::from_str(&act_row.get::<String, _>("payload_json")).unwrap();
    engine
        .handle_job(RuntimeJob {
            id: act_row.get("id"),
            kind: "runtime.activate_capsule_version".into(),
            bot_id: Some(bot_id.clone()),
            capsule_version_id: act_row.get("capsule_version_id"),
            payload: act_payload,
        })
        .await
        .unwrap();

    grant_all(
        &app,
        &owner_token,
        &room_id,
        &capsule_id,
        &["manage_schedules", "post_message"],
    )
    .await;
    let processed = engine.sync_bot_events(&bot_id).await.unwrap();
    assert!(processed >= 1, "runtime processed {processed} events");

    let timer_row = sqlx::query(
        "SELECT id, name, kind, schedule_when, timezone, scope_kind, scope_key, next_fire_at FROM bot_timers WHERE bot_id = ? AND status = 'active'",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(timer_row.get::<Option<String>, _>("name").as_deref(), Some("daily-reminder"));
    assert_eq!(timer_row.get::<String, _>("kind"), "recurring");
    assert_eq!(timer_row.get::<String, _>("schedule_when"), "30 8 * * 1-5");
    assert_eq!(timer_row.get::<Option<String>, _>("timezone").as_deref(), Some("Europe/Paris"));
    assert_eq!(timer_row.get::<String, _>("scope_kind"), "room");
    assert_eq!(timer_row.get::<String, _>("scope_key"), room_id);
    let timer_id: String = timer_row.get("id");
    let next_fire_at: chrono::DateTime<chrono::Utc> = timer_row.get("next_fire_at");

    let signing_key = server::bot_signing::ServerSigningKey::ephemeral();
    engine.set_server_signing_key(signing_key.public_key_b64());
    let fired =
        server::bot::timers::fire_due_timers_with(&pool, &signing_key, next_fire_at)
            .await
            .unwrap();
    assert_eq!(fired, vec![timer_id.clone()]);
    let processed = engine.sync_bot_events(&bot_id).await.unwrap();
    assert!(processed >= 1, "runtime processed {processed} timer events");

    let event_payload: String = sqlx::query_scalar(
        "SELECT envelope_json FROM bot_events WHERE bot_id = ? AND event_type = 'bot.timer_fired' ORDER BY seq DESC LIMIT 1",
    )
    .bind(&bot_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let envelope: Value = serde_json::from_str(&event_payload).unwrap();
    assert_eq!(envelope["payload"]["name"], "daily-reminder");

    let message_row = sqlx::query(
        "SELECT sender_type, bot_id, content_type, bot_signature, ciphertext FROM room_messages WHERE room_id = ? AND sender_type = 'bot' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&room_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(message_row.get::<String, _>("sender_type"), "bot");
    assert_eq!(message_row.get::<String, _>("bot_id"), bot_id);
    assert_eq!(message_row.get::<String, _>("content_type"), "application");
    assert!(!message_row.get::<Option<String>, _>("bot_signature").unwrap_or_default().is_empty());
    let ciphertext: Vec<u8> = message_row.get("ciphertext");
    assert!(!ciphertext.is_empty());
}
