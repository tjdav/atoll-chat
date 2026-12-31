pub mod bot_helpers;
pub mod bot_mocks;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use opaque_ke::{
    ClientLogin, ClientLoginFinishParameters, ClientRegistration,
    ClientRegistrationFinishParameters, CredentialResponse, RegistrationResponse,
};
use rand::rngs::OsRng;
use serde_json::{json, Value};
use server::altcha::AltchaConfig;
use server::config::Config;
use server::login::LoginStore;
use server::passkeys::PasskeyStore;
use server::opaque::{DefaultCipherSuite, OpaqueServer};
use server::recovery::RecoveryStore;
use server::registration::RegistrationStore;
use server::AppState;
use sqlx::{sqlite::SqlitePoolOptions, SqlitePool};
use std::sync::Arc;
use tower::ServiceExt;
use voprf::{EvaluationElement, OprfClient, Ristretto255};

#[allow(dead_code)]
pub async fn setup_test_db() -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .expect("Failed to connect to in-memory DB");

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("Failed to run migrations on test DB");

    pool
}

#[allow(dead_code)]
pub async fn setup_test_app() -> (Router, SqlitePool) {
    let (app, pool, _) = setup_test_app_with_config(true, "auto", 100).await;
    (app, pool)
}

#[allow(dead_code)]
pub async fn setup_test_app_with_custom_config<F>(
    modify: F,
) -> (Router, SqlitePool, Arc<AltchaConfig>)
where
    F: FnOnce(&mut Config),
{
    let (app, pool, altcha_config, _) = setup_test_app_with_custom_config_full(modify).await;
    (app, pool, altcha_config)
}

