-- Durable runtime failure/dead-letter records and consecutive-failure health
-- for auto-suspend policy (bot-spec-v1 §7.3).

CREATE TABLE IF NOT EXISTS bot_runtime_health (
    bot_id               TEXT PRIMARY KEY REFERENCES bot_identities(id) ON DELETE CASCADE,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_failure_at      DATETIME,
    last_success_at      DATETIME,
    updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bot_failures (
    id              TEXT PRIMARY KEY,
    bot_id          TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    event_id        TEXT NOT NULL,
    event_seq       INTEGER,
    status          TEXT NOT NULL DEFAULT 'retrying'
        CHECK(status IN ('retrying','dead_letter','resolved')),
    attempts        INTEGER NOT NULL DEFAULT 1,
    error_code      TEXT,
    error_message   TEXT,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    dead_lettered_at DATETIME,
    resolved_at     DATETIME,
    UNIQUE(bot_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_bot_failures_bot_created ON bot_failures(bot_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_failures_status ON bot_failures(status, created_at);
