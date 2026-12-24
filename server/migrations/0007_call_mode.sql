-- Persist the call mode with call history so video calls do not reload as voice.
ALTER TABLE call_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'voice';