#[allow(dead_code)]
pub async fn setup_test_app_with_custom_config_full<F>(
    modify: F,
) -> (Router, SqlitePool, Arc<AltchaConfig>, Arc<Config>)
where
    F: FnOnce(&mut Config),
{
    let temp_dir = std::env::temp_dir().join(format!("test_run_{}", ulid::Ulid::new()));
    let _ = std::fs::create_dir_all(&temp_dir);
    let db_path = temp_dir.join("app.db");
    let key_path = temp_dir.join("oprf.key");

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite:{}?mode=rwc", db_path.display()))
        .await
        .expect("Failed to connect to test DB");

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("Failed to run migrations on test DB");

    let opaque_server =
        Arc::new(OpaqueServer::load_or_generate(&key_path).expect("Failed to create OpaqueServer"));
    let registration_store = Arc::new(RegistrationStore::new());
    let login_store = Arc::new(LoginStore::new());
    let recovery_store = Arc::new(RecoveryStore::new());

    let mut config = Config {
        db_path: db_path.to_string_lossy().to_string(),
        opaque_oprf_key_path: key_path.to_str().unwrap().to_string(),
        altcha_enabled: true,
        altcha_hmac_secret: "auto".to_string(),
        altcha_cost: 100,
        cleanup_enabled: true,
        cleanup_startup_delay_secs: 30,
        storage_fs_path: temp_dir.join("attachments"),
        backup_path: temp_dir.join("backups"),
        ..Config::test_default()
    };

    modify(&mut config);

    let storage = server::build_storage(&config).expect("Failed to build test storage");

    let altcha_config = Arc::new(
        AltchaConfig::from_env(&config, &pool)
            .await
            .expect("Failed to init AltchaConfig"),
    );

    let config_arc = Arc::new(config);

    let server_hard_max = Arc::new(server::ServerHardMax {
        file_size_bytes: config_arc.max_file_size_bytes as i64,
        room_size: 1000,
        rooms_per_user: 500,
        devices_per_user: config_arc.server_max_devices_per_user as i64,
        keypackages_per_device: 50,
        message_size_bytes: 65536,
        attachment_retention_days: 365,
        call_max_participants: 50,
        reactions_per_message: 50,
        room_metadata_bytes: config_arc.server_max_room_metadata_bytes,
        edit_window_seconds: config_arc.server_max_edit_window_seconds,
    });

    let sockudo_config = server::SockudoConfig {
        http_base: if config_arc.websocket_url.is_empty() {
            "http://localhost:6001".to_string()
        } else {
            config_arc.websocket_url.clone()
        },
        app_id: "chat".to_string(),
        app_key: if config_arc.pusher_app_key.is_empty() {
            "test-key".to_string()
        } else {
            config_arc.pusher_app_key.clone()
        },
        app_secret: if config_arc.pusher_app_secret.is_empty() {
            "test-secret".to_string()
        } else {
            config_arc.pusher_app_secret.clone()
        },
        enable_client_events: true,
    };
    let room_events = server::events::RoomEventBroadcast::default();
    let publisher =
        Arc::new(server::Publisher::new(sockudo_config).with_room_events(room_events.clone()));

    let vapid_keys = server::push::vapid::VapidKeys::load_or_generate(&pool, &config_arc)
        .await
        .ok()
        .flatten()
        .map(Arc::new);

    let push_delivery = if config_arc.push_delivery_enabled {
        if let Some(keys) = vapid_keys.as_ref() {
            server::push::delivery::DeliveryCoordinator::new(
                pool.clone(),
                &config_arc,
                keys.clone(),
            )
            .await
            .ok()
            .map(Arc::new)
        } else {
            None
        }
    } else {
        None
    };

    let oprf_keys =
        server::oprf::OprfKeys::load(&opaque_server.setup).expect("Failed to load OprfKeys");
    let oprf = Arc::new(server::oprf::OprfEvaluator::new(&oprf_keys));
    let oprf_audit = Arc::new(server::oprf::OprfAuditCounter::new());

    let link_preview_keys =
        if config_arc.link_preview_proxy_enabled || config_arc.extension_proxy_enabled {
            match server::link_preview::LinkPreviewKeys::load_or_generate(
                &config_arc.link_preview_proxy_key_path,
            ) {
                Ok(k) => Some(Arc::new(k)),
                Err(e) => {
                    tracing::warn!("Failed to load or generate link preview keys: {}", e);
                    None
                }
            }
        } else {
            None
        };

    let session_types_state = server::sessions::init_session_types_state(
        config_arc.sessions_enabled,
        &config_arc.session_types_config_path,
        config_arc.server_max_session_participants,
        config_arc.server_max_sessions_per_room,
    );
    let session_types = Arc::new(server::sessions::SessionTypesStore::new(
        session_types_state,
    ));

    let hosting_mode_1 = config_arc
        .model_hosting_mode
        .parse()
        .unwrap_or(server::models::ModelHostingMode::Local);

    let models = Arc::new(server::models::ModelStore::new_with_mode_paths(
        hosting_mode_1,
        config_arc.stt_models_path.clone(),
        config_arc.tts_models_path.clone(),
        config_arc.native_stt_models_path.clone(),
        config_arc.model_external_base_url.clone(),
    ));
    if config_arc.model_hosting_enabled {
        models.load_initial();
    }

    let extension_proxy_blocklist =
        Arc::new(server::extensions_proxy::blocklist::init_blocklist_store(
            &config_arc.extension_proxy_deny_domains,
            &config_arc.extension_proxy_deny_domains_path,
        ));

    let state = AppState {

        pool: pool.clone(),
        opaque_server,
        registration_store,
        password_change_store: Arc::new(server::password_change::PasswordRotationStore::new()),
        login_store,
        passkey_store: PasskeyStore::new(),
        recovery_store,
        altcha_config: altcha_config.clone(),
        config: config_arc.clone(),
        server_hard_max,
        publisher,
        storage,
        backup_lock: Arc::new(tokio::sync::Mutex::new(())),
        oprf_rotation_lock: Arc::new(tokio::sync::Mutex::new(())),
        vapid_keys,
        push_delivery,
        oprf,
        oprf_audit,
        link_preview_keys,
        session_types,
        models,
        occupancy: server::sessions::OccupancyStore::new(),
        call_occupancy: server::calls::CallOccupancyStore::new(),
        extension_proxy_blocklist,
        bot_signing_key: std::sync::Arc::new(server::bot_signing::ServerSigningKey::ephemeral()),
        room_events,
    };

    let app = server::build_app(state);

    (app, pool, altcha_config, config_arc)
}

