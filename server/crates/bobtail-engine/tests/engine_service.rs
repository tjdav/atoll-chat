use async_trait::async_trait;
use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bobtail_engine::config::EngineConfig;
use bobtail_engine::provider::{LlmProvider, ProviderError};
use bobtail_engine::ui::{DeterministicReviewer, UiReviewer};
use bobtail_engine::{router, router_with_reviewer, router_with_services};
use bot_proto::crypto::{open_json, CASCULE_CONFIG_INFO};
use bot_proto::test_profile::ServiceProfile;
use bot_runtime::keys::BotKeys;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

fn config_with_token(token: Option<&str>) -> EngineConfig {
    let mut cfg = EngineConfig::test_default();
    cfg.service_token = token.map(str::to_string);
    cfg
}

async fn call(
    app: &Router,
    method: Method,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header("x-bot-engine-token", t);
    }
    let req = match body {
        Some(b) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, value)
}

#[tokio::test]
async fn service_auth_catalog_match_and_compose() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, _) = call(&app, Method::GET, "/v1/catalog", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = call(&app, Method::GET, "/v1/catalog", Some("wrong"), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, catalog) =
        call(&app, Method::GET, "/v1/catalog", Some("engine-secret"), None).await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    assert_eq!(catalog["catalogVersion"], "1.0");
    assert!(catalog["primitives"].as_array().unwrap().len() >= 37);
    assert!(catalog["recipes"].as_array().unwrap().len() >= 3);
    let magic = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "magic-8-ball")
        .unwrap();
    assert_eq!(magic["label"], "Magic 8-Ball");
    assert_eq!(magic["intents"][0], "magic 8 ball");
    let (status, localized) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{localized}");
    let magic_fr = localized["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "magic-8-ball")
        .unwrap();
    assert_eq!(magic_fr["label"], "Boule magique");
    assert_eq!(magic_fr["intents"][0], "boule magique");
    let (status, matched_fr) = call(
        &app,
        Method::POST,
        "/v1/match",
        Some("engine-secret"),
        Some(json!({"intent": "boule magique", "locale": "fr-FR"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{matched_fr}");
    assert_eq!(matched_fr["recipeId"], "magic-8-ball");
    let interlock = catalog["primitives"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "interlock")
        .unwrap();
    assert_eq!(interlock["allowedPorts"], json!(["then", "else"]));
    assert_eq!(interlock["childrenPolicy"]["allowed"], false);
    assert_eq!(interlock["configSchema"]["properties"]["require"]["type"], "object");
    let command = catalog["primitives"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "expose-command")
        .unwrap();
    assert_eq!(command["childrenPolicy"]["allowed"], true);
    assert_eq!(command["configSchema"]["required"], json!(["name"]));
    let loop_primitive = catalog["primitives"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "loop")
        .unwrap();
    assert_eq!(loop_primitive["status"], "normative");
    for promoted_id in ["oauth-token", "calendar-check", "multi-source-reconcile", "stream-subscribe", "room-event"] {
        assert!(catalog["primitives"].as_array().unwrap().iter().any(|p| p["id"] == promoted_id), "missing {promoted_id}");
    }
    let device_cmd = catalog["primitives"].as_array().unwrap().iter().find(|p| p["id"] == "device-command").unwrap();
    assert_eq!(device_cmd["status"], "deferred");

    let (status, filtered) = call(
        &app,
        Method::GET,
        "/v1/catalog?capabilities=read_commands",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let recipe_ids: Vec<&str> = filtered["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert!(recipe_ids.contains(&"magic-8-ball"));
    assert!(recipe_ids.contains(&"echo-command"));
    assert!(!recipe_ids.contains(&"echo-operator"));

    let (status, games) = call(
        &app,
        Method::GET,
        "/v1/catalog?category=games",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{games}");
    let game_ids: Vec<&str> = games["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert!(game_ids.contains(&"high-score"));
    assert!(!game_ids.contains(&"magic-8-ball"));
    assert!(games["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["category"] == "games"));

    let (status, tagged) = call(
        &app,
        Method::GET,
        "/v1/catalog?category=fun&tag=dice",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{tagged}");
    let tagged_ids: Vec<&str> = tagged["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(tagged_ids, vec!["roll"]);

    // Matcher golden outcomes.
    for (intent, kind, recipe) in [
        ("magic 8 ball please tell me", "match", Some("magic-8-ball")),
        ("echo this message back", "match", Some("echo-command")),
        ("I need to talk to a human operator", "match", Some("echo-operator")),
        ("magic echo", "ambiguous", None),
        ("make me a sandwich", "refusal", None),
    ] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], kind, "intent={intent} result={matched}");
        if let Some(expected) = recipe {
            assert_eq!(matched["recipeId"], expected, "{matched}");
        }
    }

    // Tenant identifiers rejected.
    let (status, rejected) = call(
        &app,
        Method::POST,
        "/v1/match",
        Some("engine-secret"),
        Some(json!({"intent": "magic 8 ball", "userId": "u1"})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{rejected}");

    // Validation computes required capability closure for recipes.
    let magic_recipe = catalog["recipes"].as_array().unwrap().iter().find(|r| r["id"] == "magic-8-ball").unwrap();
    let recipe_body = call(&app, Method::GET, "/v1/recipes/magic-8-ball", Some("engine-secret"), None).await.1;
    let (status, validation) = call(&app, Method::POST, "/v1/validate", Some("engine-secret"), Some(json!({"recipe": recipe_body}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(validation["valid"], true);
    assert_eq!(validation["requiredCapabilities"], json!(["read_commands"]));
    let _ = magic_recipe;

    // Compose magic 8-ball.
    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"intent": "magic 8 ball", "recipeId": "magic-8-ball"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(composed["recipeId"], "magic-8-ball");
    assert_eq!(composed["capabilities"], json!(["read_commands"]));

    let (status, missing) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "does-not-exist"})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");
}

#[tokio::test]
async fn notes_recipe_matches_localizes_compiles_and_previews() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );

    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let notes_meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "notes")
        .expect("notes recipe in catalog");
    assert_eq!(notes_meta["label"], "Bloc-notes");
    assert!(notes_meta["intents"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i == "enregistrer une note"));

    for intent in ["save a note for standup", "enregistrer une note"] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], "notes", "intent={intent} result={matched}");
    }

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "notes",
            "capsuleId": "cap_notes_1",
            "botCommandPubkey": bot_pub,
            "handle": "notes",
            "name": "Notes"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    let manifest = &compiled["manifest"];
    let commands: Vec<&str> = manifest["commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].as_str().unwrap())
        .collect();
    assert!(commands.contains(&"save"));
    assert!(commands.contains(&"recall"));
    let caps: Vec<&str> = manifest["capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c.as_str().unwrap())
        .collect();
    assert!(caps.contains(&"read_commands"));
    assert!(caps.contains(&"manage_state"));

    let bundle = open_json::<Value>(
        &bot_keys.command_secret(),
        CASCULE_CONFIG_INFO,
        &serde_json::from_value(manifest["bot"]["encrypted"].clone()).unwrap(),
    )
    .unwrap();
    let nodes = bundle["ast"]["nodes"].as_array().unwrap();
    let save = nodes
        .iter()
        .find(|n| n["config"]["name"] == "save")
        .expect("save command in compiled AST");
    assert_eq!(save["children"][0]["type"], "keyed-store");
    assert_eq!(save["children"][0]["config"]["op"], "put");
    assert_eq!(save["children"][0]["config"]["scope"], "room");
    assert_eq!(save["children"][0]["config"]["namespace"], "notes");
    let recall = nodes
        .iter()
        .find(|n| n["config"]["name"] == "recall")
        .expect("recall command in compiled AST");
    assert!(recall["children"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["type"] == "branch"));

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "ast": compiled["ast"],
            "command": "save",
            "args": {"name": "deploy-url", "value": "https://deploy.example.com"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["synthetic"], true);
    let state_diffs = preview["stateDiffs"].as_array().unwrap();
    assert!(state_diffs.iter().any(|diff| {
        diff["op"] == "put"
            && diff["key"] == "room/preview_room/notes/note:deploy-url"
            && diff["value"]["value"] == "https://deploy.example.com"
    }));
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "command_result"
            && effect["payload"]["body"] == "Saved \"deploy-url\" to the room notes."
    }));

    let (status, missing) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "ast": compiled["ast"],
            "command": "recall",
            "args": {"name": "deploy-url"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{missing}");
    assert!(missing["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "command_result"
            && effect["payload"]["body"]
                == "No note named \"deploy-url\" was saved in this room."
    }));
}

#[tokio::test]
async fn daily_reminder_matches_localizes_resolves_slots_and_previews() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "daily-reminder")
        .expect("daily-reminder recipe in catalog");
    assert_eq!(meta["label"], "Rappel quotidien");

    for intent in ["remind me every day", "me rappeler chaque jour"] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], "daily-reminder");
    }

    let slots = json!({
        "cron": "30 8 * * 1-5",
        "timezone": "Europe/Paris",
        "message": "Standup at 8:30"
    });
    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "daily-reminder",
            "slots": slots
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    let handler = &composed["recipe"]["handlers"]["reminder"];
    assert_eq!(handler["type"], "schedule-task");
    assert_eq!(handler["config"]["name"], "daily-reminder");
    assert_eq!(
        handler["config"]["schedule"],
        json!({
            "kind": "recurring",
            "when": "30 8 * * 1-5",
            "timezone": "Europe/Paris",
            "catchup": "skip"
        })
    );
    assert_eq!(handler["children"][0]["config"]["text"], "Standup at 8:30");

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "daily-reminder",
            "slots": slots,
            "capsuleId": "cap_daily_reminder_1",
            "botCommandPubkey": bot_pub,
            "handle": "daily-reminder",
            "name": "Daily Reminder"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    let bundle = open_json::<Value>(
        &bot_keys.command_secret(),
        CASCULE_CONFIG_INFO,
        &serde_json::from_value(compiled["manifest"]["bot"]["encrypted"].clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(bundle["ast"]["nodes"][0]["type"], "schedule-task");
    assert_eq!(
        bundle["ast"]["nodes"][0]["config"]["schedule"]["when"],
        "30 8 * * 1-5"
    );

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({"composition": composed})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["trigger"], "daily-reminder");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "room_message" && effect["text"] == "Standup at 8:30"
    }));
}

