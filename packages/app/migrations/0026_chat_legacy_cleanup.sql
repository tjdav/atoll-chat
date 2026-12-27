-- Normalize legacy chat rows: fallback placeholder text becomes a clean
-- pending row with no wire, and all non-protocol chat rows use the canonical
-- application content type.
UPDATE messages
SET plaintext = NULL,
    ciphertext = X'',
    content_type = 'application',
    decrypt_state = 'pending'
WHERE deleted_at IS NULL
  AND content_type = 'text'
  AND plaintext IN (
    'Unable to decrypt',
    'Déchiffrement impossible',
    '[Unable to decrypt]',
    'chat.unableToDecrypt'
  );

UPDATE messages
SET content_type = 'application'
WHERE content_type = 'text';

UPDATE messages
SET decrypt_state = NULL
WHERE deleted_at IS NOT NULL
   OR content_type IN ('room-key', 'commit', 'proposal', 'welcome');