#[allow(dead_code)]
pub async fn setup_test_app_with_config(
    enabled: bool,
    hmac_secret: &str,
    cost: u32,
) -> (Router, SqlitePool, Arc<AltchaConfig>) {
    let temp_dir = std::env::temp_dir().join(format!("test_run_{}", ulid::Ulid::new()));
    let _ = std::fs::create_dir_all(&temp_dir);
    let db_path = temp_dir.join("app.db");
    let key_path = temp_dir.join("oprf.key");

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite:{}?mode=rwc", db_path.display()))
        .await
        .expect("Failed to connect to test DB");

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("Failed to run migrations on test DB");

    let opaque_server =
        Arc::new(OpaqueServer::load_or_generate(&key_path).expect("Failed to create OpaqueServer"));
    let registration_store = Arc::new(RegistrationStore::new());
    let login_store = Arc::new(LoginStore::new());
    let recovery_store = Arc::new(RecoveryStore::new());

    let config = Config {
        db_path: db_path.to_string_lossy().to_string(),
        opaque_oprf_key_path: key_path.to_str().unwrap().to_string(),
        altcha_enabled: enabled,
        altcha_hmac_secret: hmac_secret.to_string(),
        altcha_cost: cost,
        cleanup_enabled: true,
        cleanup_startup_delay_secs: 30,
        storage_fs_path: temp_dir.join("attachments"),
        backup_path: temp_dir.join("backups"),
        ..Config::test_default()
    };

    let storage = server::build_storage(&config).expect("Failed to build test storage");

    let altcha_config = Arc::new(
        AltchaConfig::from_env(&config, &pool)
            .await
            .expect("Failed to init AltchaConfig"),
    );

    let config_arc = Arc::new(config);

    let server_hard_max = Arc::new(server::ServerHardMax {
        file_size_bytes: config_arc.max_file_size_bytes as i64,
        room_size: 1000,
        rooms_per_user: 500,
        devices_per_user: config_arc.server_max_devices_per_user as i64,
        keypackages_per_device: 50,
        message_size_bytes: 65536,
        attachment_retention_days: 365,
        call_max_participants: 50,
        reactions_per_message: 50,
        room_metadata_bytes: config_arc.server_max_room_metadata_bytes,
        edit_window_seconds: config_arc.server_max_edit_window_seconds,
    });

    let sockudo_config = server::SockudoConfig {
        http_base: if config_arc.websocket_url.is_empty() {
            "http://localhost:6001".to_string()
        } else {
            config_arc.websocket_url.clone()
        },
        app_id: "chat".to_string(),
        app_key: if config_arc.pusher_app_key.is_empty() {
            "test-key".to_string()
        } else {
            config_arc.pusher_app_key.clone()
        },
        app_secret: if config_arc.pusher_app_secret.is_empty() {
            "test-secret".to_string()
        } else {
            config_arc.pusher_app_secret.clone()
        },
        enable_client_events: true,
    };
    let room_events = server::events::RoomEventBroadcast::default();
    let publisher =
        Arc::new(server::Publisher::new(sockudo_config).with_room_events(room_events.clone()));

    let vapid_keys = server::push::vapid::VapidKeys::load_or_generate(&pool, &config_arc)
        .await
        .ok()
        .flatten()
        .map(Arc::new);

    let push_delivery = if config_arc.push_delivery_enabled {
        if let Some(keys) = vapid_keys.as_ref() {
            server::push::delivery::DeliveryCoordinator::new(
                pool.clone(),
                &config_arc,
                keys.clone(),
            )
            .await
            .ok()
            .map(Arc::new)
        } else {
            None
        }
    } else {
        None
    };

    let oprf_keys =
        server::oprf::OprfKeys::load(&opaque_server.setup).expect("Failed to load OprfKeys");
    let oprf = Arc::new(server::oprf::OprfEvaluator::new(&oprf_keys));
    let oprf_audit = Arc::new(server::oprf::OprfAuditCounter::new());

    let link_preview_keys = if config_arc.link_preview_proxy_enabled {
        match server::link_preview::LinkPreviewKeys::load_or_generate(
            &config_arc.link_preview_proxy_key_path,
        ) {
            Ok(k) => Some(Arc::new(k)),
            Err(e) => {
                tracing::warn!("Failed to load or generate link preview keys: {}", e);
                None
            }
        }
    } else {
        None
    };

    let session_types_state = server::sessions::init_session_types_state(
        config_arc.sessions_enabled,
        &config_arc.session_types_config_path,
        config_arc.server_max_session_participants,
        config_arc.server_max_sessions_per_room,
    );
    let session_types = Arc::new(server::sessions::SessionTypesStore::new(
        session_types_state,
    ));

    let hosting_mode_2 = config_arc
        .model_hosting_mode
        .parse()
        .unwrap_or(server::models::ModelHostingMode::Local);

    let models = Arc::new(server::models::ModelStore::new_with_mode_paths(
        hosting_mode_2,
        config_arc.stt_models_path.clone(),
        config_arc.tts_models_path.clone(),
        config_arc.native_stt_models_path.clone(),
        config_arc.model_external_base_url.clone(),
    ));
    if config_arc.model_hosting_enabled {
        models.load_initial();
    }

    let extension_proxy_blocklist =
        Arc::new(server::extensions_proxy::blocklist::init_blocklist_store(
            &config_arc.extension_proxy_deny_domains,
            &config_arc.extension_proxy_deny_domains_path,
        ));

    let state = AppState {

        pool: pool.clone(),
        opaque_server,
        registration_store,
        password_change_store: Arc::new(server::password_change::PasswordRotationStore::new()),
        login_store,
        passkey_store: PasskeyStore::new(),
        recovery_store,
        altcha_config: altcha_config.clone(),
        config: config_arc.clone(),
        server_hard_max,
        publisher,
        storage,
        backup_lock: Arc::new(tokio::sync::Mutex::new(())),
        oprf_rotation_lock: Arc::new(tokio::sync::Mutex::new(())),
        vapid_keys,
        push_delivery,
        oprf,
        oprf_audit,
        link_preview_keys,
        session_types,
        models,
        occupancy: server::sessions::OccupancyStore::new(),
        call_occupancy: server::calls::CallOccupancyStore::new(),
        extension_proxy_blocklist,
        bot_signing_key: std::sync::Arc::new(server::bot_signing::ServerSigningKey::ephemeral()),
        room_events,
    };

    let app = server::build_app(state);

    (app, pool, altcha_config)
}

