-- Remove duplicate pending MLS adds left by older direct-add flows that
-- already delivered a welcome for the target user in the same room.
DELETE FROM pending_mls_adds
WHERE consumed_at IS NULL
  AND target_user_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM welcomes w
    WHERE w.room_id = pending_mls_adds.room_id
      AND w.recipient_user_id = pending_mls_adds.target_user_id
  );
