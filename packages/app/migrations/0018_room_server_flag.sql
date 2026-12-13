-- Marks rooms that were created on (or cached from) the server. `listRooms`
-- uses it to detect rooms the account is no longer a member of: the server's
-- room list is authoritative, while locally created rooms use `room-*` ids and
-- must never be reconciled away (V2-47b).
ALTER TABLE rooms ADD COLUMN server_room INTEGER NOT NULL DEFAULT 0;