#[allow(dead_code)]
pub fn solve_test_challenge(challenge: &altcha::Challenge) -> String {
    let solution = altcha::solve_challenge(altcha::SolveChallengeOptions::new(challenge))
        .expect("solve should not fail")
        .expect("solution should be found");
    let payload = altcha::Payload {
        challenge: challenge.clone(),
        solution,
    };
    let json = serde_json::to_string(&payload).unwrap();
    STANDARD.encode(json)
}

#[allow(dead_code)]
pub async fn fetch_and_solve_altcha(app: &Router) -> String {
    let req = Request::builder()
        .method("GET")
        .uri("/api/v1/auth/register/challenge")
        .body(Body::empty())
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let challenge: altcha::Challenge = serde_json::from_slice(&body_bytes).unwrap();
    solve_test_challenge(&challenge)
}

#[allow(dead_code)]
pub async fn obtain_username_token(app: &Router, username: &str) -> String {
    let mut rng = OsRng;
    let client_blind = OprfClient::<Ristretto255>::blind(username.as_bytes(), &mut rng)
        .expect("OprfClient::blind failed");

    let blinded_b64 = STANDARD.encode(client_blind.message.serialize());

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/oprf/blind")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({ "blinded": blinded_b64 }).to_string()))
        .unwrap();

    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let body_bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let json: Value = serde_json::from_slice(&body_bytes).unwrap();
    let eval_b64 = json["evaluated"].as_str().unwrap();

    let eval_bytes = STANDARD
        .decode(eval_b64)
        .or_else(|_| URL_SAFE_NO_PAD.decode(eval_b64))
        .unwrap();

    let eval_element = EvaluationElement::<Ristretto255>::deserialize(&eval_bytes)
        .expect("deserialize EvaluationElement failed");

    let finalize_res = client_blind
        .state
        .finalize(username.as_bytes(), &eval_element)
        .expect("OprfClient::finalize failed");

    let hk =
        hkdf::Hkdf::<sha2::Sha256>::from_prk(&finalize_res).expect("valid PRK length for HKDF");
    let mut lookup_token_bytes = [0u8; 64];
    hk.expand(b"username-lookup-v1", &mut lookup_token_bytes)
        .expect("expand length ok");

    URL_SAFE_NO_PAD.encode(lookup_token_bytes)
}

