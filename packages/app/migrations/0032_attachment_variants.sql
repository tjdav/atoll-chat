-- Adaptive video renditions stored on the local attachment row.
ALTER TABLE attachments ADD COLUMN variants TEXT;
ALTER TABLE attachments ADD COLUMN video_preset TEXT;
