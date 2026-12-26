-- Original upload timestamp cached from the attachment manifest so media grids
-- can sort newest-first instead of falling back to the DB insertion order.
ALTER TABLE attachments ADD COLUMN created_at INTEGER;

UPDATE attachments
SET created_at = (
  SELECT created_at FROM messages WHERE messages.message_id = attachments.message_id
)
WHERE created_at IS NULL AND message_id IS NOT NULL;
