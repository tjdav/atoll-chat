-- Container/codec metadata for adaptive video attachments.
ALTER TABLE attachments ADD COLUMN video_codec TEXT;
ALTER TABLE attachments ADD COLUMN audio_codec TEXT;