#[tokio::test]
async fn slot_substitution_flows_through_compose_compile_and_preview() {
    let recipe = json!({
        "schemaVersion": "1.0",
        "id": "slot-test",
        "version": "1.0.0",
        "label": "Slot test",
        "description": "Tests recipe slot substitution.",
        "kind": "pure",
        "target": "capsule",
        "capabilities": ["read_commands"],
        "slots": [
            {
                "name": "commandName",
                "type": "string",
                "question": "Command name",
                "default": "greet"
            },
            {
                "name": "message",
                "type": "string",
                "question": "Message",
                "required": true
            },
            {
                "name": "attempts",
                "type": "number",
                "question": "Attempts",
                "default": 3
            }
        ],
        "handlers": {
            "run": {
                "type": "expose-command",
                "config": {
                    "name": "{commandName}",
                    "description": "Say {message}",
                    "argsSchema": {"type": "object"}
                },
                "children": [
                    {
                        "id": "retry",
                        "type": "retry",
                        "config": {"maxAttempts": "{attempts}", "backoff": "fixed"},
                        "children": [
                            {
                                "id": "reply",
                                "type": "reply-local",
                                "config": {
                                    "resultType": "text",
                                    "body": "{message} / {{ctx.command.args.name}}"
                                }
                            }
                        ]
                    }
                ]
            }
        },
        "ui": {"mode": "none"}
    });
    let composition = bobtail_engine::composer::compose_recipe_with_mode(
        recipe,
        Some(&json!({"message": "Hello"})),
        "recipe",
        None,
    )
    .unwrap();
    assert_eq!(composition["kind"], "composition");
    assert_eq!(composition["recipe"]["handlers"]["run"]["config"]["name"], "greet");
    assert_eq!(
        composition["recipe"]["handlers"]["run"]["children"][0]["config"]["maxAttempts"],
        json!(3)
    );

    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "composition": composition,
            "capsuleId": "cap_slots_1",
            "botCommandPubkey": bot_pub,
            "handle": "slot-test",
            "name": "Slot Test"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    let bundle = open_json::<Value>(
        &bot_keys.command_secret(),
        CASCULE_CONFIG_INFO,
        &serde_json::from_value(compiled["manifest"]["bot"]["encrypted"].clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(
        bundle["ast"]["nodes"][0]["children"][0]["config"]["maxAttempts"],
        json!(3)
    );
    assert_eq!(
        bundle["ast"]["nodes"][0]["children"][0]["children"][0]["config"]["body"],
        "Hello / {{ctx.command.args.name}}"
    );

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "composition": composition,
            "command": "greet",
            "args": {"name": "Ada"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "command_result" && effect["payload"]["body"] == "Hello / Ada"
    }));
}

#[tokio::test]
async fn sticky_recipe_uses_settings_default_in_preview_and_compile() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "sticky")
        .expect("sticky recipe in catalog");
    assert_eq!(meta["label"], "Message épinglé");

    for intent in ["post the sticky message", "publier le message épinglé"] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], "sticky");
    }

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "sticky"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(
        composed["recipe"]["settings"][0]["default"],
        "Sticky is ready."
    );

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "sticky",
            "capsuleId": "cap_sticky_1",
            "botCommandPubkey": bot_pub,
            "handle": "sticky",
            "name": "Sticky"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["manifest"]["settings"][0]["default"], "Sticky is ready.");
    let bundle = open_json::<Value>(
        &bot_keys.command_secret(),
        CASCULE_CONFIG_INFO,
        &serde_json::from_value(compiled["manifest"]["bot"]["encrypted"].clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(bundle["ast"]["nodes"][0]["type"], "expose-command");
    assert_eq!(
        bundle["ast"]["nodes"][0]["children"][0]["type"],
        "settings-read"
    );

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({"composition": composed})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["trigger"], "say");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "room_message" && effect["text"] == "Sticky is ready."
    }));
}

