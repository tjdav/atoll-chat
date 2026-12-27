-- Device revocations can target a single MLS client; NULL keeps the legacy
-- user/bot-wide removal behavior.
ALTER TABLE pending_mls_removes ADD COLUMN target_client_id TEXT;
