-- Exact-client MLS repair marker for self-repair requests, plus a one-time
-- cleanup of orphan Welcomes and stale pending adds left by aborted adds.
ALTER TABLE pending_mls_adds ADD COLUMN repair INTEGER NOT NULL DEFAULT 0;

DELETE FROM welcomes WHERE consumed = 0;

DELETE FROM pending_mls_adds
WHERE consumed_at IS NULL
  AND queued_at < datetime('now', '-1 day');
