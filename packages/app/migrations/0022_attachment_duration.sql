-- Video duration cached from the MLS attachment manifest for media-grid badges.
ALTER TABLE attachments ADD COLUMN duration_seconds REAL;
