-- Remove legacy placeholder MLS identity fields; bot MLS identity is owned by CoreCrypto.
-- Also clear legacy unconsumed MLS triggers; desired membership is rebuilt from active grants.

CREATE TABLE bot_key_bundles_new (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_identities(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    bot_identity_pubkey TEXT NOT NULL,
    bot_command_pubkey TEXT NOT NULL,
    kt_leaf_index INTEGER,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    rotated_at DATETIME,
    UNIQUE(bot_id, version)
);

INSERT INTO bot_key_bundles_new (
    id, bot_id, version, bot_identity_pubkey, bot_command_pubkey,
    kt_leaf_index, active, created_at, rotated_at
)
SELECT
    id, bot_id, version, bot_identity_pubkey, bot_command_pubkey,
    kt_leaf_index, active, created_at, rotated_at
FROM bot_key_bundles;

DROP TABLE bot_key_bundles;
ALTER TABLE bot_key_bundles_new RENAME TO bot_key_bundles;
CREATE INDEX idx_bot_key_bundles_active ON bot_key_bundles(bot_id, active);

DELETE FROM bot_mls_triggers;