#[allow(dead_code)]
pub async fn register_user(
    app: &Router,
    username: &str,
    password: &str,
    invite_code: Option<&str>,
) -> String {
    let username_token = obtain_username_token(app, username).await;
    let altcha1 = fetch_and_solve_altcha(app).await;

    let mut rng = OsRng;
    let client_start =
        ClientRegistration::<DefaultCipherSuite>::start(&mut rng, password.as_bytes())
            .expect("ClientRegistration::start failed");

    let reg_req_b64 = STANDARD.encode(client_start.message.serialize());

    let req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register/start")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "username_token": username_token,
                "registration_request": reg_req_b64,
                "altcha": altcha1,
            })
            .to_string(),
        ))
        .unwrap();

    let resp1 = app.clone().oneshot(req1).await.unwrap();
    assert_eq!(resp1.status(), StatusCode::OK);
    let body_bytes1 = axum::body::to_bytes(resp1.into_body(), usize::MAX)
        .await
        .unwrap();
    let json1: Value = serde_json::from_slice(&body_bytes1).unwrap();

    let reg_id = json1["registration_id"].as_str().unwrap();
    let reg_resp_b64 = json1["registration_response"].as_str().unwrap();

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

    let altcha2 = fetch_and_solve_altcha(app).await;

    let req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/register/finish")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "registration_id": reg_id,
                "registration_upload": upload_b64,
                "invite_code": invite_code,
                "altcha": altcha2,
            })
            .to_string(),
        ))
        .unwrap();

    let resp2 = app.clone().oneshot(req2).await.unwrap();
    assert_eq!(resp2.status(), StatusCode::OK);
    let body_bytes2 = axum::body::to_bytes(resp2.into_body(), usize::MAX)
        .await
        .unwrap();
    let json2: Value = serde_json::from_slice(&body_bytes2).unwrap();

    json2["user_id"].as_str().unwrap().to_string()
}

#[allow(dead_code)]
pub async fn login_user(
    app: &Router,
    username: &str,
    password: &str,
    client_id: &str,
    identity_pubkey: Option<&str>,
) -> (StatusCode, Value) {
    login_user_with_device_name(app, username, password, client_id, identity_pubkey, None).await
}

