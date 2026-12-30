//! Deterministic mock builder/engine/runtime servers shared by bot-platform tests.
#![allow(dead_code)]

use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

pub struct MockBotServices {
    pub server: MockServer,
}

impl MockBotServices {
    pub async fn start() -> Self {
        let server = MockServer::start().await;
        let services = Self { server };
        services.mount_engine().await;
        services.mount_runtime().await;
        services
    }

    pub fn url(&self) -> String {
        self.server.uri()
    }

    async fn mount_engine(&self) {
        let routes = [
            ("/v1/match", json!({ "kind": "match", "recipeId": "magic-8-ball", "confidence": 1.0 })),
            ("/v1/compose", json!({ "kind": "composition", "recipeId": "magic-8-ball", "slots": {} })),
            ("/v1/validate", json!({ "valid": true, "errors": [] })),
            ("/v1/compile", json!({ "valid": true, "version": "1.0.0" })),
            ("/v1/preview", json!({ "kind": "preview", "effects": [] })),
            ("/v1/catalog", json!({ "catalogVersion": "1.0", "primitives": [], "recipes": [] })),
        ];
        for (route, body) in routes {
            Mock::given(method("POST"))
                .and(path(route))
                .respond_with(ResponseTemplate::new(200).set_body_json(body))
                .mount(&self.server)
                .await;
        }
        Mock::given(method("GET"))
            .and(path("/v1/catalog"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "catalogVersion": "1.0",
                "primitives": [],
                "recipes": []
            })))
            .mount(&self.server)
            .await;
    }

    async fn mount_runtime(&self) {
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/enroll"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "runtimeId": "rt_test",
                "protocolVersion": "1.0"
            })))
            .mount(&self.server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/runtime/heartbeat"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "ok": true })))
            .mount(&self.server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v1/runtime/assignments"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "assignments": [] })))
            .mount(&self.server)
            .await;
    }

    pub async fn last_request_body(&self, path_suffix: &str) -> Option<Value> {
        let requests = self.server.received_requests().await?;
        requests
            .iter()
            .rev()
            .find(|r| r.url.path().ends_with(path_suffix))
            .and_then(|r| serde_json::from_slice(&r.body).ok())
    }
}