#[tokio::test]
async fn room_topic_recipe_localizes_and_previews_settings_read_write() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "room-topic")
        .expect("room-topic recipe in catalog");
    assert_eq!(meta["label"], "Sujet du salon");

    for intent in ["set the room topic", "définir le sujet du salon"] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], "room-topic");
    }

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "room-topic"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(composed["recipe"]["settings"][0]["scope"], "room");
    assert_eq!(composed["recipe"]["settings"][0]["default"], "No topic set.");

    let (status, preview_show) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({"composition": composed, "command": "topic-show"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview_show}");
    assert!(preview_show["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "room_message" && effect["text"] == "No topic set."
    }));

    let (status, preview_set) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "composition": composed,
            "command": "topic",
            "args": {"text": "Release day"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview_set}");
    let effects = preview_set["effects"].as_array().unwrap();
    assert!(effects.iter().any(|effect| {
        effect["type"] == "setting_write"
            && effect["key"] == "topic"
            && effect["value"] == "Release day"
    }));
    assert!(effects.iter().any(|effect| {
        effect["type"] == "command_result"
            && effect["payload"]["body"] == "Topic updated for this room."
    }));
}

#[tokio::test]
async fn quote_recipe_matches_localizes_and_derives_network_allowlist() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "quote")
        .expect("quote recipe in catalog");
    assert_eq!(meta["label"], "Citation");

    for intent in ["give me a quote", "donne-moi une citation"] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], "quote");
    }

    let slots = json!({"endpoint": "https://quotes.example/random"});
    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "quote", "slots": slots})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(
        composed["recipe"]["handlers"]["quote"]["children"][0]["config"]["url"],
        "https://quotes.example/random"
    );

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "quote",
            "slots": slots,
            "capsuleId": "cap_quote_1",
            "botCommandPubkey": bot_pub,
            "handle": "quote",
            "name": "Quote"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(
        compiled["manifest"]["networkAllowlist"],
        json!(["quotes.example"])
    );
    assert!(compiled["manifest"]["capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .any(|cap| cap == "network_http"));

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({"composition": composed})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "http_fetch_skipped"
            && effect["url"] == "https://quotes.example/random"
    }));
}

#[tokio::test]
async fn roll_recipe_matches_localizes_and_previews_random_roll() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "roll")
        .expect("roll recipe in catalog");
    assert_eq!(meta["label"], "Lancer de dé");

    for intent in ["roll a die", "lancer un dé"] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], "roll");
    }

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "roll"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "roll",
            "capsuleId": "cap_roll_1",
            "botCommandPubkey": bot_pub,
            "handle": "roll",
            "name": "Roll"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["manifest"]["commands"][0]["name"], "roll");

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "composition": composed,
            "command": "roll",
            "args": {}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    let body = preview["effects"]
        .as_array()
        .unwrap()
        .iter()
        .find_map(|effect| {
            (effect["type"] == "command_result")
                .then(|| effect["payload"]["body"].as_str())
                .flatten()
        })
        .expect("roll command result");
    let middle = body
        .strip_prefix("🎲 ")
        .and_then(|rest| rest.strip_suffix(" (d6)"))
        .expect("d6 result format");
    let rolled: i64 = middle.parse().unwrap();
    assert!((1..=6).contains(&rolled), "unexpected roll {rolled}");

    let (status, preview_d20) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "composition": composed,
            "command": "roll",
            "args": {"sides": 20}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview_d20}");
    let body_d20 = preview_d20["effects"]
        .as_array()
        .unwrap()
        .iter()
        .find_map(|effect| {
            (effect["type"] == "command_result")
                .then(|| effect["payload"]["body"].as_str())
                .flatten()
        })
        .expect("d20 command result");
    let middle_d20 = body_d20
        .strip_prefix("🎲 ")
        .and_then(|rest| rest.strip_suffix(" (d20)"))
        .expect("d20 result format");
    let rolled_d20: i64 = middle_d20.parse().unwrap();
    assert!((1..=20).contains(&rolled_d20), "unexpected roll {rolled_d20}");
}

#[tokio::test]
async fn webhook_notify_recipe_matches_localizes_and_previews_owner_delivery() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "webhook-notify")
        .expect("webhook-notify recipe in catalog");
    assert_eq!(meta["label"], "Notification webhook");

    for intent in ["notify me from a webhook", "me notifier par webhook"] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], "webhook-notify");
    }

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "webhook-notify"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(composed["recipe"]["handlers"]["webhook"]["type"], "webhook-receive");

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "webhook-notify",
            "capsuleId": "cap_webhook_notify_1",
            "botCommandPubkey": bot_pub,
            "handle": "webhook-notify",
            "name": "Webhook Notify"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    let caps: Vec<&str> = compiled["manifest"]["capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cap| cap.as_str().unwrap())
        .collect();
    assert!(caps.contains(&"receive_webhooks"));
    assert!(caps.contains(&"send_direct_messages"));

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({"composition": composed})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "user_message" && effect["target"] == "owner"
    }));
}

