-- Generalize encrypted notification previews from calls to all native notifications.
ALTER TABLE push_subscriptions RENAME COLUMN call_preview_key TO notification_preview_key;
ALTER TABLE push_subscriptions ADD COLUMN notification_previews_enabled INTEGER NOT NULL DEFAULT 1;
