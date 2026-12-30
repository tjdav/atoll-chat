use crate::bot::util::{format_db_time, new_id};
use crate::bot_signing::ServerSigningKey;
use crate::error::ApiError;
use bot_proto::signing::{
    canonical_signing_bytes, ActorContext, EventContext, OriginContext,
    SignatureBlock, SignedEventEnvelope,
};
use chrono::Utc;
use serde_json::Value;
use sqlx::{Row, SqlitePool};

pub fn actor_user(user_id: &str, roles: Vec<String>, chain: Vec<String>) -> ActorContext {
    ActorContext {
        kind: "user".to_string(),
        id: user_id.to_string(),
        roles,
        chain,
    }
}

pub fn actor_kind(kind: &str, id: &str, roles: Vec<String>) -> ActorContext {
    ActorContext {
        kind: kind.to_string(),
        id: id.to_string(),
        roles,
        chain: Vec::new(),
    }
}

pub fn origin_capsule(
    capsule_id: &str,
    capsule_version: &str,
    surface_id: Option<String>,
    action: Option<String>,
) -> OriginContext {
    OriginContext {
        kind: "capsule".to_string(),
        capsule_id: Some(capsule_id.to_string()),
        capsule_version: Some(capsule_version.to_string()),
        surface_id,
        action,
    }
}

pub fn event_context(
    actor: ActorContext,
    room_id: &str,
    session_id: Option<String>,
    origin: Option<OriginContext>,
    locale: Option<String>,
    timezone: Option<String>,
    request_id: Option<String>,
) -> EventContext {
    EventContext {
        actor,
        room_id: room_id.to_string(),
        session_id,
        origin,
        locale,
        timezone,
        request_id,
    }
}

pub async fn append_event(
    pool: &SqlitePool,
    signing_key: &ServerSigningKey,
    bot_id: &str,
    event_type: &str,
    context: EventContext,
    payload: Value,
) -> Result<SignedEventEnvelope, ApiError> {
    let mut tx = pool.begin().await?;
    let seq: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_events WHERE bot_id = ?",
    )
    .bind(bot_id)
    .fetch_one(&mut *tx)
    .await?;
    let now = Utc::now();
    let mut envelope = SignedEventEnvelope {
        schema_version: "1.0".to_string(),
        event_id: new_id("evt"),
        seq: seq as u64,
        bot_id: bot_id.to_string(),
        event_type: event_type.to_string(),
        created_at: format_db_time(now).replace(' ', "T") + "Z",
        created_at_ms: now.timestamp_millis(),
        context,
        payload,
        signature: SignatureBlock {
            alg: "ed25519".to_string(),
            key_id: signing_key.key_id().to_string(),
            value: String::new(),
        },
    };
    let bytes = canonical_signing_bytes(&envelope)
        .map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
    let sig = signing_key.sign(&bytes);
    envelope.signature.value = sig;
    let envelope_json = serde_json::to_string(&envelope)
        .map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
    sqlx::query(
        "INSERT INTO bot_events (bot_id, seq, event_id, event_type, envelope_json) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(bot_id)
    .bind(seq)
    .bind(&envelope.event_id)
    .bind(event_type)
    .bind(envelope_json)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(envelope)
}

/// Signing helper for tests/tools; verifies using the server signing key format.
pub fn verify_envelope_with_key(
    envelope: &SignedEventEnvelope,
    public_key_b64: &str,
) -> Result<(), ApiError> {
    bot_proto::signing::verify_envelope(envelope, public_key_b64)
        .map_err(|e| ApiError::BadRequest(format!("invalid_event_signature:{e}")))
}

pub async fn read_events(
    pool: &SqlitePool,
    bot_id: &str,
    since_seq: i64,
    limit: i64,
) -> Result<Vec<SignedEventEnvelope>, ApiError> {
    let rows = sqlx::query(
        r#"
        SELECT envelope_json FROM bot_events
        WHERE bot_id = ? AND seq > ?
        ORDER BY seq ASC
        LIMIT ?
        "#,
    )
    .bind(bot_id)
    .bind(since_seq)
    .bind(limit.clamp(1, 500))
    .fetch_all(pool)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let raw: String = row.try_get("envelope_json")?;
        let env: SignedEventEnvelope = serde_json::from_str(&raw)
            .map_err(|e| ApiError::Internal(anyhow::anyhow!(e)))?;
        out.push(env);
    }
    Ok(out)
}

pub async fn ack_events(pool: &SqlitePool, bot_id: &str, seq: i64) -> Result<i64, ApiError> {
    if seq < 0 {
        return Err(ApiError::BadRequest("invalid_seq".to_string()));
    }
    let max_seq: Option<i64> = sqlx::query_scalar("SELECT MAX(seq) FROM bot_events WHERE bot_id = ?")
        .bind(bot_id)
        .fetch_optional(pool)
        .await?;
    let clamped = seq.min(max_seq.unwrap_or(0));
    sqlx::query(
        r#"
        INSERT INTO bot_event_cursors (bot_id, acked_seq, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(bot_id) DO UPDATE SET
            acked_seq = MAX(acked_seq, excluded.acked_seq),
            updated_at = CURRENT_TIMESTAMP
        "#,
    )
    .bind(bot_id)
    .bind(clamped)
    .execute(pool)
    .await?;
    let acked: i64 = sqlx::query_scalar("SELECT acked_seq FROM bot_event_cursors WHERE bot_id = ?")
        .bind(bot_id)
        .fetch_one(pool)
        .await?;
    Ok(acked)
}

pub async fn event_cursor(pool: &SqlitePool, bot_id: &str) -> Result<i64, ApiError> {
    let seq: Option<i64> =
        sqlx::query_scalar("SELECT acked_seq FROM bot_event_cursors WHERE bot_id = ?")
            .bind(bot_id)
            .fetch_optional(pool)
            .await?;
    Ok(seq.unwrap_or(0))
}
