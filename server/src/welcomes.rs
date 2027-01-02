use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{Row, SqlitePool};
use ulid::Ulid;
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct WelcomeView {
    pub id: String,
    pub room_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipient_user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recipient_bot_id: Option<String>,
    /// Alias for `recipient_bot_id` on bot-targeted welcomes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    pub recipient_client_id: String,
    #[schema(value_type = String, example = "2026-10-12T00:00:00Z")]
    pub created_at: DateTime<Utc>,
    pub consumed: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum WelcomeError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("welcome not found")]
    NotFound,
    #[error("welcome already consumed")]
    AlreadyConsumed,
}

fn view_from_row(row: &sqlx::sqlite::SqliteRow) -> WelcomeView {
    let recipient_bot_id: Option<String> = row.get("recipient_bot_id");
    WelcomeView {
        id: row.get("id"),
        room_id: row.get("room_id"),
        recipient_user_id: row.get("recipient_user_id"),
        recipient_bot_id: recipient_bot_id.clone(),
        bot_id: recipient_bot_id,
        recipient_client_id: row.get("recipient_client_id"),
        created_at: row.get("created_at"),
        consumed: row.get::<i64, _>("consumed") != 0,
    }
}

pub async fn create_welcome(
    conn: &mut sqlx::SqliteConnection,
    room_id: &str,
    recipient_user_id: &str,
    recipient_client_id: &str,
    welcome_data: &[u8],
) -> Result<String, WelcomeError> {
    let id = Ulid::new().to_string();
    sqlx::query(
        r#"
        INSERT INTO welcomes (id, room_id, recipient_user_id, recipient_client_id, welcome_data, consumed)
        VALUES (?, ?, ?, ?, ?, 0)
        "#,
    )
    .bind(&id)
    .bind(room_id)
    .bind(recipient_user_id)
    .bind(recipient_client_id)
    .bind(welcome_data)
    .execute(conn)
    .await?;
    Ok(id)
}

pub async fn create_bot_welcome(
    conn: &mut sqlx::SqliteConnection,
    room_id: &str,
    recipient_bot_id: &str,
    recipient_client_id: &str,
    welcome_data: &[u8],
) -> Result<String, WelcomeError> {
    let id = Ulid::new().to_string();
    sqlx::query(
        r#"
        INSERT INTO welcomes (id, room_id, recipient_bot_id, recipient_client_id, welcome_data, consumed)
        VALUES (?, ?, ?, ?, ?, 0)
        "#,
    )
    .bind(&id)
    .bind(room_id)
    .bind(recipient_bot_id)
    .bind(recipient_client_id)
    .bind(welcome_data)
    .execute(conn)
    .await?;
    Ok(id)
}

pub async fn list_pending(
    pool: &SqlitePool,
    user_id: &str,
) -> Result<Vec<WelcomeView>, WelcomeError> {
    let rows = sqlx::query(
        r#"
        SELECT w.id, w.room_id, w.recipient_user_id, w.recipient_bot_id,
               w.recipient_client_id, w.created_at, w.consumed
        FROM welcomes w
        JOIN rooms r ON r.id = w.room_id
        WHERE w.recipient_user_id = ? AND w.consumed = 0
        ORDER BY w.created_at DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(view_from_row).collect())
}