#[allow(dead_code)]
pub async fn login_user_with_device_name(
    app: &Router,
    username: &str,
    password: &str,
    client_id: &str,
    identity_pubkey: Option<&str>,
    encrypted_device_name: Option<&str>,
) -> (StatusCode, Value) {
    let username_token = obtain_username_token(app, username).await;

    let mut rng = OsRng;
    let client_start = ClientLogin::<DefaultCipherSuite>::start(&mut rng, password.as_bytes())
        .expect("ClientLogin::start failed");

    let cred_req_b64 = STANDARD.encode(client_start.message.serialize());

    let req1 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login/start")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "username_token": username_token,
                "credential_request": cred_req_b64,
                "client_id": client_id,
                "platform": "web",
            })
            .to_string(),
        ))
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

    let login_id = json1["login_id"].as_str().unwrap();
    let cred_resp_b64 = json1["credential_response"].as_str().unwrap();

    let cred_resp_bytes = STANDARD
        .decode(cred_resp_b64)
        .or_else(|_| URL_SAFE_NO_PAD.decode(cred_resp_b64))
        .unwrap();
    let cred_resp = CredentialResponse::<DefaultCipherSuite>::deserialize(&cred_resp_bytes)
        .expect("failed to deserialize credential_response");

    let client_finish_res = client_start.state.finish(
        &mut rng,
        password.as_bytes(),
        cred_resp,
        ClientLoginFinishParameters::default(),
    );

    let client_finish = match client_finish_res {
        Ok(cf) => cf,
        Err(_) => {
            // Client finish failed (e.g. wrong password)
            // Send invalid finalization message to server
            let dummy_finalization = STANDARD.encode([0u8; 32]);
            let req2 = Request::builder()
                .method("POST")
                .uri("/api/v1/auth/login/finish")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "login_id": login_id,
                        "credential_finalization": dummy_finalization,
                        "identity_pubkey": identity_pubkey,
                        "encrypted_device_name": encrypted_device_name,
                    })
                    .to_string(),
                ))
                .unwrap();

            let resp2 = app.clone().oneshot(req2).await.unwrap();
            let status2 = resp2.status();
            let body_bytes2 = axum::body::to_bytes(resp2.into_body(), usize::MAX)
                .await
                .unwrap();
            let json2: Value = serde_json::from_slice(&body_bytes2).unwrap_or(json!({}));
            return (status2, json2);
        }
    };

    let cred_fin_b64 = STANDARD.encode(client_finish.message.serialize());

    let req2 = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/login/finish")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "login_id": login_id,
                "credential_finalization": cred_fin_b64,
                "identity_pubkey": identity_pubkey,
                "encrypted_device_name": encrypted_device_name,
            })
            .to_string(),
        ))
        .unwrap();

    let resp2 = app.clone().oneshot(req2).await.unwrap();
    let status2 = resp2.status();
    let body_bytes2 = axum::body::to_bytes(resp2.into_body(), usize::MAX)
        .await
        .unwrap();
    let json2: Value = serde_json::from_slice(&body_bytes2).unwrap_or(json!({}));

    (status2, json2)
}

#[allow(dead_code)]
pub async fn create_test_user_and_session(_app: &Router, pool: &SqlitePool) -> (String, String) {
    let user_id = format!("u_{}", ulid::Ulid::new());
    let username_token = format!("tok_{}", ulid::Ulid::new());
    sqlx::query(
        "INSERT INTO users (id, username_token, opaque_registration, identity_pubkey) VALUES (?, ?, X'1234', 'pk_test')",
    )
    .bind(&user_id)
    .bind(&username_token)
    .execute(pool)
    .await
    .unwrap();

    sqlx::query("INSERT INTO user_seq (user_id, next_seq) VALUES (?, 1)")
        .bind(&user_id)
        .execute(pool)
        .await
        .unwrap();

    let token = server::session::create_session(pool, &user_id, None, 30)
        .await
        .unwrap();

    (token.raw, user_id)
}


/// Seeds one reusable last-resort KeyPackage per device so tests that only care
/// about room behavior can add members under the owner direct-add flow.
#[allow(dead_code)]
pub async fn seed_last_resort_key_package(pool: &SqlitePool, user_id: &str) {
    let devices: Vec<(String,)> =
        sqlx::query_as("SELECT client_id FROM devices WHERE user_id = ?")
            .bind(user_id)
            .fetch_all(pool)
            .await
            .unwrap_or_default();
    for (client_id,) in devices {
        sqlx::query(
            "INSERT INTO key_packages (id, user_id, client_id, cipher_suite, key_package, is_last_resort, consumed) VALUES (?, ?, ?, 1, X'0102', 1, 0)",
        )
        .bind(format!("test_lr_{}", ulid::Ulid::new()))
        .bind(user_id)
        .bind(&client_id)
        .execute(pool)
        .await
        .unwrap();
    }
}