#[tokio::test]
async fn simple_wave1_recipes_localize_match_and_preview() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    for (id, label) in [
        ("coin-flip", "Pile ou face"),
        ("compliment", "Compliment"),
        ("faq", "FAQ"),
        ("random-picker", "Choix aléatoire"),
    ] {
        let meta = catalog["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap_or_else(|| panic!("missing {id}"));
        assert_eq!(meta["label"], label);
    }
    for (intent, recipe_id) in [
        ("flip a coin", "coin-flip"),
        ("give me a compliment", "compliment"),
        ("frequently asked questions", "faq"),
        ("what are the rules", "rules"),
        ("choose for me", "random-picker"),
    ] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], recipe_id);
    }

    let cases = [
        ("coin-flip", "flip", json!({}), "🪙 "),
        ("compliment", "compliment", json!({}), ""),
        ("faq", "faq", json!({"topic": "rules"}), "Be respectful"),
        ("random-picker", "pick", json!({"options": "a,b,c"}), "👉 "),
    ];
    for (recipe_id, command, args, expected_prefix_or_substring) in cases {
        let (status, composed) = call(
            &app,
            Method::POST,
            "/v1/compose",
            Some("engine-secret"),
            Some(json!({"recipeId": recipe_id})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {composed}");
        assert_eq!(composed["kind"], "composition");
        let (status, preview) = call(
            &app,
            Method::POST,
            "/v1/preview",
            Some("engine-secret"),
            Some(json!({
                "composition": composed,
                "command": command,
                "args": args
            })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {preview}");
        let body = preview["effects"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|effect| {
                (effect["type"] == "command_result")
                    .then(|| effect["payload"]["body"].as_str())
                    .flatten()
            })
            .unwrap_or_else(|| panic!("{recipe_id} missing command result"));
        assert!(
            body.starts_with(expected_prefix_or_substring)
                || body.contains(expected_prefix_or_substring),
            "{recipe_id} body={body}"
        );
    }
}

#[tokio::test]
async fn remaining_wave1_recipes_localize_match_and_preview() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    for (id, label) in [
        ("daily-joke", "Blague du jour"),
        ("word-of-the-day", "Mot du jour"),
        ("guess-the-number", "Devine le nombre"),
        ("high-five", "Tape m'en cinq"),
        ("thank-you", "Merci"),
        ("motivation", "Motivation"),
        ("rules", "Règles"),
    ] {
        let meta = catalog["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap_or_else(|| panic!("missing {id}"));
        assert_eq!(meta["label"], label);
    }
    for (intent, recipe_id) in [
        ("tell a joke every day", "daily-joke"),
        ("learn a new word daily", "word-of-the-day"),
        ("number guessing game", "guess-the-number"),
        ("give me a high five", "high-five"),
        ("say thanks", "thank-you"),
        ("pep talk", "motivation"),
        ("show rules", "rules"),
    ] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], recipe_id);
    }

    let command_cases = [
        ("high-five", "highfive", json!({}), ""),
        ("thank-you", "thanks", json!({}), ""),
        ("motivation", "motivate", json!({}), ""),
        ("rules", "rules", json!({}), "1. Be respectful"),
        ("guess-the-number", "guess", json!({"start": true}), "I picked a number"),
    ];
    for (recipe_id, command, args, expected) in command_cases {
        let (status, composed) = call(
            &app,
            Method::POST,
            "/v1/compose",
            Some("engine-secret"),
            Some(json!({"recipeId": recipe_id})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {composed}");
        let (status, preview) = call(
            &app,
            Method::POST,
            "/v1/preview",
            Some("engine-secret"),
            Some(json!({"composition": composed, "command": command, "args": args})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {preview}");
        let body = preview["effects"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|effect| {
                (effect["type"] == "command_result")
                    .then(|| effect["payload"]["body"].as_str())
                    .flatten()
            })
            .unwrap_or_else(|| panic!("{recipe_id} missing command result"));
        assert!(
            expected.is_empty() || body.contains(expected),
            "{recipe_id} body={body}"
        );
    }

    for recipe_id in ["daily-joke", "word-of-the-day"] {
        let (status, composed) = call(
            &app,
            Method::POST,
            "/v1/compose",
            Some("engine-secret"),
            Some(json!({"recipeId": recipe_id})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {composed}");
        let (status, preview) = call(
            &app,
            Method::POST,
            "/v1/preview",
            Some("engine-secret"),
            Some(json!({"composition": composed})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {preview}");
        assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
            effect["type"] == "room_message"
        }));
    }
}

#[tokio::test]
async fn wave2_recipes_localize_match_and_preview() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    for (id, label) in [
        ("rock-paper-scissors", "Roche-papier-ciseaux"),
        ("truth-or-dare", "Action ou vérité"),
        ("would-you-rather", "Tu préfères"),
        ("todo-list", "Liste de tâches"),
        ("high-score", "Meilleur score"),
        ("daily-fact", "Anecdote du jour"),
        ("session-welcome", "Accueil de session"),
        ("joke", "Blague"),
    ] {
        let meta = catalog["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap_or_else(|| panic!("missing {id}"));
        assert_eq!(meta["label"], label);
    }
    for (intent, recipe_id) in [
        ("play rock paper scissors", "rock-paper-scissors"),
        ("play truth or dare", "truth-or-dare"),
        ("would you rather", "would-you-rather"),
        ("add a todo", "todo-list"),
        ("save my score", "high-score"),
        ("daily fact", "daily-fact"),
        ("session welcome", "session-welcome"),
        ("tell me a joke", "joke"),
    ] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], recipe_id);
    }

    let command_cases = [
        ("rock-paper-scissors", "rps", json!({"choice": "rock"}), "I chose "),
        ("truth-or-dare", "truth-or-dare", json!({"choice": "truth"}), ""),
        ("would-you-rather", "would-you-rather", json!({}), "🤔 "),
        ("todo-list", "todos", json!({}), "[]"),
        ("high-score", "high-score", json!({}), "No high score yet."),
        ("joke", "joke", json!({}), ""),
    ];
    for (recipe_id, command_name, args, expected) in command_cases {
        let (status, composed) = call(
            &app,
            Method::POST,
            "/v1/compose",
            Some("engine-secret"),
            Some(json!({"recipeId": recipe_id})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {composed}");
        let (status, preview) = call(
            &app,
            Method::POST,
            "/v1/preview",
            Some("engine-secret"),
            Some(json!({"composition": composed, "command": command_name, "args": args})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {preview}");
        let body = preview["effects"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|effect| {
                (effect["type"] == "command_result")
                    .then(|| effect["payload"]["body"].as_str())
                    .flatten()
            })
            .unwrap_or_else(|| panic!("{recipe_id} missing command result"));
        assert!(expected.is_empty() || body.contains(expected), "{recipe_id} body={body}");
    }
    for recipe_id in ["daily-fact", "session-welcome"] {
        let (status, composed) = call(
            &app,
            Method::POST,
            "/v1/compose",
            Some("engine-secret"),
            Some(json!({"recipeId": recipe_id})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {composed}");
        let (status, preview) = call(
            &app,
            Method::POST,
            "/v1/preview",
            Some("engine-secret"),
            Some(json!({"composition": composed})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {preview}");
        assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
            effect["type"] == "room_message"
        }));
    }
}

#[tokio::test]
async fn wave3_recipes_localize_match_and_preview() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    for (id, label) in [
        ("poll", "Sondage oui/non"),
        ("announcement", "Annonce"),
        ("react-command", "Réagir"),
        ("audit-log", "Journal d'audit"),
        ("whois", "Qui est-ce"),
        ("event-signup", "Inscription à l'événement"),
        ("daily-headline", "Titre du jour"),
    ] {
        let meta = catalog["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap_or_else(|| panic!("missing {id}"));
        assert_eq!(meta["label"], label);
    }
    for (intent, recipe_id) in [
        ("start a poll", "poll"),
        ("post an announcement", "announcement"),
        ("add a reaction", "react-command"),
        ("log an event", "audit-log"),
        ("look up a user", "whois"),
        ("event signup", "event-signup"),
        ("daily headline", "daily-headline"),
    ] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], recipe_id);
    }

    let cases = [
        ("poll", "vote-yes", json!({}), "Yes votes: 1"),
        ("announcement", "announce", json!({"text": "Hello"}), "Announcement posted."),
        ("react-command", "react", json!({"messageId": "m1", "emoji": "👍"}), "Reacted with 👍."),
        ("audit-log", "audit", json!({"entry": "test"}), "Audit entry appended."),
        ("whois", "whois", json!({"userId": "u1"}), "u1"),
        ("event-signup", "rsvp", json!({}), "You are signed up."),
    ];
    for (recipe_id, command_name, args, expected) in cases {
        let (status, composed) = call(
            &app,
            Method::POST,
            "/v1/compose",
            Some("engine-secret"),
            Some(json!({"recipeId": recipe_id})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {composed}");
        let (status, preview) = call(
            &app,
            Method::POST,
            "/v1/preview",
            Some("engine-secret"),
            Some(json!({"composition": composed, "command": command_name, "args": args})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{recipe_id}: {preview}");
        let body = preview["effects"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|effect| {
                (effect["type"] == "command_result")
                    .then(|| effect["payload"]["body"].as_str())
                    .flatten()
            })
            .unwrap_or_else(|| panic!("{recipe_id} missing command result"));
        assert!(body.contains(expected), "{recipe_id} body={body}");
    }

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "daily-headline"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({"composition": composed})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "http_fetch_skipped"
    }));
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "room_message"
    }));
}

#[tokio::test]
async fn wave4_recipes_complete_the_39_recipe_catalog() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    assert_eq!(catalog["recipes"].as_array().unwrap().len(), 39);
    for (id, label) in [
        ("translate-command", "Traduire"),
        ("feedback-operator", "Envoyer un commentaire"),
    ] {
        let meta = catalog["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap_or_else(|| panic!("missing {id}"));
        assert_eq!(meta["label"], label);
    }
    for (intent, recipe_id) in [
        ("translate this message", "translate-command"),
        ("leave feedback", "feedback-operator"),
    ] {
        let (status, matched) = call(
            &app,
            Method::POST,
            "/v1/match",
            Some("engine-secret"),
            Some(json!({"intent": intent})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{matched}");
        assert_eq!(matched["kind"], "match", "intent={intent} result={matched}");
        assert_eq!(matched["recipeId"], recipe_id);
    }

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "translate-command"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "composition": composed,
            "command": "translate",
            "args": {"text": "Hello", "language": "French"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "llm_call_skipped"
    }));
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "command_result"
            && effect["payload"]["body"] == "(dry-run response)"
    }));

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "feedback-operator"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "composition": composed,
            "command": "feedback",
            "args": {"message": "Great app"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert!(preview["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "operator_queue" && effect["payload"]["message"] == "Great app"
    }));
}

