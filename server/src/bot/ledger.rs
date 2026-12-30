use crate::bot::commands::{decode_ciphertext, encode_ciphertext};
use crate::bot::util::new_id;
use crate::error::ApiError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
pub struct AppendLedgerRequest {
    pub ciphertext: String,
    pub prev_hash: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct LedgerEntryView {
    pub id: String,
    pub stream_id: String,
    pub seq: i64,
    pub ciphertext: String,
    pub prev_hash: String,
    pub entry_hash: String,
    pub created_at: DateTime<Utc>,
}

pub fn compute_entry_hash(prev_hash: &[u8], seq: i64, ciphertext: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"atoll-bot-ledger-v1\0");
    hasher.update(prev_hash);
    hasher.update(seq.to_be_bytes());
    hasher.update((ciphertext.len() as u64).to_be_bytes());
    hasher.update(ciphertext);
    hasher.finalize().into()
}

fn row_to_view(row: &sqlx::sqlite::SqliteRow) -> Result<LedgerEntryView, ApiError> {
    let ct: Vec<u8> = row.try_get("ciphertext")?;
    let prev: Vec<u8> = row.try_get("prev_hash")?;
    let hash: Vec<u8> = row.try_get("entry_hash")?;
    Ok(LedgerEntryView {
        id: row.try_get("id")?,
        stream_id: row.try_get("stream_id")?,
        seq: row.try_get("seq")?,
        ciphertext: encode_ciphertext(&ct),
        prev_hash: encode_ciphertext(&prev),
        entry_hash: encode_ciphertext(&hash),
        created_at: row.try_get("created_at")?,
    })
}

pub async fn append_ledger_entry(
    pool: &SqlitePool,
    bot_id: &str,
    stream_id: &str,
    req: AppendLedgerRequest,
) -> Result<LedgerEntryView, ApiError> {
    if stream_id.is_empty() || stream_id.len() > 128 {
        return Err(ApiError::BadRequest("invalid_stream_id".to_string()));
    }
    let ciphertext = decode_ciphertext(&req.ciphertext)?;
    if ciphertext.is_empty() {
        return Err(ApiError::BadRequest("empty_ledger_entry".to_string()));
    }
    let mut tx = pool.begin().await?;
    let last = sqlx::query(
        "SELECT seq, entry_hash FROM bot_ledger_entries WHERE bot_id = ? AND stream_id = ? ORDER BY seq DESC LIMIT 1",
    )
    .bind(bot_id)
    .bind(stream_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (next_seq, prev_hash): (i64, Vec<u8>) = match last {
        Some(row) => (
            row.try_get::<i64, _>("seq")? + 1,
            row.try_get::<Vec<u8>, _>("entry_hash")?,
        ),
        None => (1, vec![0u8; 32]),
    };
    if let Some(expected_prev) = req.prev_hash {
        let decoded = decode_ciphertext(&expected_prev)?;
        if decoded != prev_hash {
            return Err(ApiError::Conflict("ledger_prev_hash_mismatch".to_string()));
        }
    }
    let entry_hash = compute_entry_hash(&prev_hash, next_seq, &ciphertext);
    let id = new_id("led");
    sqlx::query(
        "INSERT INTO bot_ledger_entries (id, bot_id, stream_id, seq, ciphertext, prev_hash, entry_hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(bot_id)
    .bind(stream_id)
    .bind(next_seq)
    .bind(&ciphertext)
    .bind(&prev_hash)
    .bind(&entry_hash[..])
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let row = sqlx::query("SELECT * FROM bot_ledger_entries WHERE id = ?")
        .bind(&id)
        .fetch_one(pool)
        .await?;
    row_to_view(&row)
}

pub async fn list_ledger_entries(
    pool: &SqlitePool,
    bot_id: &str,
    stream_id: &str,
    since_seq: i64,
    limit: i64,
) -> Result<Vec<LedgerEntryView>, ApiError> {
    let rows = sqlx::query(
        "SELECT * FROM bot_ledger_entries WHERE bot_id = ? AND stream_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
    )
    .bind(bot_id)
    .bind(stream_id)
    .bind(since_seq)
    .bind(limit.clamp(1, 500))
    .fetch_all(pool)
    .await?;
    rows.iter().map(row_to_view).collect()
}

pub async fn verify_ledger_stream(
    pool: &SqlitePool,
    bot_id: &str,
    stream_id: &str,
) -> Result<Value, ApiError> {
    let rows = sqlx::query(
        "SELECT * FROM bot_ledger_entries WHERE bot_id = ? AND stream_id = ? ORDER BY seq ASC",
    )
    .bind(bot_id)
    .bind(stream_id)
    .fetch_all(pool)
    .await?;
    let mut expected_seq = 1i64;
    let mut expected_prev = vec![0u8; 32];
    for row in rows {
        let seq: i64 = row.try_get("seq")?;
        let ct: Vec<u8> = row.try_get("ciphertext")?;
        let prev: Vec<u8> = row.try_get("prev_hash")?;
        let hash: Vec<u8> = row.try_get("entry_hash")?;
        if seq != expected_seq || prev != expected_prev {
            return Ok(json!({ "valid": false, "brokenAtSeq": seq }));
        }
        let computed = compute_entry_hash(&prev, seq, &ct);
        if computed.as_slice() != hash.as_slice() {
            return Ok(json!({ "valid": false, "brokenAtSeq": seq }));
        }
        expected_prev = hash;
        expected_seq += 1;
    }
    Ok(json!({ "valid": true, "entries": expected_seq - 1 }))
}
