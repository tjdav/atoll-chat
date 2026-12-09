-- Thumbnail metadata for attachment previews (V2-83): the thumbnail is
-- uploaded as its own encrypted blob, keyed independently from the file.
ALTER TABLE attachments ADD COLUMN thumbnail_size INTEGER;
ALTER TABLE attachments ADD COLUMN thumbnail_padded_size INTEGER;
ALTER TABLE attachments ADD COLUMN thumbnail_key BLOB;
