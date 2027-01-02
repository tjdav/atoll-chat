use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::Serialize;
use sqlx::{Row, SqlitePool};
use std::collections::HashMap;
use utoipa::ToSchema;

#[derive(Debug, Clone, Serialize)]
pub struct KeyPackageSummary {
    pub id: String,
    pub client_id: String,
    pub cipher_suite: i64,
    pub is_last_resort: bool,
    pub consumed: bool,
    pub consumed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct UploadedKeyPackage {
    pub client_id: String,
    pub cipher_suite: i64,
    pub key_package_data: Vec<u8>,
    pub is_last_resort: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClaimedKeyPackage {
    pub id: String,
    pub user_id: Option<String>,
    pub bot_id: Option<String>,
    pub client_id: String,
    pub cipher_suite: i64,
    pub key_package_data: Vec<u8>,
    pub is_last_resort: bool,
}

#[derive(Debug, Clone, Serialize, Default, ToSchema)]
pub struct UnconsumedCount {
    pub total: u32,
    pub by_client: HashMap<String, u32>,
}

#[derive(Debug, thiserror::Error)]
pub enum KeyPackageError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("quota exceeded for client {client_id}: {current} existing + {new} new exceeds limit of {limit}")]
    QuotaExceeded {
        client_id: String,
        current: u32,
        new: u32,
        limit: i64,
    },
    #[error("no unconsumed key packages available")]
    NoPackagesAvailable,
    #[error("target user not found")]
    UserNotFound,
    #[error("target bot not found")]
    BotNotFound,
}

