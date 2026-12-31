-- Account-level notification preview override. NULL preserves legacy
-- per-subscription flags until the user next changes the setting.
ALTER TABLE users ADD COLUMN notification_previews_enabled INTEGER;
