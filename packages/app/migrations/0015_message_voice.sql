-- Voice-message metadata cached from the MLS plaintext envelope (V2-119).
ALTER TABLE messages ADD COLUMN voice TEXT;
