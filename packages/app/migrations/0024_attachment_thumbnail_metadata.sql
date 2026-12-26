-- Thumbnail metadata for all attachments: MIME type for remote thumbnails and
-- a durable inline data URL for locally-added media thumbnails.
ALTER TABLE attachments ADD COLUMN thumbnail_mime_type TEXT;
ALTER TABLE attachments ADD COLUMN thumbnail_data TEXT;
