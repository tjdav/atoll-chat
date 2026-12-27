-- Local room join boundary and encrypted-message retry state.
ALTER TABLE rooms ADD COLUMN joined_at INTEGER;
UPDATE rooms SET joined_at = created_at WHERE joined_at IS NULL;
ALTER TABLE messages ADD COLUMN decrypt_state TEXT;
