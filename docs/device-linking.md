# Device Linking

Design for signing a new device into an existing account without typing the password.
Status: **implemented for the web client** (manual link entry); QR scanning and native shells are follow-ups. Related: [identity-rotation.md](identity-rotation.md), client spec §3.10, §19.

## Context

- `devices` rows are `(id, user_id, client_id UNIQUE, platform, last_seen, created_at)`; `sessions` are issued per login and can be revoked; `device_names` holds each device's encrypted name.
- The account's secrets live only on the client: `derived:identity_private_key` (the OPAQUE export key), `derived:preferences_key`, `derived:display_name_key`, `derived:device_name_key` and `session_token` in secure storage.
- MLS state is **per device/client** (`Credential.basic(suite, clientId)`): a linked device gets its own client id and its own key packages, so no MLS state needs to move.
- The raw OPRF `token`/`lookup_token` and the OPAQUE export key are never persisted in plaintext elsewhere; secure storage is device-bound.
- `GET/PATCH/DELETE /users/me/devices` already list, rename and revoke devices.

## Goals

1. A new device joins an existing account by approval from an already signed-in device (QR/code), no password.
2. The server relays only ciphertext; it can never read the transferred keys or mint them.
3. The approving user can verify they are approving *that* new device, not an attacker's.
4. The link is single-use, short-lived and rate limited.
5. The new device ends up with the four secure-storage keys and its own session.

## Non-goals

- Transferring message history (it syncs from the server after login).
- Transferring MLS/CoreCrypto state (per-device).
- Bot accounts.

## Threat model

| Attacker | Mitigation |
|---|---|
| Compromised server | Bundle is sealed to the new device's ephemeral key; the server stores only the link-secret hash and can neither decrypt nor forge the keys |
| Phishing (approving an attacker's link) | The approving device shows a short code derived from the new device's ephemeral public key; the user must confirm it matches the code on the new device |
| Stolen link id | 128-bit link secret (never stored server-side in clear), 5-minute TTL, single use |
| Replay | Link is consumed on approval; the bundle is fetched once |
| Malicious new device | It can only receive what the approver seals; the approver sees platform + code before approving |

## Crypto

New device generates an ephemeral X25519 keypair `(n_priv, n_pub)` and a 128-bit link secret `L`.

```text
code   = base32(sha256(n_pub)[0..5])            # shown on both devices
shared = X25519(n_priv, approver_pub)           # approver computes X25519(a_priv, n_pub)
key    = HKDF-SHA256(shared, "device-link-v1", 32)
bundle = AES-256-GCM(key, nonce, JSON(bundle), AAD = link_id || n_pub || approver_pub)
```

The approver generates `(a_priv, a_pub)` when approving. The bundle is:

```json
{
  "identity_private_key": "...",
  "preferences_key": "...",
  "display_name_key": "...",
  "device_name_key": "...",
  "session_token": "...",
  "user_id": "...",
  "device_id": "..."
}
```

The OPRF token and lookup token are **not** transferred: the four derived keys are what the device needs, and the raw token stays memory-only.

## API

All endpoints are rate limited. The link secret is sent by the new device and compared against its stored hash.

### `POST /api/v1/devices/link` (unauthenticated)

```json
{ "client_id": "<new device client id>", "platform": "web", "ephemeral_pubkey": "<base64url 32B>", "secret_hash_input": "<base64url 32B>" }
```

```json
{ "link_id": "lnk_...", "code": "K7QM-2XPD", "expires_at": "..." }
```

The server stores `(link_id, client_id, platform, ephemeral_pubkey, secret_hash = sha256(L), code, expires_at, status = pending)`.

### `GET /api/v1/devices/link/{link_id}` (unauthenticated, `Authorization: Link <L>`)

```json
{
  "status": "pending" | "approved" | "expired",
  "platform": "web",
  "code": "K7QM-2XPD",
  "ephemeral_pubkey": "<base64url 32B>",
  "approver_pubkey": null,
  "sealed_bundle": null
}
```

`ephemeral_pubkey` is the new device's public key. The approving device derives the confirmation code from it locally, so it never has to trust the server's `code` value.

### `POST /api/v1/devices/link/{link_id}/approve` (authenticated existing device)

```json
{ "code": "K7QM-2XPD", "approver_pubkey": "<base64url 32B>" }
```

```json
{ "session_token": "<new session for the new device>", "device_id": "dev_..." }
```

The server verifies the code, creates the device row for the new client id and a session bound to it, and returns the session token and device id to the approver. The approver seals the bundle and uploads it:

### `POST /api/v1/devices/link/{link_id}/bundle` (authenticated existing device)

```json
{ "sealed_bundle": "<base64url>" }
```

`204`. Later polls return `status: approved` with the bundle.

### `DELETE /api/v1/devices/link/{link_id}`

Cancels from either side.

## Client flows

**New device** (`/link/` page, unauthenticated):
1. Generate `(n_priv, n_pub)` and `L`; `POST /devices/link`.
2. Show the QR (link id + L) and the 8-character code; keep `L` in memory only.
3. Poll `GET /devices/link/{id}` every 2s with `L`.
4. On `approved`: derive `key`, decrypt the bundle, store the four keys + session token in secure storage, persist `device_id` as `atoll_device_id`, `auth.setSession`, navigate to `/app/`.

**Existing device** (Settings → Linked devices → "Approve a device"):
1. Scan/enter the link id + secret (or scan the QR).
2. `GET /devices/link/{id}` shows the platform and the code derived from `n_pub`; the user must confirm it matches the new device.
3. `POST .../approve` with the code; generate `(a_priv, a_pub)`; seal the bundle with the returned session token; `POST .../bundle`.
4. The new device appears in the device list.

## Failure modes

| Failure | Result |
|---|---|
| Code mismatch | 400 `invalid_code`; nothing created |
| Expired link | 404 `link_expired`; the new device starts over |
| Server restarts | Links are DB rows (not memory), so they survive |
| Bundle never uploaded | The new device keeps polling until expiry; the created session is revoked by TTL |
| New device never polls | The session expires normally; the device can be revoked from the list |
| Double approval | Second call gets 409 `already_approved` |

## Testing

**Server integration:** start → approve with the right code → session minted for the new client id; wrong code → 400; expired → 404; double approve → 409; bundle fetch requires the secret.

**Client unit:** code derivation from `n_pub`, sealing/opening with X25519 + HKDF + AES-GCM (fixed vector), bundle round trip.

**E2E (two contexts):** context A links, context B approves, A lands in `/app/` and can send a message. This is feasible because it needs no realtime server - the relay is plain HTTP polling.

## Rollout

1. Server: link table (migration), the five endpoints, rate limits, tests.
2. Client: `/link/` page, the approve flow in the Linked devices modal, unit tests.
3. E2E with two contexts.
4. Update `docs/release-playbook.md` (new device onboarding).

## Rejected alternatives

- **Transfer the OPRF token or OPAQUE export key.** Broader secret than needed; the four derived keys are sufficient and revocable by a later password change.
- **Share the approving device's session.** It would defeat per-device revocation and device names.
- **Short 6-digit code as the only link authenticator.** Brute-forceable; the 128-bit secret in the QR is the authenticator, the code is only for human confirmation.
- **Server-generated bundle.** Violates end-to-end: the server must never see the keys.
