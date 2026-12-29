-- Call notification preview keys, iOS PushKit tokens, and scoped decline tokens.
ALTER TABLE push_subscriptions ADD COLUMN call_preview_key TEXT;
ALTER TABLE push_subscriptions ADD COLUMN voip_token TEXT;

CREATE TABLE IF NOT EXISTS call_action_tokens (
    token_hash      TEXT PRIMARY KEY,
    call_id         TEXT NOT NULL,
    room_id         TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    subscription_id TEXT NOT NULL,
    expires_at      DATETIME NOT NULL,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_call_action_tokens_call ON call_action_tokens(call_id);
