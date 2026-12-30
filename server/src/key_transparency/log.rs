use crate::error::ApiError;
use crate::key_transparency::merkle::leaf_hash;
use sqlx::SqliteConnection;

/// Appends an identity-rotation leaf for a user, chaining to their previous
/// leaf. Returns the new `leaf_index`.
pub async fn append_user_rotation_leaf(
    tx: &mut SqliteConnection,
    user_id: &str,
    username_token: &str,
    identity_pubkey: &str,
    reason: &str,
) -> Result<i64, ApiError> {
    let previous_leaf_index: Option<i64> = sqlx::query_scalar(
        "SELECT MAX(leaf_index) FROM key_transparency_log WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;

    let hash = leaf_hash(username_token, identity_pubkey);
    let leaf_index: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO key_transparency_log
            (user_id, username_token, identity_pubkey, leaf_hash, reason, previous_leaf_index)
        VALUES (?, ?, ?, ?, ?, ?)
        RETURNING leaf_index
        "#,
    )
    .bind(user_id)
    .bind(username_token)
    .bind(identity_pubkey)
    .bind(&hash[..])
    .bind(reason)
    .bind(previous_leaf_index)
    .fetch_one(tx)
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;

    Ok(leaf_index)
}


/// Appends a user encryption-key rotation leaf while preserving the existing
/// identity leaf hash. Returns the new `leaf_index`.
pub async fn append_encryption_key_leaf(
    tx: &mut SqliteConnection,
    user_id: &str,
    username_token: &str,
    identity_pubkey: &str,
    encryption_pubkey: &str,
    encryption_key_version: i64,
) -> Result<i64, ApiError> {
    let previous_leaf_index: Option<i64> = sqlx::query_scalar(
        "SELECT MAX(leaf_index) FROM key_transparency_log WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;
    let hash = leaf_hash(username_token, identity_pubkey);
    let leaf_index: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO key_transparency_log
            (user_id, username_token, identity_pubkey, leaf_hash, reason, previous_leaf_index,
             encryption_pubkey, encryption_key_version)
        VALUES (?, ?, ?, ?, 'encryption-key-rotation', ?, ?, ?)
        RETURNING leaf_index
        "#,
    )
    .bind(user_id)
    .bind(username_token)
    .bind(identity_pubkey)
    .bind(&hash[..])
    .bind(previous_leaf_index)
    .bind(encryption_pubkey)
    .bind(encryption_key_version)
    .fetch_one(tx)
    .await
    .map_err(|e| ApiError::Internal(e.into()))?;
    Ok(leaf_index)
}