#[tokio::test]
async fn compile_is_deterministic_encrypted_and_preview_is_side_effect_free() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let request = json!({
        "recipeId": "magic-8-ball",
        "capsuleId": "cap_compile_1",
        "botCommandPubkey": bot_pub,
        "handle": "magic-8-ball",
        "name": "Magic 8 Ball"
    });
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(request.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["kind"], "compiled");
    let manifest = &compiled["manifest"];
    assert_eq!(manifest["capsuleId"], "cap_compile_1");
    assert_eq!(manifest["ui"]["componentTag"], "x-magic-8-ball");
    let magic_source = manifest["ui"]["source"].as_str().unwrap();
    assert!(magic_source.contains("<template>"));
    assert!(magic_source.contains("<div class=\"magic-8-ball\">"));
    assert!(magic_source.contains("<ui-text token=\"result\"></ui-text>"));
    assert!(magic_source.contains("<ui-button action=\"shake\">Ask</ui-button>"));
    assert!(magic_source.contains("Ask the Magic 8-Ball"));
    assert_eq!(manifest["recipeProvenance"]["recipeId"], "magic-8-ball");
    assert_eq!(compiled["ui"]["validation"]["valid"], true);

    // Decrypt the private bundle with the bot command key and verify AST content.
    let bundle = open_json::<Value>(
        &bot_keys.command_secret(),
        CASCULE_CONFIG_INFO,
        &serde_json::from_value(manifest["bot"]["encrypted"].clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(bundle["ast"]["nodes"][0]["type"], "expose-command");
    assert_eq!(bundle["ast"]["nodes"][0]["config"]["name"], "shake");
    assert_eq!(
        bundle["ast"]["nodes"][0]["children"][0]["type"],
        "reply-local"
    );

    // Compile again: deterministic except fresh encryption nonce/ephemeral.
    let (status, compiled2) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(request.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let mut m1 = compiled["manifest"].clone();
    let mut m2 = compiled2["manifest"].clone();
    m1["bot"]["encrypted"] = Value::Null;
    m2["bot"]["encrypted"] = Value::Null;
    assert_eq!(m1, m2);
    assert_eq!(compiled["ast"], compiled2["ast"]);

    // Preview encryption to owner key.
    let owner_secret = x25519_dalek::StaticSecret::from([13u8; 32]);
    let owner_pub = URL_SAFE_NO_PAD.encode(x25519_dalek::PublicKey::from(&owner_secret).as_bytes());
    let (status, preview_compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "magic-8-ball",
            "capsuleId": "cap_preview_1",
            "preview": true,
            "previewOwnerPublicKey": owner_pub
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview_compiled}");
    assert_eq!(preview_compiled["kind"], "preview");
    let preview_bundle = open_json::<Value>(
        &owner_secret,
        CASCULE_CONFIG_INFO,
        &serde_json::from_value(preview_compiled["manifest"]["bot"]["encrypted"].clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(preview_bundle["ast"]["nodes"][0]["type"], "expose-command");

    // Dry-run simulator executes AST against synthetic fixtures with no side effects.
    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({
            "ast": compiled["ast"],
            "command": "shake",
            "args": {"question": "Will it work?"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["synthetic"], true);
    assert_eq!(preview["sideEffects"], false);
    let effects = preview["effects"].as_array().unwrap();
    assert!(effects.iter().any(|e| e["type"] == "command_result"));
    assert_eq!(
        effects[0]["payload"]["body"],
        "Magic 8-Ball says: It is certain."
    );

    // echo-operator compiles with operator capability closure and no UI.
    let (status, op_compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "echo-operator",
            "capsuleId": "cap_operator_1",
            "botCommandPubkey": bot_pub
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{op_compiled}");
    assert!(op_compiled["manifest"]["capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c == "use_operator_queue"));

    // Tenant IDs rejected by engine contract.
    let (status, bad) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "magic-8-ball",
            "botCommandPubkey": bot_pub,
            "tenantId": "tenant-1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
}

#[tokio::test]
async fn production_recipe_only_mode_works_without_external_ai() {
    let mut config = config_with_token(Some("engine-secret"));
    config.profile = ServiceProfile::Production;
    config.recipe_only = true;
    config.llm_provider = None;
    config.reviewer_provider = None;
    config.llm_url = None;
    config.reviewer_url = None;
    let app = router(config);

    let (status, health) = call(&app, Method::GET, "/v1/health", None, None).await;
    assert_eq!(status, StatusCode::OK, "{health}");
    assert_eq!(health["profile"], "production");
    assert_eq!(health["recipeOnly"], true);

    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"intent": "magic 8 ball"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(composed["recipeId"], "magic-8-ball");
    assert_eq!(composed["provenance"]["mode"], "recipe");

    let (status, refused) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"intent": "make me a sandwich"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{refused}");
    assert_eq!(refused["kind"], "refusal");
    assert_eq!(refused["refusal"]["code"], "no_match");

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "magic-8-ball",
            "capsuleId": "cap_recipe_only",
            "botCommandPubkey": bot_pub
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["kind"], "compiled");
    assert!(compiled["manifest"]["ui"]["source"]
        .as_str()
        .unwrap()
        .contains("magic-8-ball"));
}

#[tokio::test]
async fn compile_includes_commands_triggers_and_room_event_handlers() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let recipe = json!({
        "schemaVersion": "1.0",
        "id": "event-command-recipe",
        "version": "1.0.0",
        "label": "Event and command recipe",
        "description": "Exercises handlers, commands, triggers, and room-event roots.",
        "kind": "pure",
        "target": "capsule",
        "capabilities": ["read_commands", "read_metadata"],
        "handlers": {
            "watch": {
                "id": "watch-welcome",
                "type": "room-event",
                "config": {"events": ["member_added"]},
                "children": [
                    {"id": "welcome-reply", "type": "reply-local", "config": {"resultType": "text", "body": "Welcome!"}}
                ]
            }
        },
        "commands": {
            "ping": {
                "id": "ping-command",
                "type": "expose-command",
                "config": {"name": "ping", "description": "Ping", "argsSchema": {"type": "object"}},
                "children": [
                    {"id": "pong-reply", "type": "reply-local", "config": {"resultType": "text", "body": "pong"}}
                ]
            }
        },
        "triggers": [{
            "id": "topic-trigger",
            "type": "room-event",
            "config": {"events": ["topic_changed"]},
            "children": [
                {"id": "topic-reply", "type": "reply-local", "config": {"resultType": "text", "body": "Topic updated"}}
            ]
        }],
        "ui": {"mode": "none"}
    });
    let composition = json!({
        "kind": "composition",
        "recipeId": "event-command-recipe",
        "recipeVersion": "1.0.0",
        "recipe": recipe,
        "slots": {},
        "capabilities": ["read_commands", "read_metadata"],
        "ui": {"mode": "none"},
        "provenance": {
            "recipeId": "event-command-recipe",
            "recipeVersion": "1.0.0",
            "mode": "recipe"
        }
    });
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "composition": composition,
            "capsuleId": "cap_event_cmd",
            "botCommandPubkey": bot_pub
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    let nodes = compiled["ast"]["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 3, "{compiled}");
    let ping = nodes
        .iter()
        .find(|node| node["type"] == "expose-command")
        .expect("compiled command root");
    assert_eq!(ping["config"]["name"], "ping");
    let watched: Vec<&str> = nodes
        .iter()
        .filter(|node| node["type"] == "room-event")
        .filter_map(|node| node["config"]["events"][0].as_str())
        .collect();
    assert!(watched.contains(&"member_added"), "{compiled}");
    assert!(watched.contains(&"topic_changed"), "{compiled}");
}

#[tokio::test]
async fn recipe_declarative_ui_template_drives_compiled_source() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let recipe = json!({
        "schemaVersion": "1.0",
        "id": "template-greeter",
        "version": "1.0.0",
        "label": "Template Greeter",
        "description": "Uses a recipe-declared declarative UI template.",
        "kind": "pure",
        "target": "capsule",
        "capabilities": ["read_commands"],
        "handlers": {
            "greet": {
                "type": "expose-command",
                "config": {
                    "name": "greet",
                    "description": "Send a greeting",
                    "argsSchema": {"type": "object"}
                },
                "children": [
                    {"type": "reply-local", "config": {"resultType": "text", "body": "Hello"}}
                ]
            }
        },
        "ui": {
            "mode": "generated",
            "template": {
                "class": "greeter-panel",
                "title": "Greeter",
                "initialText": "Ready to greet",
                "nodes": [
                    {"tag": "ui-text", "attrs": {"token": "result"}},
                    {"tag": "ui-button", "attrs": {"action": "greet"}, "text": "Greet"}
                ]
            }
        }
    });
    let composition = json!({
        "kind": "composition",
        "recipeId": "template-greeter",
        "recipeVersion": "1.0.0",
        "recipe": recipe,
        "slots": {},
        "capabilities": ["read_commands"],
        "ui": recipe["ui"],
        "provenance": {"recipeId": "template-greeter", "recipeVersion": "1.0.0", "mode": "recipe"}
    });
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "composition": composition,
            "capsuleId": "cap_template_ui",
            "botCommandPubkey": bot_pub
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    let source = compiled["manifest"]["ui"]["source"].as_str().unwrap();
    assert!(source.contains("<div class=\"greeter-panel\">"));
    assert!(source.contains("<ui-text token=\"result\"></ui-text>"));
    assert!(source.contains("<ui-button action=\"greet\">Greet</ui-button>"));
    assert!(source.contains("Ready to greet"));
    assert!(source.contains("Greeter"));

    let mut bad_recipe = compiled["manifest"]["recipeProvenance"].clone();
    assert_eq!(bad_recipe["recipeId"], "template-greeter");
    bad_recipe = json!({
        "schemaVersion": "1.0",
        "id": "bad-template-greeter",
        "version": "1.0.0",
        "label": "Bad Template",
        "description": "Has an undeclared action.",
        "kind": "pure",
        "target": "capsule",
        "capabilities": ["read_commands"],
        "handlers": {
            "greet": {
                "type": "expose-command",
                "config": {"name": "greet", "description": "Send a greeting", "argsSchema": {"type": "object"}}
            }
        },
        "ui": {
            "mode": "generated",
            "template": {
                "class": "bad-panel",
                "nodes": [{"tag": "ui-button", "attrs": {"action": "missing"}, "text": "Bad"}]
            }
        }
    });
    let (status, validation) = call(
        &app,
        Method::POST,
        "/v1/validate",
        Some("engine-secret"),
        Some(json!({"recipe": bad_recipe})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{validation}");
    assert_eq!(validation["valid"], false);
    assert!(validation["errors"]
        .as_array()
        .unwrap()
        .iter()
        .any(|error| error["code"] == "ui_action_undeclared"));
}

#[tokio::test]
async fn dry_run_preview_matches_runtime_shapes_for_state_support_primitives() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let preview_ast = |children: Value| {
        json!({
            "schemaVersion": "1.0",
            "nodes": [{
                "id": "run",
                "type": "expose-command",
                "config": {"name": "run", "description": "Run", "argsSchema": {"type": "object"}},
                "children": children
            }]
        })
    };
    let preview = |ast: Value| {
        let app = app.clone();
        async move {
            call(
                &app,
                Method::POST,
                "/v1/preview",
                Some("engine-secret"),
                Some(json!({"ast": ast})),
            )
            .await
        }
    };

    // State put/list reports versions and actual stored records.
    let (status, out) = preview(preview_ast(json!([
        {"id": "put-a", "type": "keyed-store", "config": {"op": "put", "scope": "bot", "namespace": "notes", "key": "a", "value": {"n": 1}}},
        {"id": "list-a", "type": "keyed-store", "config": {"op": "list", "scope": "bot", "namespace": "notes", "prefix": "a"}}
    ]))).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out["result"],
        json!([{"key": "a", "value": {"n": 1}, "version": 1}])
    );

    // Transaction results match server records and update stored state.
    let (status, out) = preview(preview_ast(json!([
        {"id": "put-a", "type": "keyed-store", "config": {"op": "put", "scope": "bot", "namespace": "notes", "key": "a", "value": 1}},
        {"id": "txn", "type": "keyed-store", "config": {"op": "transaction", "scope": "bot", "namespace": "notes", "ops": [
            {"op": "put", "key": "b", "value": 2},
            {"op": "delete", "key": "a"}
        ]}},
        {"id": "list-all", "type": "keyed-store", "config": {"op": "list", "scope": "bot", "namespace": "notes"}}
    ]))).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out["result"],
        json!([{"key": "b", "value": 2, "version": 1}])
    );
    let txn = out["stateDiffs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["op"] == "transaction")
        .unwrap();
    assert_eq!(
        txn["results"],
        json!([
            {"key": "b", "namespace": "notes", "version": 1},
            {"key": "a", "namespace": "notes", "deleted": true}
        ])
    );

    // Optimistic concurrency conflict fails like runtime state writes.
    let (status, conflict) = preview(preview_ast(json!([
        {"id": "put-a", "type": "keyed-store", "config": {"op": "put", "scope": "bot", "namespace": "notes", "key": "a", "value": 1}},
        {"id": "put-bad", "type": "keyed-store", "config": {"op": "put", "scope": "bot", "namespace": "notes", "key": "a", "value": 2, "ifVersion": 0}}
    ]))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{conflict}");
    assert!(conflict.to_string().contains("state_version_conflict"));

    // Dedup and lock are stateful within one deterministic event.
    let (status, out) = preview(preview_ast(json!([
        {"id": "dedup-1", "type": "dedup", "config": {"key": "seen"}},
        {"id": "dedup-2", "type": "dedup", "config": {"key": "seen"}}
    ]))).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["result"], json!({"seen": true, "first": false}));
    let (status, out) = preview(preview_ast(json!([
        {"id": "dedup", "type": "dedup", "config": {"key": "seen"}}
    ]))).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["result"], json!({"seen": false, "first": true}));
    let (status, out) = preview(preview_ast(json!([
        {"id": "lock-1", "type": "lock", "config": {"key": "job"}},
        {"id": "lock-2", "type": "lock", "config": {"key": "job"}}
    ]))).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["result"], json!({"acquired": false}));

    // History read returns the runtime array shape and records a skipped read effect.
    let (status, out) = preview(preview_ast(json!([
        {"id": "history", "type": "history-read", "config": {"limit": 5, "senderId": "u1"}}
    ]))).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["result"], json!([]));
    assert!(out["effects"].as_array().unwrap().iter().any(|effect| {
        effect["type"] == "history_read_skipped"
            && effect["roomId"] == "preview_room"
            && effect["limit"] == 5
            && effect["filters"]["sender_id"] == "u1"
    }));

    // User lookup returns the public shape, including nullable displayName.
    let (status, out) = preview(preview_ast(json!([
        {"id": "lookup", "type": "lookup-user", "config": {"userId": "u1"}}
    ]))).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out["result"],
        json!({"userId": "u1", "displayName": null, "roles": [], "isBot": false})
    );
}

struct FailingReviewer;

#[async_trait]
impl UiReviewer for FailingReviewer {
    async fn review(&self, _source: &str) -> Result<(), Vec<String>> {
        Err(vec!["reviewer unavailable".to_string()])
    }
}

#[tokio::test]
async fn ui_gate_rejects_malicious_source_and_reviewer_failure_fails_closed() {
    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let app = router_with_reviewer(
        config_with_token(None),
        Arc::new(DeterministicReviewer),
    );
    let (status, validation) = call(
        &app,
        Method::POST,
        "/v1/validate",
        None,
        Some(json!({
            "uiSource": "<template><button onclick=\"fetch('https://evil.example')\">x</button></template>"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(validation["valid"], false);
    let codes: Vec<&str> = validation["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["code"].as_str().unwrap())
        .collect();
    assert!(codes.contains(&"banned_ui_pattern"));

    let (status, template_bad) = call(
        &app,
        Method::POST,
        "/v1/validate",
        None,
        Some(json!({
            "uiSource": "<template><p>{{ state.name + 1 }}</p></template>"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(template_bad["valid"], false);
    assert!(template_bad["errors"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["code"] == "invalid_template_token"));

    // Reserved primitive in AST/composition is rejected.
    let (status, reserved) = call(
        &app,
        Method::POST,
        "/v1/validate",
        None,
        Some(json!({
            "ast": {
                "schemaVersion": "1.0",
                "nodes": [{"id": "loop", "type": "loop"}]
            }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reserved["valid"], false);

    // Reviewer failure retries bounded attempts then refuses with no deployable Capsule.
    let failing_app = router_with_reviewer(config_with_token(None), Arc::new(FailingReviewer));
    let (status, refused) = call(
        &failing_app,
        Method::POST,
        "/v1/compile",
        None,
        Some(json!({
            "recipeId": "magic-8-ball",
            "capsuleId": "cap_ui_fail",
            "botCommandPubkey": bot_pub
        })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert!(refused["error"]["message"]
        .as_str()
        .unwrap()
        .contains("unsafe_output"));
}

fn composed_recipe(id: &str, primitive_type: &str) -> Value {
    json!({
        "schemaVersion": "1.0",
        "id": id,
        "version": "1.0.0",
        "label": "Composed Capsule",
        "description": "Composed test recipe",
        "kind": "pure",
        "target": "capsule",
        "minRuntimeVersion": "0.1.0",
        "minCatalogVersion": "1.0",
        "capabilities": ["read_commands"],
        "handlers": {
            "run": {
                "type": "expose-command",
                "config": { "name": "run", "description": "Run", "argsSchema": {} },
                "children": [{
                    "type": primitive_type,
                    "config": { "resultType": "text", "body": "Composed response" }
                }]
            }
        },
        "ui": { "mode": "none" }
    })
}

struct ScriptedProvider {
    responses: Mutex<VecDeque<Result<Value, ProviderError>>>,
    calls: AtomicUsize,
    prompts: Mutex<Vec<String>>,
}

impl ScriptedProvider {
    fn new(responses: Vec<Result<Value, ProviderError>>) -> Self {
        Self {
            responses: Mutex::new(responses.into()),
            calls: AtomicUsize::new(0),
            prompts: Mutex::new(Vec::new()),
        }
    }
}

#[async_trait]
impl LlmProvider for ScriptedProvider {
    async fn complete(&self, prompt: &str) -> Result<Value, ProviderError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.prompts.lock().unwrap().push(prompt.to_string());
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| Err(ProviderError::Unavailable("script exhausted".into())))
    }
}

#[tokio::test]
async fn tier2_composition_uses_provider_and_compiles_composed_manifest() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"intent": "draw a watercolor mermaid", "locale": "en-US"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition", "{composed}");
    assert!(composed["recipeId"].as_str().unwrap().starts_with("composed-"));
    assert_eq!(composed["provenance"]["mode"], "composed");

    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "composition": composed,
            "capsuleId": "cap_tier2_1",
            "botCommandPubkey": bot_pub,
            "handle": "composed-capsule",
            "name": "Composed Capsule"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["kind"], "compiled", "{compiled}");
    assert_eq!(compiled["manifest"]["recipeProvenance"]["mode"], "composed");
    let bundle = open_json::<Value>(
        &bot_keys.command_secret(),
        CASCULE_CONFIG_INFO,
        &serde_json::from_value(compiled["manifest"]["bot"]["encrypted"].clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(bundle["ast"]["nodes"][0]["type"], "expose-command");
}

#[tokio::test]
async fn tier2_provider_retries_once_validates_and_refuses_unsafe_output() {
    // First response malformed JSON, second valid -> success after 2 attempts.
    let provider = Arc::new(ScriptedProvider::new(vec![
        Ok(Value::String("not-json".into())),
        Ok(composed_recipe("composed-retry-ok", "reply-local")),
    ]));
    let app = router_with_services(
        config_with_token(None),
        provider.clone(),
        Arc::new(DeterministicReviewer),
    );
    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        None,
        Some(json!({"intent": "something no reference recipe handles"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    assert_eq!(composed["recipeId"], "composed-retry-ok");
    assert_eq!(composed["provenance"]["attempts"], 2);
    assert_eq!(provider.calls.load(Ordering::SeqCst), 2);
    let prompts = provider.prompts.lock().unwrap();
    assert!(prompts[0].contains("Normative catalog:"));
    assert!(!prompts[0].contains("tenantId"));

    // Reserved primitive is rejected on both attempts -> refusal, never deployable.
    let provider = Arc::new(ScriptedProvider::new(vec![
        Ok(composed_recipe("composed-unsafe-a", "loop")),
        Ok(composed_recipe("composed-unsafe-b", "loop")),
    ]));
    let app = router_with_services(
        config_with_token(None),
        provider.clone(),
        Arc::new(DeterministicReviewer),
    );
    let (status, refused) = call(
        &app,
        Method::POST,
        "/v1/compose",
        None,
        Some(json!({"intent": "another unmatched request"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{refused}");
    assert_eq!(refused["kind"], "refusal", "{refused}");
    assert_eq!(refused["refusal"]["code"], "composition_failed");
    assert_eq!(refused["refusal"]["attempts"], 2);
    assert_eq!(provider.calls.load(Ordering::SeqCst), 2);

    // Provider unavailable fails closed after retry.
    let provider = Arc::new(ScriptedProvider::new(vec![
        Err(ProviderError::Unavailable("down".into())),
        Err(ProviderError::Unavailable("down".into())),
    ]));
    let app = router_with_services(
        config_with_token(None),
        provider.clone(),
        Arc::new(DeterministicReviewer),
    );
    let (status, refused) = call(
        &app,
        Method::POST,
        "/v1/compose",
        None,
        Some(json!({"intent": "third unmatched request"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(refused["kind"], "refusal");
    assert_eq!(refused["refusal"]["code"], "composition_failed");
    assert_eq!(provider.calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn keyword_alert_recipe_slots_localization_validation_compile_and_preview() {
    let app = router_with_reviewer(
        config_with_token(Some("engine-secret")),
        Arc::new(DeterministicReviewer),
    );
    let (status, catalog) = call(
        &app,
        Method::GET,
        "/v1/catalog?locale=fr-FR",
        Some("engine-secret"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{catalog}");
    let meta = catalog["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|recipe| recipe["id"] == "keyword-alert")
        .expect("keyword-alert recipe metadata");
    assert_eq!(meta["label"], "Alerte mot-clé");
    assert_eq!(meta["capabilities"], json!(["read_content", "post_message"]));

    let (status, matched) = call(
        &app,
        Method::POST,
        "/v1/match",
        Some("engine-secret"),
        Some(json!({"intent": "alert me when someone mentions a keyword", "locale": "en"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{matched}");
    assert_eq!(matched["recipeId"], "keyword-alert");

    let (status, needs_slots) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "keyword-alert"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{needs_slots}");
    assert_eq!(needs_slots["kind"], "needs_slots");
    let missing: Vec<&str> = needs_slots["slots"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|slot| slot["name"].as_str())
        .collect();
    assert_eq!(missing, vec!["keyword", "reply"]);

    let slots = json!({
        "keyword": "ProjectX",
        "reply": "Alert: ProjectX was mentioned."
    });
    let (status, composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({"recipeId": "keyword-alert", "slots": slots})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{composed}");
    assert_eq!(composed["kind"], "composition");
    let handler = &composed["recipe"]["handlers"]["message"];
    assert_eq!(handler["type"], "watch-pattern");
    assert_eq!(handler["config"]["pattern"], "ProjectX");
    assert_eq!(handler["config"]["target"], "text");
    assert_eq!(handler["config"]["filters"]["senderType"], "user");
    assert_eq!(handler["config"]["roomScope"], "current");
    let child = &handler["children"][0];
    assert_eq!(child["type"], "post-response");
    assert_eq!(child["config"]["text"], "Alert: ProjectX was mentioned.");
    assert_eq!(child["config"]["contentType"], "text");
    assert_eq!(child["config"]["replyTo"], "{{ctx.event.payload.messageId}}");

    // Explicit regex mode is accepted after substitution and validated.
    let (status, regex_composed) = call(
        &app,
        Method::POST,
        "/v1/compose",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "keyword-alert",
            "slots": {"keyword": "re:Project[XYZ]+", "reply": "Project mentioned"}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{regex_composed}");
    assert_eq!(regex_composed["kind"], "composition");
    assert_eq!(
        regex_composed["recipe"]["handlers"]["message"]["config"]["pattern"],
        "re:Project[XYZ]+"
    );

    let mut invalid = composed["recipe"].clone();
    invalid["handlers"]["message"]["config"]["pattern"] = json!("re:[");
    let (status, validation) = call(
        &app,
        Method::POST,
        "/v1/validate",
        Some("engine-secret"),
        Some(json!({"recipe": invalid})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{validation}");
    assert_eq!(validation["valid"], false);
    assert!(validation["errors"]
        .as_array()
        .unwrap()
        .iter()
        .any(|error| error["code"] == "invalid_watch_pattern"));

    let bot_keys = BotKeys::generate();
    let bot_pub = bot_keys.public_keys().command_pubkey;
    let (status, compiled) = call(
        &app,
        Method::POST,
        "/v1/compile",
        Some("engine-secret"),
        Some(json!({
            "recipeId": "keyword-alert",
            "slots": slots,
            "capsuleId": "cap_keyword_alert",
            "botCommandPubkey": bot_pub
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{compiled}");
    assert_eq!(compiled["ast"]["nodes"][0]["type"], "watch-pattern");
    assert_eq!(
        compiled["ast"]["nodes"][0]["children"][0]["type"],
        "post-response"
    );

    let (status, preview) = call(
        &app,
        Method::POST,
        "/v1/preview",
        Some("engine-secret"),
        Some(json!({"composition": composed})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    let effect = preview["effects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|effect| effect["type"] == "room_message")
        .expect("preview room_message effect");
    assert_eq!(effect["text"], "Alert: ProjectX was mentioned.");
    assert_eq!(effect["contentType"], "text");
    assert_eq!(effect["replyTo"], "preview_message");
}
