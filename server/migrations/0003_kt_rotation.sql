-- Identity rotation (docs/identity-rotation.md): each rotation appends a leaf
-- chained to the user's previous one, with an auditable reason.
ALTER TABLE key_transparency_log ADD COLUMN reason TEXT;
ALTER TABLE key_transparency_log ADD COLUMN previous_leaf_index INTEGER;