fn generate_key_package_id() -> String {
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

enum KpOwner<'a> {
    User(&'a str),
    Bot(&'a str),
}

impl KpOwner<'_> {
    fn exists_query(&self) -> (&'static str, &str) {
        match self {
            KpOwner::User(uid) => (
                "SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL",
                uid,
            ),
            KpOwner::Bot(bid) => (
                "SELECT 1 FROM bot_identities b JOIN bot_capsules c ON c.id = b.capsule_id WHERE b.id = ? AND b.status != 'deleted' AND c.status != 'deleted'",
                bid,
            ),
        }
    }
}

async fn upload_for_owner(
    pool: &SqlitePool,
    owner: KpOwner<'_>,
    packages: Vec<UploadedKeyPackage>,
    per_device_limit: i64,
) -> Result<Vec<KeyPackageSummary>, KeyPackageError> {
    let mut conn = pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;

    let result = async {
        let (exists_sql, owner_id) = owner.exists_query();
        let owner_exists: Option<(i32,)> = sqlx::query_as(exists_sql)
            .bind(owner_id)
            .fetch_optional(&mut *conn)
            .await?;
        if owner_exists.is_none() {
            return Err(match owner {
                KpOwner::User(_) => KeyPackageError::UserNotFound,
                KpOwner::Bot(_) => KeyPackageError::BotNotFound,
            });
        }

        if packages.is_empty() {
            return Ok(Vec::new());
        }

        let mut new_counts: HashMap<String, u32> = HashMap::new();
        for pkg in &packages {
            *new_counts.entry(pkg.client_id.clone()).or_insert(0) += 1;
        }

        for (client_id, new_cnt) in &new_counts {
            let existing: (i64,) = match owner {
                KpOwner::User(_) => sqlx::query_as(
                    "SELECT COUNT(*) FROM key_packages WHERE user_id = ? AND client_id = ? AND consumed = 0",
                )
                .bind(owner_id)
                .bind(client_id)
                .fetch_one(&mut *conn)
                .await?,
                KpOwner::Bot(_) => sqlx::query_as(
                    "SELECT COUNT(*) FROM key_packages WHERE bot_id = ? AND client_id = ? AND consumed = 0",
                )
                .bind(owner_id)
                .bind(client_id)
                .fetch_one(&mut *conn)
                .await?,
            };
            let current = existing.0 as u32;
            if (current + new_cnt) as i64 > per_device_limit {
                return Err(KeyPackageError::QuotaExceeded {
                    client_id: client_id.clone(),
                    current,
                    new: *new_cnt,
                    limit: per_device_limit,
                });
            }
        }

        let now = Utc::now();
        let mut summaries = Vec::with_capacity(packages.len());
        for pkg in packages {
            let id = generate_key_package_id();
            match owner {
                KpOwner::User(user_id) => {
                    sqlx::query(
                        r#"
                        INSERT INTO key_packages (
                            id, user_id, client_id, cipher_suite, key_package,
                            is_last_resort, consumed, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                        "#,
                    )
                    .bind(&id)
                    .bind(user_id)
                    .bind(&pkg.client_id)
                    .bind(pkg.cipher_suite)
                    .bind(&pkg.key_package_data)
                    .bind(if pkg.is_last_resort { 1 } else { 0 })
                    .bind(now)
                    .execute(&mut *conn)
                    .await?;
                }
                KpOwner::Bot(bot_id) => {
                    sqlx::query(
                        r#"
                        INSERT INTO key_packages (
                            id, bot_id, client_id, cipher_suite, key_package,
                            is_last_resort, consumed, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                        "#,
                    )
                    .bind(&id)
                    .bind(bot_id)
                    .bind(&pkg.client_id)
                    .bind(pkg.cipher_suite)
                    .bind(&pkg.key_package_data)
                    .bind(if pkg.is_last_resort { 1 } else { 0 })
                    .bind(now)
                    .execute(&mut *conn)
                    .await?;
                }
            }
            summaries.push(KeyPackageSummary {
                id,
                client_id: pkg.client_id,
                cipher_suite: pkg.cipher_suite,
                is_last_resort: pkg.is_last_resort,
                consumed: false,
                consumed_at: None,
                created_at: now,
            });
        }
        Ok(summaries)
    }
    .await;

    match result {
        Ok(summaries) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            Ok(summaries)
        }
        Err(err) => {
            sqlx::query("ROLLBACK").execute(&mut *conn).await.ok();
            Err(err)
        }
    }
}

pub async fn upload_key_packages(
    pool: &SqlitePool,
    user_id: &str,
    packages: Vec<UploadedKeyPackage>,
    per_device_limit: i64,
) -> Result<Vec<KeyPackageSummary>, KeyPackageError> {
    upload_for_owner(pool, KpOwner::User(user_id), packages, per_device_limit).await
}

pub async fn upload_bot_key_packages(
    pool: &SqlitePool,
    bot_id: &str,
    packages: Vec<UploadedKeyPackage>,
    per_device_limit: i64,
) -> Result<Vec<KeyPackageSummary>, KeyPackageError> {
    upload_for_owner(pool, KpOwner::Bot(bot_id), packages, per_device_limit).await
}

async fn count_for_owner(
    pool: &SqlitePool,
    owner: KpOwner<'_>,
) -> Result<UnconsumedCount, KeyPackageError> {
    let (sql, owner_id) = match owner {
        KpOwner::User(uid) => (
            r#"SELECT client_id, COUNT(*) as cnt FROM key_packages WHERE user_id = ? AND consumed = 0 GROUP BY client_id"#,
            uid,
        ),
        KpOwner::Bot(bid) => (
            r#"SELECT client_id, COUNT(*) as cnt FROM key_packages WHERE bot_id = ? AND consumed = 0 GROUP BY client_id"#,
            bid,
        ),
    };
    let rows = sqlx::query(sql).bind(owner_id).fetch_all(pool).await?;
    let mut by_client = HashMap::new();
    let mut total = 0u32;
    for row in rows {
        let client_id: String = row.get("client_id");
        let cnt: i64 = row.get("cnt");
        let count_u32 = cnt as u32;
        total += count_u32;
        by_client.insert(client_id, count_u32);
    }
    Ok(UnconsumedCount { total, by_client })
}

pub async fn count_unconsumed(
    pool: &SqlitePool,
    user_id: &str,
) -> Result<UnconsumedCount, KeyPackageError> {
    count_for_owner(pool, KpOwner::User(user_id)).await
}

pub async fn count_unconsumed_bot(
    pool: &SqlitePool,
    bot_id: &str,
) -> Result<UnconsumedCount, KeyPackageError> {
    count_for_owner(pool, KpOwner::Bot(bot_id)).await
}

async fn delete_for_owner(
    pool: &SqlitePool,
    owner: KpOwner<'_>,
    client_id: &str,
    before: Option<DateTime<Utc>>,
) -> Result<u64, KeyPackageError> {
    let (column, owner_id) = match owner {
        KpOwner::User(uid) => ("user_id", uid),
        KpOwner::Bot(bid) => ("bot_id", bid),
    };
    let result = match before {
        Some(cutoff) => {
            let sql = format!(
                "DELETE FROM key_packages WHERE {column} = ? AND client_id = ? AND consumed = 0 AND created_at < ?"
            );
            sqlx::query(&sql)
                .bind(owner_id)
                .bind(client_id)
                .bind(cutoff)
                .execute(pool)
                .await?
        }
        None => {
            let sql = format!(
                "DELETE FROM key_packages WHERE {column} = ? AND client_id = ? AND consumed = 0"
            );
            sqlx::query(&sql)
                .bind(owner_id)
                .bind(client_id)
                .execute(pool)
                .await?
        }
    };
    Ok(result.rows_affected())
}

/// Deletes this device's unconsumed KeyPackages, optionally only those created
/// before `before`. Used by the client's 30-day rotation: it uploads the
/// replacements first and then drops the old ones.
pub async fn delete_unconsumed(
    pool: &SqlitePool,
    user_id: &str,
    client_id: &str,
    before: Option<DateTime<Utc>>,
) -> Result<u64, KeyPackageError> {
    delete_for_owner(pool, KpOwner::User(user_id), client_id, before).await
}

pub async fn delete_unconsumed_bot(
    pool: &SqlitePool,
    bot_id: &str,
    client_id: &str,
    before: Option<DateTime<Utc>>,
) -> Result<u64, KeyPackageError> {
    delete_for_owner(pool, KpOwner::Bot(bot_id), client_id, before).await
}

async fn claim_for_owner(
    pool: &SqlitePool,
    owner: KpOwner<'_>,
) -> Result<ClaimedKeyPackage, KeyPackageError> {
    let mut conn = pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE").execute(&mut *conn).await?;

    let result = async {
        let (exists_sql, owner_id) = owner.exists_query();
        let owner_exists: Option<(i32,)> = sqlx::query_as(exists_sql)
            .bind(owner_id)
            .fetch_optional(&mut *conn)
            .await?;
        if owner_exists.is_none() {
            return Err(match owner {
                KpOwner::User(_) => KeyPackageError::UserNotFound,
                KpOwner::Bot(_) => KeyPackageError::BotNotFound,
            });
        }

        let select_normal = match owner {
            KpOwner::User(_) => {
                "SELECT id, user_id, client_id, cipher_suite, key_package AS key_package_data, is_last_resort FROM key_packages WHERE user_id = ? AND consumed = 0 AND is_last_resort = 0 ORDER BY created_at ASC, id ASC LIMIT 1"
            }
            KpOwner::Bot(_) => {
                "SELECT id, bot_id, client_id, cipher_suite, key_package AS key_package_data, is_last_resort FROM key_packages WHERE bot_id = ? AND consumed = 0 AND is_last_resort = 0 ORDER BY created_at ASC, id ASC LIMIT 1"
            }
        };
        let select_last = match owner {
            KpOwner::User(_) => {
                "SELECT id, user_id, client_id, cipher_suite, key_package AS key_package_data, is_last_resort FROM key_packages WHERE user_id = ? AND consumed = 0 AND is_last_resort = 1 ORDER BY created_at ASC, id ASC LIMIT 1"
            }
            KpOwner::Bot(_) => {
                "SELECT id, bot_id, client_id, cipher_suite, key_package AS key_package_data, is_last_resort FROM key_packages WHERE bot_id = ? AND consumed = 0 AND is_last_resort = 1 ORDER BY created_at ASC, id ASC LIMIT 1"
            }
        };
        let row = match sqlx::query(select_normal)
            .bind(owner_id)
            .fetch_optional(&mut *conn)
            .await?
        {
            Some(r) => r,
            None => sqlx::query(select_last)
                .bind(owner_id)
                .fetch_optional(&mut *conn)
                .await?
                .ok_or(KeyPackageError::NoPackagesAvailable)?,
        };

        let id: String = row.get("id");
        let client_id: String = row.get("client_id");
        let cipher_suite: i64 = row.get("cipher_suite");
        let key_package_data: Vec<u8> = row.get("key_package_data");
        let is_last_resort = row.get::<i64, _>("is_last_resort") != 0;
        let claimed_user_id: Option<String> = match owner {
            KpOwner::User(_) => Some(row.get("user_id")),
            KpOwner::Bot(_) => None,
        };
        let claimed_bot_id: Option<String> = match owner {
            KpOwner::Bot(_) => Some(row.get("bot_id")),
            KpOwner::User(_) => None,
        };

        if !is_last_resort {
            sqlx::query(
                "UPDATE key_packages SET consumed = 1, consumed_at = CURRENT_TIMESTAMP WHERE id = ?",
            )
            .bind(&id)
            .execute(&mut *conn)
            .await?;
        }

        Ok(ClaimedKeyPackage {
            id,
            user_id: claimed_user_id,
            bot_id: claimed_bot_id,
            client_id,
            cipher_suite,
            key_package_data,
            is_last_resort,
        })
    }
    .await;

    match result {
        Ok(pkg) => {
            sqlx::query("COMMIT").execute(&mut *conn).await?;
            Ok(pkg)
        }
        Err(err) => {
            sqlx::query("ROLLBACK").execute(&mut *conn).await.ok();
            Err(err)
        }
    }
}

pub async fn claim_key_package(
    pool: &SqlitePool,
    target_user_id: &str,
) -> Result<ClaimedKeyPackage, KeyPackageError> {
    claim_for_owner(pool, KpOwner::User(target_user_id)).await
}

pub async fn claim_key_package_for_bot(
    pool: &SqlitePool,
    target_bot_id: &str,
) -> Result<ClaimedKeyPackage, KeyPackageError> {
    claim_for_owner(pool, KpOwner::Bot(target_bot_id)).await
}
