-- Bot-authored message metadata cached on the local message row.
ALTER TABLE messages ADD COLUMN bot_key_leaf_index INTEGER;
ALTER TABLE messages ADD COLUMN bot_signature TEXT;
ALTER TABLE messages ADD COLUMN bot_signature_valid INTEGER;
