//! LiveKit media backend: room naming and access-token minting.
//!
//! Two token providers share one config:
//! - local signer: the server holds the LiveKit API key/secret
//!   (`LIVEKIT_URL` + `LIVEKIT_API_KEY` + `LIVEKIT_API_SECRET`);
//! - HTTP broker: the server authenticates to an operator endpoint with an
//!   instance credential (`LIVEKIT_TOKEN_ENDPOINT` + `LIVEKIT_INSTANCE_TOKEN`)
//!   and receives `{url, room, token, expires_at}`. The broker holds the
//!   cluster secret, so a tenant server cannot mint tokens for other rooms.

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

/// Default token lifetime.
pub const TOKEN_TTL_SECONDS: i64 = 900;

/// LiveKit connection details returned by a join.
#[derive(Debug, Clone, Serialize)]
pub struct LiveKitJoin {
    pub url: String,
    pub room: String,
    pub token: String,
    pub expires_at: DateTime<Utc>,
}

/// Room name: `<namespace>:call:<call_id>` (or `call:<call_id>` without a
/// namespace). The namespace isolates a deployment that shares a cluster.
pub fn room_name(namespace: &str, call_id: &str) -> String {
    if namespace.is_empty() {
        format!("call:{call_id}")
    } else {
        format!("{namespace}:call:{call_id}")
    }
}

/// Participant identity: `<user_id>:<client_id>` keeps devices distinct.
pub fn identity(user_id: &str, client_id: &str) -> String {
    format!("{user_id}:{client_id}")
}

/// Signs a LiveKit JWT locally (HS256). Returns the token and expiry.
pub fn mint_local_token(
    api_key: &str,
    api_secret: &str,
    room: &str,
    identity: &str,
    ttl: Duration,
) -> Result<(String, DateTime<Utc>), String> {
    let now = Utc::now();
    let exp = now + ttl;
    let claims = serde_json::json!({
        "iss": api_key,
        "sub": identity,
        "nbf": now.timestamp(),
        "exp": exp.timestamp(),
        "video": {
            "roomJoin": true,
            "room": room,
            "canPublish": true,
            "canSubscribe": true,
            "canPublishData": true
        }
    });
    let token = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS256),
        &claims,
        &jsonwebtoken::EncodingKey::from_secret(api_secret.as_bytes()),
    )
    .map_err(|e| format!("livekit token: {e}"))?;
    Ok((token, exp))
}

/// Request sent to the token broker.
#[derive(Debug, Serialize)]
pub struct BrokerRequest<'a> {
    pub tenant_id: &'a str,
    pub call_id: &'a str,
    pub room_id: &'a str,
    pub user_id: &'a str,
    pub client_id: &'a str,
    pub role: &'a str,
    pub requested_ttl_seconds: i64,
}

/// Broker response.
#[derive(Debug, Deserialize)]
pub struct BrokerResponse {
    pub url: String,
    pub room: String,
    pub token: String,
    pub expires_at: DateTime<Utc>,
}

/// Mints a token through the operator broker.
pub async fn mint_from_broker(
    endpoint: &str,
    instance_token: &str,
    req: &BrokerRequest<'_>,
) -> Result<BrokerResponse, String> {
    let resp = reqwest::Client::new()
        .post(endpoint)
        .bearer_auth(instance_token)
        .json(req)
        .send()
        .await
        .map_err(|e| format!("livekit broker: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("livekit broker returned {}", resp.status()));
    }
    resp.json::<BrokerResponse>()
        .await
        .map_err(|e| format!("livekit broker response: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{DecodingKey, Validation};

    #[test]
    fn room_name_uses_namespace() {
        assert_eq!(room_name("", "c1"), "call:c1");
        assert_eq!(room_name("acme", "c1"), "acme:call:c1");
    }

    #[test]
    fn identity_distinguishes_devices() {
        assert_eq!(identity("u1", "d1"), "u1:d1");
    }

    #[test]
    fn local_token_has_livekit_grants() {
        let (token, exp) = mint_local_token("key1", "secret1", "acme:call:c1", "u1:d1", Duration::minutes(15))
            .expect("token");
        assert!(exp > Utc::now());
        let mut validation = Validation::new(jsonwebtoken::Algorithm::HS256);
        validation.set_required_spec_claims(&["exp", "iss", "sub"]);
        let data = jsonwebtoken::decode::<serde_json::Value>(
            &token,
            &DecodingKey::from_secret(b"secret1"),
            &validation,
        )
        .expect("decode");
        assert_eq!(data.claims["iss"], "key1");
        assert_eq!(data.claims["sub"], "u1:d1");
        assert_eq!(data.claims["video"]["room"], "acme:call:c1");
        assert_eq!(data.claims["video"]["roomJoin"], true);
    }

    #[tokio::test]
    async fn broker_request_and_response() {
        use wiremock::matchers::{bearer_token, header, method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let mock = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/livekit/token"))
            .and(bearer_token("inst-token"))
            .and(header("content-type", "application/json"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "url": "wss://rtc.example.org",
                "room": "t_acme:call:c1",
                "token": "jwt",
                "expires_at": "2026-12-20T10:15:00Z"
            })))
            .mount(&mock)
            .await;

        let out = mint_from_broker(&(mock.uri() + "/livekit/token"), "inst-token", &BrokerRequest {
            tenant_id: "ten_1",
            call_id: "c1",
            room_id: "r1",
            user_id: "u1",
            client_id: "d1",
            role: "publisher",
            requested_ttl_seconds: 900,
        })
        .await
        .expect("broker");
        assert_eq!(out.room, "t_acme:call:c1");
        assert_eq!(out.url, "wss://rtc.example.org");
    }

    #[tokio::test]
    async fn broker_failure_is_an_error() {
        use wiremock::matchers::method;
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let mock = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(403))
            .mount(&mock)
            .await;

        let err = mint_from_broker(&(mock.uri() + "/livekit/token"), "bad", &BrokerRequest {
            tenant_id: "ten_1",
            call_id: "c1",
            room_id: "r1",
            user_id: "u1",
            client_id: "d1",
            role: "publisher",
            requested_ttl_seconds: 900,
        })
        .await;
        assert!(err.is_err());
    }

    #[test]
    fn broker_request_serializes_tenant_id() {
        let value = serde_json::to_value(BrokerRequest {
            tenant_id: "ten_1",
            call_id: "c1",
            room_id: "r1",
            user_id: "u1",
            client_id: "d1",
            role: "publisher",
            requested_ttl_seconds: 900,
        })
        .unwrap();
        assert_eq!(value["tenant_id"], "ten_1");
    }
}
