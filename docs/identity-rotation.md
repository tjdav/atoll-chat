# Identity Rotation and Password Change

Design for changing an account password safely. Status: **proposal** (not implemented).
Related: [release-playbook.md](release-playbook.md), client spec §3.3/§3.10, server spec §5.8.

## Context

- The identity key is derived from the OPAQUE export key:
  `identity_key = HKDF-Expand(export_key, "identity-ed25519-v1", 32)` (Ed25519 seed).
  A password change changes the export key, so it **necessarily** rotates the identity key.
- `users.identity_pubkey` is stored by the server. `POST /auth/login/finish` compares the
  client-provided public key with the stored one and rejects with
  `identity_key_mismatch` when they differ (it only fills an empty value).
- The Key Transparency log stores `identity_pubkey` per user leaf. The server currently
  exposes only read endpoints (`GET /kt/user/{id}`, `/kt/snapshot`, bot variants).
- MLS credentials are per device/client (`Credential.basic(suite, clientId)`), not per
  account identity, so a rotation does not re-issue MLS credentials.
- The client keeps `derived:identity_private_key` in secure storage; the spec says a
  password change clears stored keys and forces re-login.
- The current Settings → Change password modal rotates a key **locally** and never calls
  the server. It must be replaced by this flow.

## Goals

1. The user can change the password, and the next login uses it.
2. The identity key rotates, the server's `identity_pubkey` is updated, and the KT log
   gets a new leaf (auditable chain).
3. Other sessions are revoked; local derived keys are cleared.
4. Contacts can detect the identity change and apply `SAFETY_NUMBER_MODE`.
5. No partial state: a failure leaves the old password/identity working.

## Non-goals

- Device linking, MLS credential re-issue, or bot identities.
- Recovery-code regeneration (already implemented separately).

## API

Both endpoints require a bearer session. **The session must be fresh** (created within
5 minutes) - the client prompts for a re-login instead of sending the current password
through a second OPAQUE exchange. This protects against stolen long-lived sessions.

### `POST /api/v1/auth/password/change/start`

```json
{ "registration_request": "<base64url OPAQUE RegistrationRequest>" }
```

```json
{ "rotation_id": "rot_...", "registration_response": "<base64url OPAQUE RegistrationResponse>" }
```

- Runs `ServerRegistration::start` for the new password (same suite/setup as register).
- Stores `{ rotation_id, user_id, created_at }` in memory with a 5-minute TTL
  (one pending rotation per user; a new start replaces the old one).

### `POST /api/v1/auth/password/change/finish`

```json
{
  "rotation_id": "rot_...",
  "registration_upload": "<base64url OPAQUE RegistrationUpload>",
  "new_identity_pubkey": "<base64url 32-byte Ed25519 public key>",
  "old_signature": "<base64url Ed25519 signature>",
  "new_signature": "<base64url Ed25519 signature>"
}
```

`204 No Content` on success.

The signed payload is canonical:

```
atoll-identity-rotation-v1 || user_id || new_identity_pubkey || sha256(registration_upload) || rotation_id
```

- `old_signature` is verified against the stored `identity_pubkey` (proof the holder of
  the current identity consents).
- `new_signature` is verified against `new_identity_pubkey` (proof of possession of the
  new private key).
- Both must be valid; otherwise `400 invalid_rotation_signature`.

Server transaction:

1. Take and delete the pending rotation (`404 unknown_rotation_id` if missing/expired).
2. `ServerRegistration::finish(upload)` → new `opaque_registration` bytes.
3. `UPDATE users SET opaque_registration = ?, identity_pubkey = ? WHERE id = ?`.
4. Append a KT leaf for the user with the new identity key and a `rotation` reason,
   linking to the previous leaf hash.
5. Revoke every session for the user (`session.revoked` events).
6. Commit. Return 204.

Errors: `400 invalid_rotation_signature`, `400 invalid_registration_upload`,
`404 unknown_rotation_id`, `409 identity_already_rotated` (if the stored key no longer
matches the `old_signature` key), `429 rate_limited`.

## Client flow

1. Settings → Change password: validate new password + confirmation (existing rules).
2. `POST /auth/password/change/start` with `RegistrationRequest` for the new password.
3. Finish the OPAQUE registration client-side, derive the new identity keypair from the
   new export key, sign the canonical payload with both the old and new keys.
4. `POST /auth/password/change/finish`.
5. On 204: clear `derived:*` keys and the in-memory session, then redirect to `/`
   ("Password changed. Sign in again.").
6. On `401`/fresh-session failure: show "Sign in again to change your password."

The client never sends either password to the server - only OPAQUE messages.

## Key Transparency

- New server helper `append_identity_rotation(pool, user_id, new_identity_pubkey)` reuses
  the existing leaf append/hash chain, adding a `reason` column value `password-rotation`
  and the previous leaf hash.
- Contacts already fetch leaves with `GET /kt/user/{id}`; a changed `identity_pubkey`
  changes the safety number. `SAFETY_NUMBER_MODE` (`warn` / `enforce` / `off`) decides
  the UX; the `security` plugin's `identityChanged({ reason })` notification fires.
- Auditors can verify the chain: the new leaf references the old leaf hash.

## Safety numbers and notifications

- Safety numbers are derived from both parties' identity keys, so the rotation changes
  them automatically.
- On receiving a message signed by a peer whose KT identity changed, the thread shows the
  identity-change warning (existing `security.onIdentityChange` hook).

## Session and local state

- All sessions are revoked, including the initiating one (spec: password change forces
  re-login). The SQLite database stays (it is encrypted with the device key), but the
  derived keys are deleted, so the next login re-derives them.
- The pending rotation is memory-only and dies with the server process.

## Failure modes

| Failure | Result |
|---|---|
| Server crashes mid-transaction | Rolled back: old password and identity still work |
| Client loses the response after commit | Old password no longer works; new password does. Optional: `GET /auth/password/change/status` is unnecessary because re-login with the new password resolves it |
| Wrong current identity (another device rotated first) | `409 identity_already_rotated`; the client reloads and asks the user to sign in again |
| KT append fails | Entire transaction rolls back |
| Replay of a finish request | Pending rotation is consumed; `404 unknown_rotation_id` |

## Testing

**Server integration** (`server/tests/password_change.rs`):
- Happy path: start + finish with valid signatures → login with the new password succeeds,
  the old one fails, `identity_pubkey` is updated, a KT leaf was appended, all sessions
  revoked.
- Invalid old/new signature → 400, nothing changed.
- Unknown/expired rotation id → 404.
- Stale session (older than 5 minutes) → 401.
- Replay → 404.

**Client unit**:
- Canonical payload bytes and the dual-signature helper.
- Derived identity key changes with a new export key.

**E2E** (once the endpoints exist):
- Change the password in Settings, sign in with the new one, send a message, verify the
  safety number rotated.

## Rollout

1. Server: KT rotation helper + the two endpoints + tests.
2. Client: replace the local-only modal with the real flow; clear keys on success.
3. Remove the local key-rotation code and its misleading success message.
4. Document in the release playbook that a password change revokes sessions.

## Rejected alternatives

- **Keep the identity key on password change.** Impossible as specified: the key is
  derived from the OPAQUE export key (spec §3.3). Pinning a separate random identity key
  would be a larger model change and would break multi-device determinism.
- **Update `opaque_registration` without rotating `identity_pubkey`.** Login would then
  fail with `identity_key_mismatch` and safety numbers would silently desync.
- **Require the current password in the same request.** It needs a second full OPAQUE
  login exchange; a fresh session achieves the same assurance with less protocol surface.
