use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use webauthn_rs::prelude::{PasskeyAuthentication, PasskeyRegistration};

pub const PASSKEY_TTL: Duration = Duration::from_secs(300);

pub struct PendingPasskeyRegistration {
    pub user_id: String,
    pub name: String,
    pub state: PasskeyRegistration,
    pub created_at: Instant,
}

pub struct PendingPasskeyAuthentication {
    pub user_id: String,
    pub session_id: String,
    pub state: PasskeyAuthentication,
    pub created_at: Instant,
}

/// In-memory ceremony store, like the OPAQUE login/registration stores: the
/// WebAuthn state must never round-trip through the client.
#[derive(Clone)]
pub struct PasskeyStore {
    registrations: Arc<Mutex<HashMap<String, PendingPasskeyRegistration>>>,
    authentications: Arc<Mutex<HashMap<String, PendingPasskeyAuthentication>>>,
}

impl PasskeyStore {
    pub fn new() -> Self {
        Self {
            registrations: Arc::new(Mutex::new(HashMap::new())),
            authentications: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn insert_registration(&self, id: String, pending: PendingPasskeyRegistration) {
        let mut store = self.registrations.lock().expect("lock poisoned");
        store.retain(|_, p| p.created_at.elapsed() < PASSKEY_TTL);
        store.insert(id, pending);
    }

    pub fn take_registration(&self, id: &str) -> Option<PendingPasskeyRegistration> {
        let mut store = self.registrations.lock().expect("lock poisoned");
        store
            .remove(id)
            .filter(|pending| pending.created_at.elapsed() < PASSKEY_TTL)
    }

    pub fn insert_authentication(&self, id: String, pending: PendingPasskeyAuthentication) {
        let mut store = self.authentications.lock().expect("lock poisoned");
        store.retain(|_, p| p.created_at.elapsed() < PASSKEY_TTL);
        store.insert(id, pending);
    }

    pub fn take_authentication(&self, id: &str) -> Option<PendingPasskeyAuthentication> {
        let mut store = self.authentications.lock().expect("lock poisoned");
        store
            .remove(id)
            .filter(|pending| pending.created_at.elapsed() < PASSKEY_TTL)
    }
}

impl Default for PasskeyStore {
    fn default() -> Self {
        Self::new()
    }
}

/// How long a passkey assertion unlocks the sensitive account actions.
pub const STEPUP_TTL_SECONDS: i64 = 300;

pub async fn count_passkeys(pool: &sqlx::SqlitePool, user_id: &str) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM passkey_credentials WHERE user_id = ?")
        .bind(user_id)
        .fetch_one(pool)
        .await
}

pub async fn stepup_is_fresh(
    pool: &sqlx::SqlitePool,
    session_id: &str,
) -> Result<bool, sqlx::Error> {
    let fresh: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM passkey_stepups WHERE session_id = ? AND verified_at > datetime('now', ?)",
    )
    .bind(session_id)
    .bind(format!("-{STEPUP_TTL_SECONDS} seconds"))
    .fetch_optional(pool)
    .await?;
    Ok(fresh.is_some())
}

/// Gates a sensitive action: accounts without passkeys are unaffected, and an
/// account with passkeys needs a recent assertion on this session.
pub async fn require_stepup(
    pool: &sqlx::SqlitePool,
    auth: &crate::auth::AuthUser,
) -> Result<(), crate::error::ApiError> {
    if count_passkeys(pool, &auth.user_id).await? == 0 {
        return Ok(());
    }
    if stepup_is_fresh(pool, &auth.session_id).await? {
        return Ok(());
    }
    Err(crate::error::ApiError::CustomShape(
        axum::http::StatusCode::FORBIDDEN,
        serde_json::json!({
            "error": "passkey_required",
            "message": "Verify with a passkey to continue.",
            "details": { "verify_at": "/api/v1/users/me/passkeys/assert/start" }
        }),
    ))
}

pub async fn record_stepup(
    pool: &sqlx::SqlitePool,
    user_id: &str,
    session_id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO passkey_stepups (session_id, user_id, verified_at) VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(session_id) DO UPDATE SET user_id = excluded.user_id, verified_at = CURRENT_TIMESTAMP",
    )
    .bind(session_id)
    .bind(user_id)
    .execute(pool)
    .await?;
    Ok(())
}
