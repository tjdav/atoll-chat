-- Local per-extension key/value storage (ctx.storage in the extension SDK).
-- This is device-local and never synced to the server, unlike user_preferences.
CREATE TABLE IF NOT EXISTS ext_storage (
  extension_id TEXT NOT NULL,
  key          TEXT NOT NULL,
  value        BLOB NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (extension_id, key)
);

CREATE INDEX IF NOT EXISTS idx_ext_storage_extension ON ext_storage(extension_id);
