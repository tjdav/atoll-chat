use super::{CleanupContext, CleanupError, CleanupJob, CleanupReport};
use async_trait::async_trait;

pub struct BotMaintenanceJob;

#[async_trait]
impl CleanupJob for BotMaintenanceJob {
    fn name(&self) -> &'static str {
        "bot_maintenance"
    }

    async fn run(&self, ctx: &CleanupContext<'_>) -> Result<CleanupReport, CleanupError> {
        let mut deleted = 0u64;
        let mut notes = Vec::new();
        if ctx.config.bot.mls_content_enabled {
            match crate::bot::mls::reconcile_all(ctx.pool).await {
                Ok(count) => notes.push(format!("mls_reconciled={count}")),
                Err(err) => notes.push(format!("mls_reconcile_error={err:?}")),
            }
        }
        let retention_days = if ctx.config.bot.event_log_retention_days == 0 {
            30
        } else {
            ctx.config.bot.event_log_retention_days
        };
        let cutoff = format!("-{} days", retention_days);

        let statements: Vec<(&str, String)> = vec![
            (
                "expired_state",
                "DELETE FROM bot_state WHERE expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP".to_string(),
            ),
            (
                "expired_surface_snapshots",
                "DELETE FROM bot_surface_snapshots WHERE expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP".to_string(),
            ),
            (
                "expired_surfaces",
                "DELETE FROM bot_surfaces WHERE expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP".to_string(),
            ),
            (
                "expired_commands",
                "DELETE FROM bot_commands WHERE expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP AND state IN ('queued','delivered','acked','expired','cancelled')".to_string(),
            ),
            (
                "expired_user_messages",
                "DELETE FROM bot_user_messages WHERE expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP".to_string(),
            ),
            (
                "expired_drafts",
                "DELETE FROM bot_drafts WHERE expires_at IS NOT NULL AND expires_at <= CURRENT_TIMESTAMP".to_string(),
            ),
            (
                "old_events",
                "DELETE FROM bot_events WHERE created_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_timers",
                "DELETE FROM bot_timers WHERE status IN ('fired','cancelled','expired') AND created_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_queue_entries",
                "DELETE FROM bot_operator_queue WHERE status IN ('answered','expired','cancelled') AND created_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_webhook_replays",
                "DELETE FROM bot_webhook_replays WHERE received_at < datetime('now', '-2 days')".to_string(),
            ),
            (
                "old_sync_events",
                "DELETE FROM bot_sync_events WHERE created_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_ledger_entries",
                "DELETE FROM bot_ledger_entries WHERE created_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_webhook_events",
                "DELETE FROM bot_webhook_events WHERE received_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_resolved_acks",
                "DELETE FROM bot_pending_acks WHERE status IN ('acked','timeout','cancelled') AND created_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_audit_records",
                "DELETE FROM bot_audit_records WHERE created_at < datetime('now', ?)".to_string(),
            ),
            (
                "old_failures",
                "DELETE FROM bot_failures WHERE created_at < datetime('now', ?)".to_string(),
            ),
        ];
        for (name, sql) in statements {
            let res = if sql.contains('?') {
                sqlx::query(&sql).bind(&cutoff).execute(ctx.pool).await?
            } else {
                sqlx::query(&sql).execute(ctx.pool).await?
            };
            deleted += res.rows_affected();
            notes.push(format!("{name}={}", res.rows_affected()));
        }
        Ok(CleanupReport {
            rows_deleted: deleted,
            notes: vec![format!(
                "bot maintenance retention={} days ({})",
                retention_days,
                notes.join(", ")
            )],
        })
    }
}
