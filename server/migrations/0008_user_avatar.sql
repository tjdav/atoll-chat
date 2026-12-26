-- Explicit user avatar attachment reference (Server Spec §7.1, §8.2.7).
ALTER TABLE users ADD COLUMN avatar_file_id TEXT;