pub async fn list_pending_bot(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<Vec<WelcomeView>, WelcomeError> {
    let rows = sqlx::query(
        r#"
        SELECT w.id, w.room_id, w.recipient_user_id, w.recipient_bot_id,
               w.recipient_client_id, w.created_at, w.consumed
        FROM welcomes w
        JOIN rooms r ON r.id = w.room_id
        WHERE w.recipient_bot_id = ? AND w.consumed = 0
        ORDER BY w.created_at DESC
        "#,
    )
    .bind(bot_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(view_from_row).collect())
}

pub async fn consume_welcome(
    pool: &SqlitePool,
    user_id: &str,
    welcome_id: &str,
) -> Result<WelcomeView, WelcomeError> {
    let mut tx = pool.begin().await?;
    let row_opt = sqlx::query(
        r#"
        SELECT w.id, w.room_id, w.recipient_user_id, w.recipient_bot_id,
               w.recipient_client_id, w.created_at, w.consumed
        FROM welcomes w
        JOIN rooms r ON r.id = w.room_id
        WHERE w.id = ? AND w.recipient_user_id = ?
        "#,
    )
    .bind(welcome_id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let row = match row_opt {
        Some(r) => r,
        None => return Err(WelcomeError::NotFound),
    };
    if row.get::<i64, _>("consumed") != 0 {
        return Err(WelcomeError::AlreadyConsumed);
    }
    sqlx::query("UPDATE welcomes SET consumed = 1 WHERE id = ?")
        .bind(welcome_id)
        .execute(&mut *tx)
        .await?;
    let view = WelcomeView { consumed: true, ..view_from_row(&row) };
    tx.commit().await?;
    Ok(view)
}

pub async fn consume_bot_welcome(
    pool: &SqlitePool,
    bot_id: &str,
    welcome_id: &str,
) -> Result<WelcomeView, WelcomeError> {
    let mut tx = pool.begin().await?;
    let row_opt = sqlx::query(
        r#"
        SELECT w.id, w.room_id, w.recipient_user_id, w.recipient_bot_id,
               w.recipient_client_id, w.created_at, w.consumed
        FROM welcomes w
        JOIN rooms r ON r.id = w.room_id
        WHERE w.id = ? AND w.recipient_bot_id = ?
        "#,
    )
    .bind(welcome_id)
    .bind(bot_id)
    .fetch_optional(&mut *tx)
    .await?;
    let row = match row_opt {
        Some(r) => r,
        None => return Err(WelcomeError::NotFound),
    };
    if row.get::<i64, _>("consumed") != 0 {
        return Err(WelcomeError::AlreadyConsumed);
    }
    let room_id: String = row.get("room_id");
    sqlx::query("UPDATE welcomes SET consumed = 1 WHERE id = ?")
        .bind(welcome_id)
        .execute(&mut *tx)
        .await?;
    crate::bot::mls::mark_joined_in_tx(&mut tx, &room_id, bot_id)
        .await
        .map_err(WelcomeError::Database)?;
    let view = WelcomeView { consumed: true, ..view_from_row(&row) };
    tx.commit().await?;
    Ok(view)
}

pub async fn get_welcome_data(
    pool: &SqlitePool,
    user_id: &str,
    welcome_id: &str,
) -> Result<(WelcomeView, Vec<u8>), WelcomeError> {
    let row_opt = sqlx::query(
        r#"
        SELECT w.id, w.room_id, w.recipient_user_id, w.recipient_bot_id,
               w.recipient_client_id, w.created_at, w.consumed, w.welcome_data
        FROM welcomes w
        JOIN rooms r ON r.id = w.room_id
        WHERE w.id = ? AND w.recipient_user_id = ?
        "#,
    )
    .bind(welcome_id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    let row = match row_opt {
        Some(r) => r,
        None => return Err(WelcomeError::NotFound),
    };
    Ok((view_from_row(&row), row.get("welcome_data")))
}

pub async fn get_bot_welcome_data(
    pool: &SqlitePool,
    bot_id: &str,
    welcome_id: &str,
) -> Result<(WelcomeView, Vec<u8>), WelcomeError> {
    let row_opt = sqlx::query(
        r#"
        SELECT w.id, w.room_id, w.recipient_user_id, w.recipient_bot_id,
               w.recipient_client_id, w.created_at, w.consumed, w.welcome_data
        FROM welcomes w
        JOIN rooms r ON r.id = w.room_id
        WHERE w.id = ? AND w.recipient_bot_id = ?
        "#,
    )
    .bind(welcome_id)
    .bind(bot_id)
    .fetch_optional(pool)
    .await?;
    let row = match row_opt {
        Some(r) => r,
        None => return Err(WelcomeError::NotFound),
    };
    Ok((view_from_row(&row), row.get("welcome_data")))
}
