use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    #[error("validation failed: {0}")]
    Validation(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("refused: {0}")]
    Refusal(String),
    #[error("unauthorized")]
    Unauthorized,
    #[error("internal error: {0}")]
    Internal(String),
}

impl IntoResponse for EngineError {
    fn into_response(self) -> Response {
        let (status, code, message, details): (StatusCode, &str, String, Option<Value>) = match self {
            EngineError::Validation(msg) => (StatusCode::BAD_REQUEST, "validation_failed", msg, None),
            EngineError::NotFound(msg) => (StatusCode::NOT_FOUND, "not_found", msg, None),
            EngineError::Refusal(code) => (StatusCode::UNPROCESSABLE_ENTITY, "refusal", code, None),
            EngineError::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized", "invalid service credential".to_string(), None),
            EngineError::Internal(msg) => (StatusCode::INTERNAL_SERVER_ERROR, "internal_error", msg, None),
        };
        let body = json!({
            "error": {
                "code": code,
                "message": message,
                "details": details
            }
        });
        (status, Json::<Value>(body)).into_response()
    }
}
