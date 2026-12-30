use crate::attachments::{self, AttachmentError, AttachmentView, UploadRequest};
use crate::bot::auth::BotAuth;
use crate::bot::commands::decode_ciphertext;
use crate::bot::grants::require_capability;
use crate::error::ApiError;
use crate::limits;
use axum::http::StatusCode;
use serde::Deserialize;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct BotUploadAttachmentRequest {
    /// Base64url/base64 C2SP chunked ciphertext.
    #[serde(alias = "data_base64", alias = "data")]
    pub ciphertext: String,
    #[serde(alias = "claimedId")]
    pub claimed_id: String,
    #[serde(alias = "plaintextSize")]
    pub plaintext_size: i64,
    #[serde(alias = "encryptedSize")]
    pub encrypted_size: i64,
    #[serde(alias = "chunkSize")]
    pub chunk_size: i64,
    #[serde(alias = "chunkCount")]
    pub chunk_count: i64,
    #[serde(alias = "noncePrefix")]
    pub nonce_prefix: String,
    #[serde(alias = "baseCounter")]
    pub base_counter: i64,
    #[serde(alias = "contentType")]
    pub content_type: String,
    #[serde(default)]
    pub filename: Option<String>,
}

fn map_attachment_error(err: AttachmentError) -> ApiError {
    match err {
        AttachmentError::NotFound => ApiError::NotFound("attachment_not_found".to_string()),
        AttachmentError::RoomNotFound => ApiError::NotFound("room_not_found".to_string()),
        AttachmentError::AlreadyExists => ApiError::Conflict("attachment_exists".to_string()),
        AttachmentError::Forbidden | AttachmentError::NotAMember => {
            ApiError::Forbidden("not_attachment_authorized".to_string())
        }
        AttachmentError::HashMismatch { .. }
        | AttachmentError::InvalidBucketSize(_)
        | AttachmentError::InvalidManifest(_)
        | AttachmentError::RangeOutOfBounds { .. }
        | AttachmentError::InvalidRange { .. } => ApiError::BadRequest(err.to_string()),
        AttachmentError::PresignNotSupported => {
            ApiError::BadRequest("presign_not_supported".to_string())
        }
        AttachmentError::Database(e) => ApiError::Internal(e.into()),
        AttachmentError::Storage(e) => ApiError::Internal(anyhow::anyhow!(e)),
    }
}

pub async fn upload_attachment(
    state: &crate::AppState,
    auth: &BotAuth,
    room_id: &str,
    req: BotUploadAttachmentRequest,
) -> Result<AttachmentView, ApiError> {
    require_capability(&state.pool, &auth.bot_id, room_id, "post_message").await?;
    require_capability(&state.pool, &auth.bot_id, room_id, "post_attachment").await?;
    let room_limit: Option<Option<i64>> =
        sqlx::query_scalar("SELECT max_file_size_bytes FROM rooms WHERE id = ?")
            .bind(room_id)
            .fetch_optional(&state.pool)
            .await?;
    let room_override = match room_limit {
        Some(limit) => limit,
        None => return Err(ApiError::NotFound("room_not_found".to_string())),
    };
    let effective_limit = limits::effective_file_size_limit(
        room_override,
        state.config.max_file_size_bytes as i64,
        state.server_hard_max.file_size_bytes,
    ) as u64;
    let data = decode_ciphertext(&req.ciphertext)?;
    if data.len() as u64 > effective_limit {
        return Err(ApiError::InternalCustom(
            StatusCode::PAYLOAD_TOO_LARGE,
            "file_too_large".to_string(),
        ));
    }
    let upload_req = UploadRequest {
        room_id: Some(room_id.to_string()),
        uploader_id: auth.owner_user_id.clone(),
        uploader_client_id: Some(auth.bot_id.clone()),
        content_type: req.content_type,
        data,
        claimed_id: req.claimed_id,
        plaintext_size: req.plaintext_size,
        encrypted_size: req.encrypted_size,
        chunk_size: req.chunk_size,
        chunk_count: req.chunk_count,
        nonce_prefix: req.nonce_prefix,
        base_counter: req.base_counter,
    };
    attachments::upload_attachment_for_bot(
        &state.pool,
        state.storage.as_ref(),
        &state.config,
        upload_req,
    )
    .await
    .map_err(map_attachment_error)
}
