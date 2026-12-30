mod common;

use bot_proto::schema::fixtures;
use bot_proto::test_profile::{
    deterministic_llm_completion, deterministic_reviewer_decision, ProviderSelection,
    ServiceProfile,
};
use serde_json::json;

#[test]
fn shared_schema_fixtures_are_usable_from_server_layer() {
    assert_eq!(fixtures::VALID.len(), 9);
    assert_eq!(fixtures::INVALID.len(), 9);
    for fixture in fixtures::VALID {
        bot_proto::schema::validate_str(fixture.kind, fixture.json)
            .unwrap_or_else(|e| panic!("{}: {e}", fixture.name));
    }
    for fixture in fixtures::INVALID {
        assert!(bot_proto::schema::validate_str(fixture.kind, fixture.json).is_err());
    }
}

#[test]
fn test_profile_stubs_are_only_accepted_explicitly() {
    let selection = ProviderSelection::default();
    assert!(selection.validate(ServiceProfile::Production).is_err());
    assert!(selection.validate(ServiceProfile::Test).is_ok());
    assert_eq!(
        deterministic_llm_completion("magic 8 ball"),
        deterministic_llm_completion("magic 8 ball")
    );
    assert!(deterministic_reviewer_decision("<template><button>Ask</button></template>").is_ok());
    assert!(deterministic_reviewer_decision("<template><img onerror=\"eval(x)\"></template>").is_err());
}

#[test]
fn server_bot_config_refuses_production_without_providers() {
    let mut cfg = server::bot_config::BotConfig::default();
    cfg.engine_available = true;
    assert!(cfg.validate_for_env("production").is_err());
    cfg.engine_profile = "test".to_string();
    assert!(cfg.validate_for_env("production").is_err());
    assert!(cfg.validate_for_env("development").is_ok());
}

#[tokio::test]
async fn mock_builder_runtime_and_engine_servers_are_deterministic() {
    let services = common::bot_mocks::MockBotServices::start().await;
    let client = reqwest::Client::new();
    let match_resp: serde_json::Value = client
        .post(format!("{}/v1/match", services.url()))
        .json(&json!({ "intent": "magic 8 ball" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(match_resp["recipeId"], "magic-8-ball");
    assert_eq!(
        services.last_request_body("/v1/match").await.unwrap()["intent"],
        "magic 8 ball"
    );

    let enroll: serde_json::Value = client
        .post(format!("{}/api/v1/runtime/enroll", services.url()))
        .json(&json!({ "token": "test" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(enroll["protocolVersion"], "1.0");

    let assignments: serde_json::Value = client
        .get(format!("{}/api/v1/runtime/assignments", services.url()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(assignments["assignments"], json!([]));
}
