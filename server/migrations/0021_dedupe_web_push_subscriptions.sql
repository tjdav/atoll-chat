-- A browser push endpoint should have at most one active row per user.
-- Keep the newest row that has a preview key (then the newest overall) and
-- soft-revoke stale duplicates created by older registrations.
WITH ranked AS (
    SELECT
        id,
        ROW_NUMBER() OVER (
            PARTITION BY user_id, endpoint
            ORDER BY
                CASE
                    WHEN notification_preview_key IS NOT NULL
                         AND notification_preview_key != '' THEN 0
                    ELSE 1
                END,
                created_at DESC,
                id DESC
        ) AS duplicate_rank
    FROM push_subscriptions
    WHERE revoked_at IS NULL
      AND platform IN ('web', 'desktop')
      AND endpoint IS NOT NULL
      AND endpoint != ''
)
UPDATE push_subscriptions
SET revoked_at = CURRENT_TIMESTAMP
WHERE id IN (
    SELECT id FROM ranked WHERE duplicate_rank > 1
);
