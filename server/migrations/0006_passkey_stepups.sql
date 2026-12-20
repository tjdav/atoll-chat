-- Step-up passkey verification: a fresh WebAuthn assertion for a session
-- unlocks the sensitive account actions (password change, account deletion,
-- recovery-code regeneration) while the session itself stays valid.
CREATE TABLE IF NOT EXISTS passkey_stepups (
    session_id  TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    verified_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_passkey_stepups_user ON passkey_stepups(user_id);
