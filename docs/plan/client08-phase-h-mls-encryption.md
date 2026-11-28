# Phase H — MLS Encryption

**File:** `spec/phases/08-phase-h-mls.md`
**Tasks:** 11
**Purpose:** Replace Phase F's plaintext message simulation with real end-to-end encryption via MLS. Implement CoreCrypto WASM integration, key package lifecycle, group creation and welcome processing, commit/proposal handling, self-leave, error recovery, room metadata encryption (RMK), and the outbox for reliable sending.
**Dependencies:** Phase G merged. All five native wrappers build and render the auth gate. Phase F chat shell, thread, and composer functional with stubbed message sending.

---

## 1. Phase outcome

When Phase H is done, the app is a real E2EE chat client:

1. A user creates a room. The creator's client initializes MLS group state, generates an initial commit with all members' key packages, sends welcomes to each member.
2. A user receives a welcome, processes it, joins the MLS group, and can decrypt messages.
3. A user sends a message. The composer encrypts via the current epoch's MLS state, POSTs ciphertext, waits for ack, and marks the message sent.
4. Other members receive the encrypted message via socket, decrypt it, render plaintext.
5. A user adds another member. The client generates an Add commit, sends it as an MLS message, and existing members process it, advancing to a new epoch.
6. A user is removed. Similar flow with a Remove commit.
7. A user leaves a room. Their client marks local state as left, deletes MLS material, relies on `pending_mls_removes` for another member to generate the Remove.
8. Room metadata (name, avatar, description) is encrypted with a key derived from the Room Metadata Key delivered via the MLS welcome.
9. Outbox queues unsent messages during network failures, retries with backoff, and settles on success or persistent failure.

Phase F's simulated "300ms delay then sent" is gone. Every message is encrypted before send and decrypted before render. If encryption fails, the message doesn't go out. If decryption fails, the message renders as a placeholder — never as plaintext.

**This is the load-bearing phase.** Everything downstream (editing, reactions, replies, mentions, attachments, calls, sessions) assumes MLS is functional. If Phase H is done wrong, everything after it is broken.

---

## 2. Prerequisites

From Phase A:

- **V2-V-15** — cross-platform webview parity report confirms `WebAssembly` and `crypto.subtle` work identically across all six targets.

From Phase C:

- **V2-01** — Auth plugin with `getSession()`, `getToken()`
- **V2-02** — Storage plugin with `open()`, `query()`, `execute()`, `meta`, `repos()`
- **V2-02b** — Secure storage plugin (device secret storage)
- **V2-03** — Sync plugin (for cursor updates on welcome processing)

From Phase D:

- **V2-36b** — Socket plugin
- All primitives

From Phase F:

- **V2-45** — Message thread (rendering, pagination, day grouping, empty states)
- **V2-46** — Composer (with stub send)
- **V2-49** — Messenger shell (store, boot orchestration)

From external:

- Server supports MLS lifecycle endpoints. Per V2-V-15's "assume chat routes exist; mock if not" — the endpoints needed:
  - `GET /key-packages/count` (own unconsumed count)
  - `POST /key-packages` (upload key package)
  - `POST /rooms/:id/messages` (send MLS message — accepts ciphertext as opaque bytes)
  - `GET /rooms/:id/messages` (fetch MLS messages)
  - `GET /welcomes` (pending welcomes)
  - `GET /welcomes/:id` (welcome bytes)
  - `DELETE /welcomes/:id` (consume welcome)
- Server supports MLS coordination events: `mls.add_pending`, `mls.remove_stale`, `mls.remove_confirmed`, `mls.welcome_ready`, `epoch.updated`
- Wire CoreCrypto WASM binary (v10.5.2) is available as a dependency — either via npm package or as a bundled binary

From external accounts:

- No additional accounts required. The MLS setup runs entirely client-side.

---

## 3. Wave structure

**Wave 1** — Foundation (parallel, no internal deps):

- V2-88 Crypto plugin scaffold (L)
- V2-135 RMK derivation (M)
- V2-103 Outbox queue (M)

**Wave 2** — Key packages and room metadata (parallel, depends on Wave 1):

- V2-89 Key package lifecycle (M)
- V2-136 Room metadata encryption (M)

**Wave 3** — Group lifecycle (parallel, depends on Wave 2):

- V2-90 Group creation and welcome processing (L)
- V2-104 Optimistic send (S)

**Wave 4** — Membership changes and edge cases (parallel, depends on Wave 3):

- V2-91 Commit and proposal lifecycle (L)
- V2-92 Self-leave flow (M)
- V2-93 MLS error handling (M)

**Wave 5** — Integration (depends on all above):

- V2-204 Message send/receive with MLS (L)

---

## 4. Wave 1 — Foundation

---

### V2-88 Crypto plugin scaffold

**Size:** L
**Spec reference:** Client Spec §8.1 (Three encryption layers), §8.7 (MLS client behavior), Continuation Guide §7.2–§7.8

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── crypto/
│   │       ├── init.js                   (CoreCrypto init sequence)
│   │       ├── keystore.js               (encrypted keystore persistence)
│   │       ├── client-id.js              (stable client_id derivation)
│   │       └── wasm-loader.js            (WASM binary fetch + instantiate)
│   └── plugins/
│       └── crypto-plugin.js
├── public/
│   └── corecrypto.wasm                   (copied from node_modules at build time)
```

**Requirements:**

1. **Dependency** — install the Wire CoreCrypto WASM package. The exact package name and version are per the Client Spec (§1, "Wire CoreCrypto 10.5.2"). The package provides:
   - `corecrypto.wasm` binary
   - A JS wrapper that instantiates the WASM and exposes the `CoreCrypto` class

   Expected interface (from CoreCrypto's public API):
   ```js
   import { CoreCrypto, initWasm } from '<corecrypto-package>'

   await initWasm()
   const cc = await CoreCrypto.init({
     database: keystore,
     entropySeed,
     clientId
   })
   await cc.mlsInit(clientId, {
     ciphersuite: 1  // MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519
   })
   ```

   **Note:** The exact initialization API varies across CoreCrypto versions. The implementer adapts to the version pinned. The 10.5.2 version uses an `initWasm()` + `CoreCrypto.init()` pattern.

2. **`wasm-loader.js`** — loads and instantiates the WASM:
   ```js
   export async function loadWasm() {
     if (typeof WebAssembly === 'undefined') {
       throw new Error('WebAssembly not available — MLS cannot initialize')
     }
     const wasmUrl = new URL('/corecrypto.wasm', window.location.origin)
     const response = await fetch(wasmUrl)
     if (!response.ok) {
       throw new Error(`Failed to fetch CoreCrypto WASM: ${response.status}`)
     }
     const wasmBytes = await response.arrayBuffer()
     await initWasm({ wasmBinary: wasmBytes })
   }
   ```

   Not using `WebAssembly.instantiateStreaming` because some webviews have issues with the streaming API + MIME types. Fetching as `arrayBuffer` is more portable.

3. **`client-id.js`** — a stable client identifier for this device:
   ```js
   export async function getOrCreateClientId(secureStorage) {
     let clientId = await secureStorage.get('mls_client_id')
     if (!clientId) {
       clientId = crypto.randomUUID()
       await secureStorage.set('mls_client_id', clientId)
     }
     return clientId
   }
   ```

   The `client_id` is unique per device but stable across sessions. It's used in MLS to identify this device's key packages.

4. **`keystore.js`** — encrypted persistence for CoreCrypto state:
   ```js
   export function createKeystore(storage, userId) {
     return {
       async get(key) {
         const row = await storage.query(
           'SELECT value FROM _meta WHERE key = ?',
           [`mls_keystore:${userId}:${key}`]
         )
         return row[0]?.value ?? null
       },
       async put(key, value) {
         await storage.execute(
           'INSERT OR REPLACE INTO _meta (key, value) VALUES (?, ?)',
           [`mls_keystore:${userId}:${key}`, value]
         )
       },
       async delete(key) {
         await storage.execute(
           'DELETE FROM _meta WHERE key = ?',
           [`mls_keystore:${userId}:${key}`]
         )
       },
       async clear() {
         await storage.execute(
           `DELETE FROM _meta WHERE key LIKE ?`,
           [`mls_keystore:${userId}:%`]
         )
       }
     }
   }
   ```

   The keystore is a key-value interface that CoreCrypto uses internally. Values are byte arrays (ciphertext, group state, etc.). Stored in `_meta` under a user-scoped prefix.

   **The keystore is unencrypted at the storage layer.** Security is provided by:
   - The session token being required to access the local database (via biometric/session unlock in Phase P)
   - The plaintext room keys never being written to `_meta` in cleartext — CoreCrypto stores them encrypted with its own internal keys

   Wait — this is a concern. Let me think. CoreCrypto's keystore is where it stores decrypted group state (ratchet keys, etc.). If we store this in plaintext SQLite, an attacker with database access gets the keys.

   **Correction:** the keystore should encrypt values at rest using a device key. The device key comes from `secureStorage.get('mls_device_secret')`. This is a 32-byte secret generated once and stored in secure storage (Keychain/Keystore/Stronghold/IndexedDB).

   ```js
   export async function createKeystore(storage, secureStorage, userId) {
     // Get or generate device secret
     let deviceSecret = await secureStorage.get(`mls_device_secret:${userId}`)
     if (!deviceSecret) {
       const secretBytes = crypto.getRandomValues(new Uint8Array(32))
       await secureStorage.set(`mls_device_secret:${userId}`, bytesToBase64(secretBytes))
       deviceSecret = bytesToBase64(secretBytes)
     }
     const deviceKey = await deriveDeviceKey(deviceSecret)

     return {
       async get(key) {
         const row = await storage.query(
           'SELECT value FROM _meta WHERE key = ?',
           [`mls_keystore:${userId}:${key}`]
         )
         if (!row[0]) return null
         const encrypted = base64ToBytes(row[0].value)
         return await decryptWithDeviceKey(deviceKey, encrypted)
       },
       async put(key, value) {
         const encrypted = await encryptWithDeviceKey(deviceKey, value)
         await storage.execute(
           'INSERT OR REPLACE INTO _meta (key, value) VALUES (?, ?)',
           [`mls_keystore:${userId}:${key}`, bytesToBase64(encrypted)]
         )
       },
       // ... delete, clear similarly
     }
   }
   ```

   `deriveDeviceKey` uses HKDF with info `'mls-keystore-v1'`. `encryptWithDeviceKey` uses AES-256-GCM with a random nonce. This ensures the keystore is encrypted at rest with a key that only the current device can derive.

5. **`init.js`** — the CoreCrypto initialization sequence:
   ```js
   export async function initializeMLS({ secureStorage, storage, userId }) {
     await loadWasm()

     const clientId = await getOrCreateClientId(secureStorage)
     const keystore = await createKeystore(storage, secureStorage, userId)

     // Entropy seed: 32 bytes derived from the device secret
     const deviceSecret = await secureStorage.get(`mls_device_secret:${userId}`)
     const entropySeed = await deriveEntropySeed(deviceSecret)

     const cc = await CoreCrypto.init({
       database: keystore,
       entropySeed,
       clientId
     })

     await cc.mlsInit(clientId, {
       ciphersuite: 1
     })

     return { cc, clientId }
   }
   ```

   `deriveEntropySeed` uses HKDF with info `'mls-entropy-v1'`. It's different from the keystore device key (different info strings).

6. **`crypto-plugin.js`** — the plugin:
   ```js
   export default definePlugin({
     name: 'crypto',
     client: {
       init: async ({ secureStorage, storage, auth, platform }) => {
         // Don't initialize until user is authenticated
         if (!auth.isAuthenticated()) return

         const session = auth.getSession()
         const instance = await initializeMLS({
           secureStorage,
           storage,
           userId: session.userId
         })

         // Store in plugin context for later access
         pluginContext.__crypto_cc__ = instance.cc
         pluginContext.__crypto_client_id__ = instance.clientId
       },
       context: async () => {
         return (instanceContext) => ({
           crypto: {
             getCoreCrypto: () => pluginContext.__crypto_cc__,
             getClientId: () => pluginContext.__crypto_client_id__,
             // Higher-level operations added in later tasks
           }
         })
       }
     }
   })
   ```

   **Not using top-level dynamic imports for the plugin context.** Instead, initialize in `client.init` (which is where the CoreCrypto instance should be created, once per app load) and store it in `pluginContext`. The context just provides accessors.

7. **Boot failure handling** — if CoreCrypto initialization fails:
   - WASM unavailable → fatal, show "Your device doesn't support secure messaging" and halt. Unlikely on supported platforms.
   - Fetch failure → retry up to 3 times with backoff. If all fail, show error and offer reload.
   - Initialization error → check if keystore is corrupted. If so, prompt "Encryption state corrupted. This will require rejoining rooms." and reset keystore.

8. **WASM asset registration** — add `corecrypto.wasm` to `public/` via the prebuild script:
   ```json
   "prebuild": "cp node_modules/<corecrypto-package>/corecrypto.wasm public/"
   ```

   CSP impact: WASM requires `wasm-unsafe-eval` in `script-src`. Already noted from V2-02. Phase Q's CSP config includes it.

9. **Register in `coralite.config.js`** after auth and storage.

**Constraints:**

- Do not expose the CoreCrypto instance outside the plugin context. Every operation goes through typed methods on the context.
- Do not write plaintext MLS state to SQLite. The keystore wrapper encrypts values at rest.
- Do not skip `mlsInit`. `CoreCrypto.init` alone doesn't enable MLS — `mlsInit` does.
- Do not use the wrong ciphersuite. `ciphersuite: 1` is `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`. Using a different ciphersuite means incompatibility with other clients and the server.
- Do not attempt initialization before the user is authenticated — the plugin needs the `userId` to scope the keystore.

**Acceptance criteria:**

1. `crypto.getCoreCrypto()` returns the initialized `CoreCrypto` instance.
2. `crypto.getClientId()` returns a stable UUID, same across reloads.
3. The WASM binary loads and instantiates in Chrome, Firefox, Safari, all mobile webviews.
4. Initialization completes in under 2 seconds on mid-range hardware.
5. The keystore's SQLite values are encrypted (verified by inspecting the raw rows — should be base64-encoded ciphertext, not JSON).
6. Reload the page: the plugin initializes again from the persisted keystore, no data lost.
7. Logout: the plugin's state is cleared on next login (fresh user).
8. If `corecrypto.wasm` fails to load, the app shows an error and doesn't crash.
9. CSP test: `wasm-unsafe-eval` in `script-src` allows the WASM to instantiate; without it, the app fails cleanly.

**Verification steps:**

```bash
pnpm test:batch mls --grep "crypto scaffold"
# Playwright:
#   - login → assert crypto.getCoreCrypto() is defined
#   - reload → assert same client_id, session survives
#   - assert keystore rows in SQLite are encrypted
```

**Out of scope:**

- Key packages (V2-89)
- Group operations (V2-90, V2-91)
- Message encryption (V2-204)
- Welcome processing (V2-90)
- RMK (V2-135)
- Room metadata encryption (V2-136)
- Biometric gating of the keystore (Phase P, V2-51-native)

**Notes for future readers:**

CoreCrypto is the hardest dependency in the entire app. It's a WASM module with a specific initialization sequence, an encrypted keystore, and a state machine that must reach `mlsInit` before any MLS operations work. Getting this wrong means every subsequent task fails.

The double encryption (CoreCrypto's internal encryption + our device-key encryption of the keystore) is layered security. CoreCrypto encrypts group state with keys derived from its own state; we encrypt the whole keystore with a device key. An attacker who gets the SQLite database but not the secure storage can't decrypt the keystore. An attacker who gets both... has access, but they also have the device unlocked.

The device secret is stored in `secureStorage`, which on iOS/macOS is Keychain (hardware-backed), on Android is Keystore (hardware-backed), on Windows is Windows Hello / DPAPI, on Linux is Stronghold (Argon2-encrypted). On the web, secure storage is IndexedDB with SubtleCrypto encryption — weaker, but that's the best a browser can offer.

The `client_id` is used by the server and other members to identify this device's key packages. It must be stable across sessions — if it changes, other members can't target this device when adding to a group.

`mlsInit` must be called after `CoreCrypto.init`. The `init` call loads the persistent state from the keystore; `mlsInit` activates the MLS engine. Without `mlsInit`, all MLS operations throw `MlsNotInitialized`.

---

### V2-135 RMK derivation and welcome delivery

**Size:** M
**Spec reference:** Client Spec §8.2 (Room Metadata Key)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── crypto/
│   │       ├── rmk.js                   (RMK generation, derivation, storage)
│   │       └── welcome-extension.js     (GroupInfo extension pack/unpack)
```

**Requirements:**

1. **RMK generation** — at room creation (in V2-90), generate a random 32-byte RMK. Store locally associated with the room ID.

2. **RMK storage** — in the `mls_rooms` table (or a new `room_secrets` table):
   ```sql
   -- In a new migration 0013_rmk.sql
   CREATE TABLE IF NOT EXISTS room_secrets (
     room_id TEXT PRIMARY KEY,
     rmk BLOB NOT NULL,
     created_at INTEGER NOT NULL
   );
   ```

   The RMK itself is sensitive (it decrypts room metadata). It's stored encrypted with the device key (same as keystore). Add an encryption wrapper in `rmk.js`.

3. **RMK derivation** — helper functions for sub-keys:
   ```js
   export function deriveRoomMetadataKey(rmk) {
     return hkdf(sha256, rmk, new Uint8Array(0), 'room-metadata-v1', 32)
   }
   export function deriveSessionMetadataKey(rmk) {
     return hkdf(sha256, rmk, new Uint8Array(0), 'session-metadata-v1', 32)
   }
   ```

4. **RMK delivery via GroupInfo extension** — MLS GroupInfo can carry extensions. We use a custom extension with a known identifier:
   - Extension type: `0xf0a0` (custom application extension; the exact value depends on what CoreCrypto exposes — `atoll-rmk-v1`)
   - Payload: the 32-byte RMK

   At room creation, after creating the MLS group, add the RMK extension to GroupInfo:
   ```js
   export async function embedRMK(cc, groupId, rmk) {
     await cc.setGroupInfoExtension(groupId, 0xf0a0, rmk)
   }
   ```

   At welcome processing, extract the extension from GroupInfo:
   ```js
   export async function extractRMK(cc, groupId) {
     const ext = await cc.getGroupInfoExtension(groupId, 0xf0a0)
     return ext ? new Uint8Array(ext) : null
   }
   ```

   **CoreCrypto API caveat:** the exact methods for GroupInfo extensions depend on the version. Some versions expose them as first-class methods (`setGroupInfoExtension`, `getGroupInfoExtension`); others require access to the raw GroupInfo bytes. The implementer adapts to what's actually available and documents any limitations.

   If CoreCrypto 10.5.2 doesn't expose GroupInfo extensions directly, the fallback is:
   - Send the RMK as a separate MLS message after welcome processing ("RMK delivery message")
   - This is less elegant but functional
   - Document the tradeoff

5. **RMK lifecycle** — RMK is static for the room's lifetime. It's generated once at creation, delivered to all members via their welcome, and never rotated. Revocation means creating a new room.

6. **Recovery** — if a member's client loses the RMK (e.g., app reinstall without backup, but still has MLS group state), the room becomes inaccessible for metadata operations. The member can still send/receive messages (encrypted under the group's ratchet), but can't decrypt the room name or avatar. Recovery requires being re-added to the room with a fresh welcome.

   This is a genuine limitation and should be surfaced in the UI: "Room metadata unavailable — you may need to be re-added."

7. **`welcome-extension.js`** — pack/unpack the extension payload:
   ```js
   export function packRMKExtension(rmk) {
     if (rmk.length !== 32) throw new Error('RMK must be 32 bytes')
     return rmk
   }

   export function unpackRMKExtension(payload) {
     const bytes = new Uint8Array(payload)
     if (bytes.length !== 32) throw new Error('Invalid RMK extension payload')
     return bytes
   }
   ```

**Constraints:**

- Do not derive the RMK from MLS group state. It's independent. Attempting to derive it would mean all members could compute it from public state, defeating the purpose.
- Do not rotate the RMK. It's static by design.
- Do not deliver the RMK via any channel other than the welcome (or a follow-up MLS message if the welcome extension isn't available). Never send it via plaintext or any non-encrypted channel.
- Do not skip the device-key encryption of the local RMK storage.

**Acceptance criteria:**

1. At room creation, `crypto.generateRoomRMK(roomId)` returns a 32-byte RMK.
2. The RMK is stored encrypted in `room_secrets`.
3. RMK derivation produces `room_metadata_key` and `session_metadata_key`.
4. At welcome processing, the RMK is extracted from GroupInfo and stored.
5. Two clients joining the same room produce the same `room_metadata_key` (verifiable in test).
6. Reload preserves the RMK.
7. If the RMK cannot be extracted (CoreCrypto API limitation), the fallback path (separate RMK delivery message) works.
8. Inspecting `room_secrets` rows shows encrypted values (not plaintext bytes).

**Verification steps:**

```bash
pnpm test:batch mls --grep "rmk"
# Unit test: derivation
# Integration: two-client test — creator generates RMK, joiner receives it, both derive same room_metadata_key
```

**Out of scope:**

- Room metadata encryption (V2-136 — this task only handles the RMK)
- Session metadata encryption (Phase K)
- RMK rotation (never happens)

**Notes for future readers:**

The RMK is the single most sensitive secret per room after the MLS group state. It decrypts the room name, avatar, and description. Leaking it means an attacker can read room metadata even if they can't read messages.

The MLS group state gives you the ability to decrypt messages. The RMK gives you the ability to decrypt room metadata. They're separate because metadata needs to be readable by members who joined later (via the welcome) without requiring them to derive it from the message ratchet.

The welcome extension approach is the cleanest way to deliver the RMK — it's inside the already-encrypted welcome, delivered via MLS's own welcome mechanism, no separate channel needed. If CoreCrypto 10.5.2 doesn't support GroupInfo extensions for custom types, the fallback is a standalone MLS message containing the RMK, sent immediately after welcome processing.

---

### V2-103 Outbox queue

**Size:** M
**Spec reference:** Client Spec §4.8 (Sync & Offline — outbox)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── outbox/
│   │       ├── queue.js                 (enqueue, process, retry)
│   │       ├── processor.js             (network + MLS integration)
│   │       └── migration.sql            (already in 0005_user_state.sql)
│   └── plugins/
│       └── outbox-plugin.js
```

**Requirements:**

1. **Outbox table** — already in `0005_user_state.sql` (from V2-10):
   ```sql
   CREATE TABLE outbox (
     outbox_id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL,
     payload TEXT NOT NULL,
     attempt_count INTEGER NOT NULL DEFAULT 0,
     last_attempt_at INTEGER,
     created_at INTEGER NOT NULL
   );
   ```

2. **Enqueue** — `outbox.enqueue({ roomId, payload })`:
   - Generates `outbox_id` (UUID)
   - Stores payload as JSON (this includes the plaintext message, sender info, reply_to, etc.)
   - Sets `attempt_count = 0`
   - Returns the `outbox_id`

3. **Processing** — background processor that runs:
   - On app boot (in `client.init`)
   - After any enqueue
   - After socket reconnect (from `socket.onReconnect`)
   - Periodically every 30 seconds if there are queued items

4. **Processing loop:**
   ```js
   async function processOutbox() {
     const pending = await storage.query(
       'SELECT * FROM outbox ORDER BY created_at ASC'
     )

     for (const item of pending) {
       // Exponential backoff check
       const backoff = Math.min(30000, 2000 * Math.pow(2, item.attempt_count))
       if (item.last_attempt_at && Date.now() - item.last_attempt_at < backoff) {
         continue
       }

       try {
         await processItem(item)
         await storage.execute('DELETE FROM outbox WHERE outbox_id = ?', [item.outbox_id])
         // Message state updated to 'sent' by processItem
       } catch (err) {
         const newAttempts = item.attempt_count + 1
         if (newAttempts >= 5) {
           // Mark as failed permanently
           await storage.execute(
             'UPDATE outbox SET attempt_count = ?, last_attempt_at = ? WHERE outbox_id = ?',
             [newAttempts, Date.now(), item.outbox_id]
           )
           // Update UI to show 'failed' state
           emitOutboxFailed(item.outbox_id)
           continue
         }
         await storage.execute(
           'UPDATE outbox SET attempt_count = ?, last_attempt_at = ? WHERE outbox_id = ?',
           [newAttempts, Date.now(), item.outbox_id]
         )
       }
     }
   }
   ```

5. **`processItem`** — where encryption happens:
   ```js
   async function processItem(item) {
     const payload = JSON.parse(item.payload)

     // Encrypt via MLS (added in V2-204, stubbed here)
     const ciphertext = await encryptMessage(payload, item.room_id)

     // POST to server
     const response = await fetch(`/api/v1/rooms/${item.room_id}/messages`, {
       method: 'POST',
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Content-Type': 'application/json'
       },
       body: JSON.stringify({
         ciphertext: bytesToBase64(ciphertext),
         content_type: payload.content_type ?? 'application',
         client_id: crypto.getClientId()
       })
     })

     if (!response.ok) {
       throw new Error(`Send failed: ${response.status}`)
     }

     // Update local message state
     await storage.execute(
       'UPDATE messages SET send_state = ? WHERE message_id = ?',
       ['sent', payload.message_id]
     )
   }
   ```

   Wait — Phase F's `messages` table doesn't have a `send_state` column. Let me add it in a migration.

   New migration `0014_message_send_state.sql`:
   ```sql
   ALTER TABLE messages ADD COLUMN send_state TEXT NOT NULL DEFAULT 'sent';
   ```

   Default `'sent'` for messages fetched from the server (which are by definition already sent). New local messages start with `'queued'` or `'sending'`.

6. **Send failures** — after 5 attempts, mark as `'failed'`. The UI shows a "retry" button on the failed message. Clicking retry resets `attempt_count = 0` and re-enqueues.

7. **Network detection** — listen for `online`/`offline` events:
   ```js
   window.addEventListener('online', () => processOutbox(), { signal })
   ```
   
   Process immediately when network returns.

8. **Ordering** — process in creation order. If item N fails, do not process N+1 until N is resolved (or permanently failed). This ensures ordering of messages within a room.

   Cross-room ordering is not required. An item in room A doesn't block an item in room B.

9. **Expose** — the plugin context:
   ```js
   {
     outbox: {
       enqueue: (item) => Promise<string>,
       pending: () => Promise<number>,
       retry: (outboxId) => Promise<void>,
       discard: (outboxId) => Promise<void>,
       process: () => Promise<void>  // manual trigger
     }
   }
   ```

10. **Register in `coralite.config.js`** after crypto.

**Constraints:**

- Do not encrypt in `enqueue`. Encryption happens at send time so that retries use the current epoch's key.
- Do not process items without an authenticated session.
- Do not process the outbox while the socket is disconnected (unless we're specifically in a retry cycle — connection state matters).
- Do not reorder items across rooms. Ordering guarantees are per-room.
- Do not use a background thread or worker. The processor runs in the main thread with async yields. If it becomes a performance issue, move to a worker in a later phase.

**Acceptance criteria:**

1. `outbox.enqueue({ roomId, payload })` adds a row.
2. Processing loop runs on boot, on enqueue, on reconnect.
3. Successful item is deleted from outbox and message state becomes 'sent'.
4. Failed item retries with backoff (2s, 4s, 8s, 16s, 30s).
5. After 5 failures, item is marked failed and fires `emitOutboxFailed`.
6. Network offline → items queue. Network online → items process.
7. Retry from UI re-enqueues failed items.
8. Message state in the thread reflects the actual state.

**Verification steps:**

```bash
pnpm test:batch mls --grep "outbox"
# Playwright:
#   - send message while offline → assert queued state
#   - go online → assert sent
#   - simulate 500 server errors → assert retries
#   - simulate 5 consecutive failures → assert failed state
#   - retry → assert re-enqueued
```

**Out of scope:**

- Encryption (stubbed in `processItem` — real encryption is V2-204)
- Send state UI integration (V2-104)
- Attachment outbox (Phase J)

**Notes for future readers:**

The outbox is what makes the app feel reliable even with a flaky network. A message appears instantly in the thread (optimistic send), gets queued in the outbox, and settles to "sent" when the network confirms. If the network is down for 30 seconds, the message still appears and eventually sends when the network returns.

The 5-attempt limit is a design choice. With exponential backoff capped at 30s, 5 attempts span roughly 60 seconds. After that, the user probably wants to know the message failed rather than have it retry forever.

The per-room ordering constraint is subtle. If two messages are queued for room R, and the first fails, the second waits. Without this, messages could arrive out of order on the server, which breaks chronological rendering. If we later want to allow cross-room parallel processing, that's a refinement — for v1, sequential processing is simpler and correct.

The outbox is persistent. If the user closes the app with queued messages, they'll send on next launch. This is the expected UX — a draft typed and sent before closing will still be sent when the app reopens.

---

## 5. Wave 2 — Key packages and room metadata

---

### V2-89 Key package lifecycle

**Size:** M
**Spec reference:** Client Spec §8.7 (Key package lifecycle)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           └── key-packages.js
```

**Requirements:**

1. **Target count** — keep 20 unconsumed key packages on the server per device.
2. **Low water mark** — when unconsumed count drops to 5, generate and upload more to reach 20.
3. **Rotation** — rotate all key packages every 30 days. Old packages are invalidated.

4. **Generation** — `CoreCrypto` generates key packages:
   ```js
   async function generateKeyPackage(cc) {
     const kp = await cc.newKeyPackage()
     return {
       packageBytes: kp.serialize(),
       createdAt: Date.now()
     }
   }
   ```

5. **Upload** — `POST /key-packages`:
   ```js
   async function uploadKeyPackage(packageBytes) {
     const response = await fetch('/api/v1/key-packages', {
       method: 'POST',
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Content-Type': 'application/octet-stream'
       },
       body: packageBytes
     })
     if (!response.ok) throw new Error(`Upload failed: ${response.status}`)
   }
   ```

6. **Count check** — `GET /key-packages/count` returns `{ count }`. Client calls on:
   - Boot
   - Login
   - App foreground (via lifecycle plugin)
   - Every 5 minutes while app is in foreground

7. **Replenishment loop:**
   ```js
   async function replenishKeyPackages() {
     const { count } = await getKeyPackageCount()
     if (count >= 5) return  // Above low water

     const needed = 20 - count
     for (let i = 0; i < needed; i++) {
       const kp = await generateKeyPackage(cc)
       await uploadKeyPackage(kp.packageBytes)
     }
   }
   ```

   Upload in parallel with concurrency 5 (a batch of 5 at a time).

8. **Rotation** — track the last rotation date in `_meta` under `key_packages_rotated_at`. If more than 30 days old:
   - Delete all existing key packages on the server (endpoint TBD)
   - Generate 20 new ones
   - Upload
   - Update `key_packages_rotated_at`

   **Endpoint note:** the server may not support `DELETE /key-packages` for rotation. If not, rotation is skipped in v1 (old packages remain until consumed). This is a known limitation.

9. **Local tracking** — no local persistence of key packages themselves. Once generated and uploaded, they're on the server. The client doesn't need to hold them locally. What's tracked locally is just:
   - Last upload timestamp (to detect rotation needed)
   - Current count (for replenishment check)

10. **Boot behavior** — after crypto plugin init, call `replenishKeyPackages()`. If the count is 0 (fresh account), generate and upload 20 immediately.

11. **Event listeners** — none. Key packages are pushed, not pulled.

12. **Failure handling** — if upload fails, retry up to 3 times. If all fail, log error and try again on next replenishment cycle. Don't block boot.

13. **Expose** — context:
    ```js
    {
      crypto: {
        keyPackages: {
          replenish: () => Promise<void>,
          getCount: () => Promise<number>,
          rotate: () => Promise<void>  // manual trigger
        }
      }
    }
    ```

**Constraints:**

- Do not generate key packages for the wrong client_id. Each device has its own client_id and its own key packages.
- Do not skip replenishment on boot. A user who hasn't opened the app in weeks will have exhausted packages.
- Do not attempt key package generation on the server. It's a client-only operation (CoreCrypto runs locally).
- Do not delete key packages without uploading replacements first. This prevents a window where the user has no key packages.

**Acceptance criteria:**

1. Fresh login generates 20 key packages, uploads them.
2. After adding 15 members to various rooms (consuming 15 packages), the client sees count < 5 and generates 5 more.
3. Key packages are valid — another client can generate an Add commit using one.
4. If upload fails, the client retries 3 times then defers.
5. Boot without internet succeeds (count is cached from last check).
6. After 30 days (mocked), rotation is triggered.

**Verification steps:**

```bash
pnpm test:batch mls --grep "key packages"
# Integration: login as user A, join room with 20 members
# Server should have 20 key packages consumed
# Client should auto-replenish
```

**Out of scope:**

- Rotation endpoint (may not exist server-side — documented as limitation)
- Key package backup/restore across devices (each device has its own)

**Notes for future readers:**

Key packages are the mechanism by which someone else can add you to an MLS group. Without a key package on the server, no one can add you — the Add commit has no key to encrypt the welcome to.

The 20/5 numbers are chosen for a good buffer. Each Add operation consumes one key package. If a user is added to 15 rooms in a burst, they need 15 packages available. With 20 initially, that's fine. If the user is added to 20 rooms, they'd run out — but the client replenishes at 5, so it'll keep up in most cases.

The "rotate every 30 days" is a compromise. MLS doesn't strictly require rotation, but security-wise, old key packages should be invalidated. 30 days is a reasonable balance between security and operational cost.

Key packages are per-device. User A on phone has one set; User A on laptop has a different set. When someone adds User A to a room, both devices need to receive a welcome. The server handles this by claiming one key package per device.

---

### V2-136 Room metadata encryption

**Size:** M
**Spec reference:** Client Spec §13.6 (Room metadata JSON)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           └── room-metadata.js
```

**Requirements:**

1. **Room metadata schema:**
   ```js
   {
     schema_version: 1,
     name: string | null,
     avatar_file_id: string | null,
     description: string | null,
     disappearing_timer: 'off' | '24h' | '7d' | '90d' | null,
     created_by: string,
     created_at: string  // ISO 8601
   }
   ```

2. **Encryption** — `encryptMetadata(metadata, room_metadata_key)`:
   - JSON.stringify the metadata
   - AES-256-GCM with `room_metadata_key`
   - 12-byte random nonce
   - Output: `nonce || ciphertext || tag`
   - Result: `Uint8Array` (BLOB for storage, base64url for wire)

3. **Decryption** — `decryptMetadata(ciphertext, room_metadata_key)`:
   - Extract nonce (first 12 bytes), ciphertext+tag (rest)
   - AES-256-GCM decrypt
   - JSON.parse
   - Returns metadata object or throws on tampering

4. **Storage** — the encrypted metadata is stored in `rooms.metadata_blob` (already exists in schema):
   ```js
   await storage.execute(
     'UPDATE rooms SET metadata_blob = ?, metadata_version = ? WHERE room_id = ?',
     [encryptedBytes, newVersion, roomId]
   )
   ```

5. **Server interaction** — room metadata is part of the room record:
   - `PATCH /rooms/:id` with `{ metadata_blob: base64url, metadata_version: N }`
   - Server stores the blob opaquely
   - `GET /rooms/:id` returns the blob

6. **Update flow:**
   ```js
   async function updateRoomMetadata(roomId, patch) {
     const rmk = await getRoomRMK(roomId)
     const room_metadata_key = deriveRoomMetadataKey(rmk)

     const current = await readLocalMetadata(roomId)
     const updated = { ...current, ...patch }
     const ciphertext = await encryptMetadata(updated, room_metadata_key)

     await fetch(`/api/v1/rooms/${roomId}`, {
       method: 'PATCH',
       body: JSON.stringify({
         metadata_blob: bytesToBase64Url(ciphertext),
         metadata_version: current.version + 1
       })
     })

     await storage.execute(
       'UPDATE rooms SET metadata_blob = ?, metadata_version = ? WHERE room_id = ?',
       [ciphertext, current.version + 1, roomId]
     )
   }
   ```

7. **Read flow** — `readLocalMetadata(roomId)`:
   - Fetch `metadata_blob` from `store.rooms[roomId]`
   - Decrypt with `room_metadata_key`
   - Return parsed metadata
   - If decryption fails: return null and log a warning. The room falls back to displaying the room_id as the name.

8. **Store integration** — `store.rooms[roomId].metadata` is the decrypted object:
   - Populated on boot by decoding every room's metadata_blob
   - Updated when `room.updated` events arrive (Phase I wires the handler)
   - Local writes update the store immediately (optimistic)

9. **Sync on new metadata** — when a `room.updated` event arrives:
   - Fetch the new metadata_blob
   - Decrypt
   - Update store
   - Re-render any components reading it

10. **Version tracking** — `metadata_version` increments on every update. Conflicts (two members updating simultaneously) are resolved by the server (last-write-wins by version). The client always uses the latest version from the server.

11. **i18n for missing metadata** — if decryption fails or metadata is absent, the room renders:
    - Name: `<ui-text color="muted">Untitled room</ui-text>`
    - Avatar: default color generated from room_id hash

**Constraints:**

- Do not write plaintext metadata to SQLite. Only the encrypted blob is stored.
- Do not attempt to encrypt without an RMK. If RMK is missing (e.g., welcome processing failed), the room can't be modified until RMK is recovered.
- Do not skip the version check on update. If the server returns 409 conflict, refetch and retry.

**Acceptance criteria:**

1. `encryptMetadata` produces ciphertext that decrypts correctly with the same key.
2. `decryptMetadata` fails cleanly on tampered ciphertext.
3. Room creation stores encrypted metadata.
4. Room name appears correctly in the conversation list and thread header.
5. Changing the name updates the store immediately and syncs to server.
6. A second client joining the room decrypts the metadata correctly (same RMK).
7. Different rooms have different ciphertext for identical metadata (different keys, random nonces).
8. SQLite rows show encrypted blobs, not plaintext JSON.
9. If metadata decryption fails, room shows "Untitled room" without crashing.

**Verification steps:**

```bash
pnpm test:batch mls --grep "room metadata"
# Unit: encrypt/decrypt
# Integration: two-client test — creator names room, joiner sees name
```

**Out of scope:**

- Disappearing timer logic (V2-116, Phase I — the timer is stored in metadata but enforcement is Phase I)
- Room avatar (already handled in V2-47e as a stub; Phase J wires the real attachment upload)
- Metadata conflicts (server last-write-wins)

**Notes for future readers:**

Room metadata encryption is the reason RMK exists. Without it, the server sees plaintext room names, which is a spec violation.

The JSON schema is versioned (`schema_version`). Future changes (e.g., adding a `topic` field) bump the schema version and the client handles both versions. For v1, only `schema_version: 1` exists.

Decryption failures are handled gracefully. A room with unreadable metadata is still usable for messages — the user just sees "Untitled room" instead of the real name. This is better than crashing or hiding the room entirely.

The version number is per-write, not per-message. Two members changing the room name in quick succession produce version N and N+1. The server's last-write-wins means version N+1 overwrites version N. Clients always use the highest version.

---

## 6. Wave 3 — Group lifecycle

---

### V2-90 Group creation and welcome processing

**Size:** L
**Spec reference:** Client Spec §8.7 (Group lifecycle — create, join)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           ├── group-create.js          (create group with initial members)
│           └── group-welcome.js         (process welcome, join group)
```

**Requirements:**

1. **Group creation flow** — when user A creates a room via V2-47a:

   The flow:
   1. Server creates room (via `POST /rooms`), returns room ID.
   2. Client generates RMK for the room (V2-135).
   3. Client calls `cc.newGroup(roomId)` to create MLS group.
   4. Client adds RMK extension to GroupInfo (V2-135).
   5. Client fetches initial members' key packages (from server).
   6. Client generates Add proposals for each member, bundles into single commit.
   7. Client applies commit locally, advances epoch.
   8. Client sends commit as MLS message via `POST /rooms/:id/messages`.
   9. Server delivers welcome to each added member.
   10. Client stores RMK locally (`room_secrets`).

   ```js
   async function createRoomMLS(roomId, members, cc) {
     // 1. Generate RMK
     const rmk = crypto.getRandomValues(new Uint8Array(32))
     await storeRMK(roomId, rmk)

     // 2. Create group
     await cc.newGroup(roomId)

     // 3. Embed RMK in GroupInfo extension
     await embedRMK(cc, roomId, rmk)

     // 4. Fetch key packages for members
     const keyPackages = await fetchKeyPackages(members.map(m => m.userId))

     // 5. Add each member's key package
     for (const kp of keyPackages) {
       await cc.addMembers(roomId, [kp])
     }

     // 6. Generate commit and welcome
     const { commitBytes, welcomeBytes, newEpoch } = await cc.commitPendingProposals(roomId)

     // 7. Send commit as MLS message
     await sendMLSMessage(roomId, commitBytes)

     // 8. Store welcome bytes to send to each new member
     // Server handles welcome delivery — it just needs the welcome bytes
     await sendWelcomes(roomId, welcomeBytes)
   }
   ```

   **Note on welcome delivery:** The exact mechanism depends on the server. The spec says the server delivers welcomes to pending members. The client's job is to generate the welcome bytes and hand them to the server (via `POST /rooms/:id/messages` for the commit, plus a separate welcome delivery — or both bundled).

   Server-side contract (assumed): after receiving the commit for a room, the server already knows the pending members from `pending_mls_adds`, so the welcome can be delivered when the commit is applied. In practice, the client sends commit + welcome, and the server routes each welcome to the correct member.

   If the server requires explicit welcome upload, add:
   ```js
   await fetch(`/api/v1/rooms/${roomId}/welcomes`, {
     method: 'POST',
     body: JSON.stringify({ welcomes: base64Encode(welcomeBytes) })
   })
   ```

2. **Welcome processing flow** — when a user receives `mls.welcome_ready`:

   ```js
   async function processWelcome(welcomeId, cc) {
     // 1. Fetch welcome bytes
     const welcomeBytes = await fetchWelcome(welcomeId)

     // 2. Process welcome
     const { groupId } = await cc.processWelcomeMessage(welcomeBytes)

     // 3. Extract RMK from GroupInfo
     const rmk = await extractRMK(cc, groupId)
     if (rmk) await storeRMK(groupId, rmk)

     // 4. Consume welcome (delete from server)
     await fetch(`/api/v1/welcomes/${welcomeId}`, { method: 'DELETE' })

     // 5. Notify store — room is now joinable
     const room = await fetchRoom(groupId)
     store.rooms[groupId] = room

     // 6. Fetch messages from welcome epoch
     await fetchMessagesFromEpoch(groupId, welcome.epoch)

     return { groupId }
   }
   ```

3. **Welcome polling** — on boot, on login, and every 60s while any `pending_mls_adds` exist:
   ```js
   async function pollWelcomes() {
     const { welcomes } = await fetch(`/api/v1/welcomes`).then(r => r.json())
     for (const w of welcomes) {
       try {
         await processWelcome(w.welcome_id, cc)
       } catch (err) {
         console.error(`Welcome processing failed: ${w.welcome_id}`, err)
         // Retry on next poll
       }
     }
   }

   // Start polling
   const pollInterval = setInterval(pollWelcomes, 60000)
   signal.addEventListener('abort', () => clearInterval(pollInterval))
   ```

   Also poll immediately when `mls.welcome_ready` fires via socket.

4. **`mls.add_pending` event handling** — when the client is added to a group by another member, or another member needs to be added:

   Two cases:
   - **Own client is being added:** the client gets a welcome. See welcome processing above.
   - **Another member is being added (this client is already in the group):** the client sees `mls.add_pending` and can generate the Add commit. In practice, the member who triggered the add (via `POST /rooms/:id/members`) does the commit. Other members just see the epoch update.

   For v1: only the member who triggered the add generates the commit. Other members process the epoch update. No `mls.add_pending` handling for commits is needed on the receiving side, except to trigger a state refresh.

5. **Epoch tracking** — after group creation or welcome processing, the client knows its local epoch. Store it in `mls_rooms.epoch` (already exists in `0010_mls.sql`).

6. **Message fetching from welcome epoch** — after processing a welcome, fetch `GET /rooms/:id/messages?since_epoch=<welcome_epoch>`. Decrypt each (using the group state now available). Render in the thread.

7. **Group state persistence** — after every MLS operation, save the group state to the keystore. CoreCrypto does this internally via the keystore interface, but call `cc.save()` explicitly after creation/processing to ensure durability.

   ```js
   await cc.save()
   ```

8. **`chat_rooms` schema update** — add a `mls_epoch` column and `group_id` mapping. Actually `mls_rooms` already exists with `epoch` and `group_state`. The `group_state` is what CoreCrypto serializes.

   Additional column for tracking current epoch locally:
   ```sql
   -- In 0012 or later migration
   ALTER TABLE mls_rooms ADD COLUMN welcome_processed INTEGER NOT NULL DEFAULT 0;
   ```

9. **Room appears in conversation list only after welcome processed** — a member who was added to a room can't see it until their welcome has been processed. On boot, before the welcome is processed, the room might not appear. This is correct — it prevents showing rooms the user can't decrypt.

   If the server returns the room in `GET /rooms` but the client hasn't processed the welcome, show the room with a "Waiting for encryption" placeholder. After welcome processing, the room becomes fully functional.

**Constraints:**

- Do not attempt to create a group without RMK. The RMK is generated first, then embedded.
- Do not attempt to send commits before group is created. Every operation depends on prior state.
- Do not skip `cc.save()` after operations. If the app crashes between operations, the keystore must reflect completed work.
- Do not process the same welcome twice. Track processed welcome IDs and dedupe.
- Do not reveal plaintext room name before welcome processing. Show "Untitled room" until decryption succeeds.
- Do not fail boot if welcome polling fails. Retry in background.

**Acceptance criteria:**

1. User A creates room, MLS group initializes, RMK is generated and embedded.
2. User A's commit + welcome are sent to the server.
3. User B receives `mls.welcome_ready`, fetches welcome, processes it.
4. User B's group state is now valid.
5. User B sees the room in their conversation list with the encrypted name decrypted.
6. Both users are at the same epoch.
7. Both users can see messages sent after the epoch.
8. Welcome polling retries failed welcomes.
9. Room appears in list even before welcome processing (as "Waiting for encryption").
10. Group state persists across reloads.
11. If welcome processing fails (bad bytes), the welcome is retried on next poll.

**Verification steps:**

```bash
pnpm test:batch mls --grep "group creation"
# Two-client integration test:
#   - A creates room with B
#   - B polls welcomes, gets one, processes
#   - Both see the room with decrypted metadata
#   - Both send messages, both decrypt each other's
```

**Out of scope:**

- Adding members to existing groups (V2-91)
- Removing members (V2-91)
- Self-leave (V2-92)
- Error recovery (V2-93)

**Notes for future readers:**

The group creation flow is the most complex orchestration in the entire app. It involves:
- Generating the RMK
- Creating the MLS group
- Embedding the RMK in GroupInfo
- Fetching key packages for all initial members
- Adding them all in one commit
- Sending the commit + welcome

Each step can fail, and failure recovery is documented in V2-93.

The welcome bytes contain encrypted group state for each added member. A single welcome is generated for all members in one commit — CoreCrypto handles the multi-recipient encryption. The client just needs to get the welcome bytes to the right people (server routes them to each member based on their key package).

The `mls.add_pending` event is primarily a hint that a welcome is coming. The actual delivery is via welcome polling. If `mls.add_pending` arrives but no welcome does (network partition), polling retries will catch up.

The "Waiting for encryption" placeholder for rooms without welcomes is a good UX detail. It tells the user the room exists but isn't ready yet, rather than making the room appear out of nowhere.

---

### V2-104 Optimistic send

**Size:** S
**Spec reference:** Client Spec §4.8 (optimistic send), §11.2 (Sending states)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── chat/
│           └── send.js                 (unified send flow)
```

**Requirements:**

1. **Send flow** — when the composer receives a "send" action:

   ```js
   async function sendMessage({ roomId, text, replyTo }) {
     const messageId = crypto.randomUUID()
     const createdAt = Date.now()

     // 1. Add to store with 'queued' state
     msgStore.append({
       id: messageId,
       type: 'message',
       sender_id: currentUser.id,
       plaintext: text,         // display immediately
       created_at: createdAt,
       send_state: 'queued',
       reply_to: replyTo
     })

     // 2. Enqueue to outbox
     await outbox.enqueue({
       roomId,
       payload: {
         message_id: messageId,
         plaintext: text,
         created_at: createdAt,
         reply_to: replyTo,
         content_type: 'application'
       }
     })

     // 3. Mark as 'sending' (outbox processor picks it up)
     msgStore.update(messageId, { send_state: 'sending' })

     // 4. Clear composer
     clearComposer()

     // 5. Trigger outbox processing
     outbox.process()
   }
   ```

2. **State transitions** — message lifecycle:
   - **queued** — in outbox, not yet attempted
   - **sending** — actively being sent (during network call)
   - **sent** — server acked
   - **failed** — 5 attempts exhausted, manual retry needed

   The UI shows the corresponding icon for each state per spec §11.2.

3. **Composer integration** — replace the stub send with `sendMessage`:
   ```js
   // Before (Phase F):
   // refs('sendBtn').addEventListener('click', () => {
   //   msgStore.append({ ..., send_state: 'sent' })
   // })
   
   // After (Phase H):
   refs('sendBtn').addEventListener('click', async () => {
     const text = refs('input').value.trim()
     if (!text) return
     await sendMessage({ roomId: state.roomId, text, replyTo: state.replyToId })
   })
   ```

4. **Failure retry UI** — messages in 'failed' state show a retry icon. Clicking it:
   ```js
   async function retryFailedMessage(messageId) {
     const msg = msgStore.get(messageId)
     if (msg.send_state !== 'failed') return

     await outbox.enqueue({
       roomId: msg.room_id,
       payload: {
         message_id: msg.id,
         plaintext: msg.plaintext,
         created_at: msg.created_at,
         reply_to: msg.reply_to,
         content_type: 'application'
       }
     })
     msgStore.update(messageId, { send_state: 'sending' })
     outbox.process()
   }
   ```

5. **Delete failed message** — swipe/long-press on a failed message shows "Delete". Removes from store and outbox.

6. **Store view model** — messages in `msgStore` include `send_state`. The `<message-bubble>` component already accepts this attribute (from Phase F).

7. **Ordering** — optimistic messages are inserted at the end (chronologically correct since the user just sent them). The outbox processes in creation order, so server arrival order matches local order.

8. **Duplicate prevention** — if the same message arrives via socket (our own message echoed back), dedupe by `message_id`. The store's `update` on an existing ID is a merge, not a duplicate. Ensure the echo doesn't reset `send_state` to 'sent' prematurely (before the POST ack).

9. **Empty message guard** — don't send empty or whitespace-only messages. The composer already prevents this; the send function re-checks.

10. **Reply integration** — if `replyTo` is set, include it in the payload. Clear after send.

**Constraints:**

- Do not wait for network before showing the message. Optimistic UI is the point.
- Do not block the UI on `outbox.process()`. Fire and forget.
- Do not retry automatically after failure (5 attempts). Manual retry only.
- Do not append a new message if the same message_id already exists (idempotency).

**Acceptance criteria:**

1. Sending a message shows it in the thread instantly with a "queued" icon.
2. Within milliseconds, it transitions to "sending".
3. On successful ack, it becomes "sent" (clock icon removed).
4. If network fails, it stays "sending" then becomes "failed" after 5 attempts.
5. Retry icon on failed messages works.
6. Delete failed message removes it from the thread.
7. Empty messages can't be sent.
8. Reply context is preserved.

**Verification steps:**

```bash
pnpm test:batch mls --grep "optimistic send"
# Playwright:
#   - type and send → assert message appears immediately
#   - assert state transitions queued → sending → sent
#   - simulate network failure → assert 'failed' state
#   - click retry → assert state transitions to 'sent'
```

**Out of scope:**

- Encryption (comes via outbox → V2-204)
- Real network ack (comes via V2-204)
- Reactions, editing, etc. (Phase I)

**Notes for future readers:**

Optimistic send is what makes the app feel fast. The user types, hits send, and the message appears immediately. Behind the scenes, the outbox handles encryption and network. If the network is slow or down, the user still sees their message with a "sending" indicator, and it eventually delivers (or fails visibly).

The three states (queued, sending, sent) are important for UX. The distinction between "queued" and "sending" is subtle — queued means "waiting for turn in outbox," sending means "network request in flight." For most messages, queued and sending are indistinguishable (sub-second). But during network outages, queued messages can linger for a while before transitioning to sending.

The 5-attempt cap plus manual retry is the design decision. Automatic infinite retry would drain battery and be invisible to the user. Manual retry gives the user control — "I see this failed, let me try again."

---

## 7. Wave 4 — Membership changes and edge cases

---

### V2-91 Commit and proposal lifecycle

**Size:** L
**Spec reference:** Client Spec §8.7 (Group lifecycle — epoch transitions)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           ├── group-add.js             (add member)
│           ├── group-remove.js          (remove member)
│           ├── commit-process.js        (process incoming commits)
│           └── epoch.js                 (epoch tracking, "Securing" state)
```

**Requirements:**

1. **Add member flow** — when user A adds user B to room R:

   Server-side: `POST /rooms/R/members { user_id: B }`.
   Server: creates `pending_mls_adds` entry, publishes `mls.add_pending` event.

   Client-side (A's client sees the event or proactively does the work):
   1. Fetch the pending key package for B (from server — the server claims one).
   2. Add B to the group via `cc.addMembers(R, [B_keypackage])`.
   3. Generate commit via `cc.commitPendingProposals(R)`.
   4. Send commit as MLS message: `POST /rooms/R/messages { ciphertext }`.
   5. The commit includes the Add proposal and the resulting epoch update.
   6. B receives welcome (via server's welcome delivery).
   7. All members receive `epoch.updated` event → advance local epoch.

   ```js
   async function addMember(roomId, userId, cc) {
     // 1. Fetch key package (server claims it from pending_mls_adds)
     const kp = await fetchPendingKeyPackage(roomId, userId)

     // 2. Add member
     await cc.addMembers(roomId, [kp])

     // 3. Generate commit
     const { commitBytes, welcomeBytes, newEpoch } = await cc.commitPendingProposals(roomId)

     // 4. Send commit
     await sendMLSMessage(roomId, commitBytes)

     // 5. Persist state
     await cc.save()
     await updateLocalEpoch(roomId, newEpoch)

     // 6. Welcome delivery handled by server (from pending_mls_adds)
   }
   ```

2. **Remove member flow** — when user A removes user B:

   Similar to add, but with `cc.removeMembers(roomId, [B])`.
   The removed member's client sees `mls.remove_confirmed` and marks the room as left.

   ```js
   async function removeMember(roomId, userId, cc) {
     await cc.removeMembers(roomId, [userId])
     const { commitBytes, newEpoch } = await cc.commitPendingProposals(roomId)
     await sendMLSMessage(roomId, commitBytes)
     await cc.save()
     await updateLocalEpoch(roomId, newEpoch)
   }
   ```

3. **Commit processing** — when another member's commit arrives via socket (`message.new` with `content_type: 'commit'`):

   ```js
   async function processCommit(roomId, commitBytes, cc) {
     try {
       await cc.processMessage(roomId, commitBytes)
       const newEpoch = await cc.epoch(roomId)
       await cc.save()
       await updateLocalEpoch(roomId, newEpoch)
     } catch (err) {
       if (err instanceof EpochOutOfSyncError) {
         // Handled by V2-93
         throw err
       }
       throw err
     }
   }
   ```

4. **"Securing…" composer state** — during commit generation and processing:

   The composer shows a "Securing…" banner when:
   - A commit is being generated (encryption in progress)
   - A received commit is being processed (epoch transition)

   Duration is usually sub-second, but can be longer for large groups.

   ```js
   client({ state, refs }) {
     state.securing = false
     
     // Before send
     async function sendWithCommit() {
       state.securing = true
       try {
         await addMember(...)
       } finally {
         state.securing = false
       }
     }
   }
   ```

   The composer disables input during `securing === true` and shows "Securing..." banner instead of input.

5. **Queued outgoing messages** — messages sent during "Securing..." are queued:
   - The composer's send button is disabled during securing
   - OR: message is accepted into outbox but the outbox processor waits for securing to finish

   Simpler: disable send button. Users see "Securing..." and wait. When done, they can send.

6. **Pending proposals** — CoreCrypto maintains pending proposals per group. When multiple Adds are queued (multiple members being added in quick succession), they can be batched into a single commit:
   ```js
   // Add multiple
   for (const userId of newUserIds) {
     const kp = await fetchPendingKeyPackage(roomId, userId)
     await cc.addMembers(roomId, [kp])  // Adds proposal, doesn't commit
   }
   // Single commit for all
   const { commitBytes } = await cc.commitPendingProposals(roomId)
   ```

   This is more efficient (one epoch bump, one commit broadcast) and correct.

7. **Epoch tracking** — each room has an `epoch` number. Increments on every commit. Stored in `mls_rooms.epoch` and in `store.rooms[roomId].epoch`.

   ```js
   async function updateLocalEpoch(roomId, newEpoch) {
     await storage.execute(
       'UPDATE mls_rooms SET epoch = ?, updated_at = ? WHERE room_id = ?',
       [newEpoch, Date.now(), roomId]
     )
     actions.updateRoom(store, roomId, { epoch: newEpoch })
   }
   ```

8. **Epoch display in `/status`** — the `/status` command shows `MLS epoch` per room. This now populates correctly.

9. **Handling `epoch.updated` socket event** — informational. The client doesn't do anything on this event — it just means the server has recorded a new epoch. The actual state change comes from processing the commit.

10. **Removal from own client** — when a member is removed:
    - If `mls.remove_confirmed` arrives: mark room as left, delete local MLS state
    - The removed member can no longer decrypt new messages
    - The removed member's client refuses to send new messages (no MLS state)

11. **Add-while-offline** — if user A adds user B while B is offline:
    - A generates commit + welcome (as normal)
    - B receives welcome when they come online
    - B polls welcomes, processes, joins at the new epoch

12. **Concurrent adds** — if two members try to add different users simultaneously:
    - CoreCrypto's tie-break: the commit with lower epoch wins
    - The losing commit is retried at the new epoch
    - The client's retry logic (V2-93) handles this

**Constraints:**

- Do not skip `cc.save()` after every MLS operation.
- Do not send commits before `commitPendingProposals` resolves.
- Do not attempt to process a commit at a lower epoch than current (replay attack).
- Do not allow sends while `securing === true` (either via UI disable or outbox gating).
- Do not lose welcome bytes before the server confirms delivery.

**Acceptance criteria:**

1. Adding a member generates a commit + welcome, sends both.
2. The added member receives and processes the welcome.
3. All members see the epoch advance.
4. The added member can now decrypt messages from the welcome epoch forward.
5. Removing a member generates a commit, all members process.
6. The removed member's client marks the room as left and stops decrypting.
7. Batched adds (multiple pending) produce one commit, not multiple.
8. "Securing..." state shows during commit generation and processing.
9. Send is disabled during "Securing...".
10. Group state persists after every commit.
11. Concurrent adds resolve via CoreCrypto's tie-break.

**Verification steps:**

```bash
pnpm test:batch mls --grep "commit"
# Three-client test:
#   - A creates room, adds B
#   - A adds C (while B is watching)
#   - All three see epoch advance
#   - A removes C, all three process
```

**Out of scope:**

- Self-leave via pending_mls_removes (V2-92)
- Error recovery for out-of-sync epochs (V2-93)
- Role changes (Promote/Demote in Discord mode — those aren't MLS operations)

**Notes for future readers:**

The commit lifecycle is CoreCrypto's most complex API surface. Every change to group membership goes through:
1. Generate proposal (Add, Remove, Update)
2. Commit proposals into a single MLS commit
3. Broadcast the commit to all group members
4. Each member processes the commit, advancing epoch

The `commitPendingProposals` call is where proposals get bundled. If you call `addMembers` three times in a row, three proposals are queued; one `commitPendingProposals` bundles them into one commit. This is important — three separate commits would be three separate epoch bumps, which is wasteful.

The "Securing..." state is a real UX consideration. During a commit, the group's state is in flux. Sending a message during a commit could result in a message encrypted at the old epoch arriving after the group has moved to the new epoch. Messages encrypted at epoch N but arriving at epoch N+1 are decryptable if the client has the old epoch's key, but this is a source of subtle bugs. Disabling send during "Securing..." prevents these bugs.

Commit ordering is handled by CoreCrypto's deterministic tie-break. If two commits race, both clients process the "winner" (the one that makes the group consistent) and retry their own commit if it lost. The retry logic is in V2-93.

The client sends the commit as an MLS message (via `POST /rooms/:id/messages` with `content_type: 'commit'`). The server treats it as an opaque blob and delivers it to all room members. Other members' clients see `message.new` with `content_type: 'commit'`, process it, advance epoch.

---

### V2-92 Self-leave flow

**Size:** M
**Spec reference:** Client Spec §8.7 (Self-leave), §13.10 (Leaving and deletion)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           └── self-leave.js
```

**Requirements:**

1. **Self-leave flow** — when user A leaves room R:

   ```js
   async function leaveRoom(roomId) {
     // 1. Mark room as left locally
     await storage.execute(
       'UPDATE rooms SET left_at = ? WHERE room_id = ?',
       [Date.now(), roomId]
     )
     
     // 2. Delete local MLS state
     await storage.execute(
       'DELETE FROM mls_rooms WHERE room_id = ?',
       [roomId]
     )
     await cc.deleteGroup(roomId)
     
     // 3. Delete local RMK
     await storage.execute(
       'DELETE FROM room_secrets WHERE room_id = ?',
       [roomId]
     )
     
     // 4. Notify server
     await fetch(`/api/v1/rooms/${roomId}/leave`, { method: 'POST' })
     
     // 5. Remove from store
     actions.removeRoom(store, roomId)
     
     // 6. Do NOT generate a self-remove proposal — that's the server's job
   }
   ```

2. **Why no self-remove proposal** — per spec, the client does not publish a Remove proposal for itself. Instead:
   - Client deletes local state and marks the room as left
   - Server queues the removal in `pending_mls_removes`
   - Another online member will generate the Remove commit when they process the next batch
   - If no other member processes it within `PENDING_MLS_REMOVE_TIMEOUT_DAYS` (30), it goes stale

   This is deliberate. A self-remove proposal from the departing client is broken because the departing client is leaving — it can't generate a commit that includes its own removal (the MLS protocol doesn't work that way).

3. **Pending state** — no "leaving..." spinner. The room disappears immediately from the departing client's list.

4. **Server-side pending_mls_removes** — the server tracks:
   - `target_user_id`: A
   - `room_id`: R
   - `queued_at`: timestamp
   - `stale_at`: null until 30 days pass
   - `consumed_at`: null until another member generates the Remove
   - `cancelled_at`: null unless A rejoins (cancels removal)

5. **Other members' perspective** — another member B sees `mls.remove_pending` (informational). On their next commit (whatever triggers it), B may batch the Remove proposal with other changes. Or B may not act — the removal waits.

6. **Timeout handling** — if 30 days pass with no Remove commit:
   - Server sets `stale_at`, publishes `mls.remove_stale` event
   - The room's other members see the event
   - A stale removal means A is still "in" the MLS group cryptographically, but marked as gone on the server
   - Practically: A can't decrypt new messages (deleted local state) and other members can't remove A from MLS
   - Documented as a residual risk in the two-member case

7. **Two-member residual** — documented in spec. If room R has only A and B, and A leaves:
   - A leaves, deletes local state, server queues pending remove
   - B is the only other member. If B never comes online, the Remove never happens
   - MLS group still has A as a member
   - A can't decrypt (no local state) but the group state "believes" A is a member
   - If A somehow got their state back (backup), they could decrypt
   - The client MUST NOT promise the user that removal will complete

   UI text: "You've left the room. Other members will no longer see new messages from you."

8. **Rejoin flow** — if user A leaves and later rejoins:
   - The server's `pending_mls_removes` is cancelled (`cancelled_at` set)
   - A receives a fresh welcome (via `mls.add_pending` → welcome)
   - A's client discards old MLS state (already deleted) and processes the welcome
   - A is now a member at the new epoch

9. **`mls.remove_stale` event handling** — informational. The client sees that a removal is stale but does nothing automatic. The departing client is gone. Other members see the event and may choose to batch a Remove commit later.

10. **`mls.remove_confirmed` event handling** — when a Remove commit is generated and processed:
    - The removed user receives this on their user channel
    - The client marks any matching room as left (if they were somehow still in it)
    - If the user had rejoined, this confirms the removal is done

11. **Owner leave** — a room owner cannot leave without transferring ownership. This is enforced server-side (`POST /rooms/:id/leave` returns error if owner and not sole member). The client shows the error and offers a transfer flow (V2-47f).

    If the owner is the sole member, "leave" = delete room.

12. **Multi-device leave** — leave is user-scoped. All devices for user A leave together:
    - Client A1 leaves → `POST /rooms/:id/leave` → server removes user A
    - Server publishes `session.revoked` on user channel (per spec — actually it's `room.member_removed` per Client Spec)
    - Client A2 (another device of user A) receives the event, marks room as left
    - Client A2 doesn't need to call `leave` again

13. **`room.member_removed` event** — handled in Phase I. For Phase H, the departing client just doesn't show the room. Other members see `room.member_removed` and update their member list.

**Constraints:**

- Do not publish a self-remove proposal. That's the departing client's temptation and it's wrong.
- Do not delay the local room deletion. The user should see the room disappear immediately.
- Do not promise the user that the removal will complete. Document the two-member residual in the UI.
- Do not fail the leave if network is down. Mark locally, sync when possible.

**Acceptance criteria:**

1. `POST /rooms/:id/leave` succeeds (member).
2. Room disappears from the departing client's list immediately.
3. Local MLS state is deleted.
4. RMK is deleted.
5. Server queues pending removal.
6. Another member processes the removal within a reasonable window (or it goes stale).
7. Owner leave is rejected with an error.
8. Sole-member owner leave deletes the room.
9. Rejoin produces a fresh welcome.
10. `mls.remove_stale` fires after 30 days for stale removals.
11. Multi-device leave propagates via socket.
12. UI shows "You've left the room" message, does not overpromise.

**Verification steps:**

```bash
pnpm test:batch mls --grep "self-leave"
# Two-client test:
#   - A and B in room, A leaves
#   - A sees room gone, B sees member_removed
#   - B generates Remove commit (if they do)
#   - A receives mls.remove_confirmed
```

**Out of scope:**

- Owner transfer (V2-47f)
- Immediate other-member updates (Phase I)
- Bulk leave (all rooms at once — not in spec)

**Notes for future readers:**

The self-leave flow is the most counterintuitive part of MLS. A departing member CANNOT remove themselves from the group cryptographically. The only way is for a remaining member to generate the Remove commit.

This creates the two-member residual: if A leaves and B is offline forever, A remains in the group. This is a genuine limitation, documented in the spec. Users should be told "you've left" not "you've been removed" — the difference is subtle but honest.

The `pending_mls_removes` queue is the server's mechanism for tracking "this user wants to leave, please remove them when possible." Other members see the queue and, when they next commit, may batch the removal. But there's no guarantee — a room with a permanently offline admin is stuck.

The multi-device leave behavior is subtle. User A on phone leaves. Phone calls `POST /rooms/:id/leave`. Server removes user A entirely (all devices). Other devices of user A (laptop) receive `room.member_removed` and update. Laptop doesn't call `leave` — it's already been handled.

---

### V2-93 MLS error handling

**Size:** M
**Spec reference:** Client Spec §8.7 (MLS error handling), §21.7 (MLS errors)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           ├── errors.js                (MLS error types)
│           └── recovery.js              (recovery strategies)
```

**Requirements:**

1. **Error categories:**

   **A. Out-of-sync epoch** — client is at epoch N, message/commit is for epoch N+K.
   - **Cause:** client missed one or more commits (was offline, network issue).
   - **Recovery:** fetch missed commits from server, process in order.

   **B. Missing welcome** — client is in room (per server) but has no MLS state.
   - **Cause:** welcome processing failed, welcome expired, or client reinstalled.
   - **Recovery:** fetch welcome from server (`GET /welcomes`), reprocess.

   **C. Keystore corruption** — `mls_rooms.group_state` can't be decrypted (device key mismatch, tampering).
   - **Cause:** device secret lost, database corruption, hardware issue.
   - **Recovery:** wipe local MLS state, mark rooms as "requires rejoin," prompt user to be re-added.

   **D. Decryption failure** — message can't be decrypted with current group state.
   - **Cause:** message is at wrong epoch, corrupted, or from a removed member.
   - **Recovery:** mark message as "unable to decrypt," don't crash.

   **E. Commit rejection** — our commit was rejected by another client (concurrent commit).
   - **Cause:** two members committed simultaneously.
   - **Recovery:** fetch the winning commit, process it, retry our commit at new epoch.

   **F. Group not initialized** — operations attempted on a room without `mls_rooms` state.
   - **Cause:** race condition, orphaned room.
   - **Recovery:** fetch welcome, process, retry operation.

2. **`errors.js`** — typed error classes:
   ```js
   export class EpochOutOfSyncError extends Error {
     constructor(currentEpoch, targetEpoch) {
       super(`Epoch out of sync: local ${currentEpoch}, target ${targetEpoch}`)
       this.currentEpoch = currentEpoch
       this.targetEpoch = targetEpoch
     }
   }

   export class MissingWelcomeError extends Error { /* ... */ }
   export class KeystoreCorruptionError extends Error { /* ... */ }
   export class DecryptionError extends Error { /* ... */ }
   export class CommitRejectedError extends Error { /* ... */ }
   export class GroupNotInitializedError extends Error { /* ... */ }
   ```

3. **Recovery strategy per error:**

   **A. Out-of-sync epoch:**
   ```js
   async function recoverEpochOutOfSync(roomId, currentEpoch) {
     // Fetch missed commits
     const messages = await fetch(`/api/v1/rooms/${roomId}/messages?since_epoch=${currentEpoch}&content_type=commit`)
     for (const msg of messages) {
       try {
         await cc.processMessage(roomId, msg.ciphertext)
       } catch (err) {
         // If this commit fails too, escalate
         throw new MissingWelcomeError()
       }
     }
     const newEpoch = await cc.epoch(roomId)
     await updateLocalEpoch(roomId, newEpoch)
   }
   ```

   **B. Missing welcome:**
   ```js
   async function recoverMissingWelcome(roomId) {
     const { welcomes } = await fetch(`/api/v1/welcomes`).then(r => r.json())
     const match = welcomes.find(w => w.room_id === roomId)
     if (!match) {
       // No welcome available — requires re-add
       await markRoomRequiresRejoin(roomId)
       return
     }
     await processWelcome(match.welcome_id, cc)
   }
   ```

   **C. Keystore corruption:**
   ```js
   async function recoverKeystoreCorruption(roomId) {
     // Wipe state
     await storage.execute('DELETE FROM mls_rooms WHERE room_id = ?', [roomId])
     
     // Mark room for re-add
     await markRoomRequiresRejoin(roomId)
     
     // Show UI banner
     actions.updateRoom(store, roomId, { requiresRejoin: true })
   }
   ```

   **D. Decryption failure:**
   ```js
   function handleDecryptionFailure(message) {
     // Don't throw — mark the message
     return {
       ...message,
       decrypt_failed: true,
       plaintext: '[Unable to decrypt this message]'
     }
   }
   ```

   **E. Commit rejection:**
   ```js
   async function handleCommitRejected(roomId, ourCommitBytes) {
     // Fetch the winning commit
     const winning = await fetchLatestCommit(roomId)
     await cc.processMessage(roomId, winning)
     
     // Re-generate our commit at the new epoch
     const { commitBytes } = await cc.commitPendingProposals(roomId)
     await sendMLSMessage(roomId, commitBytes)
   }
   ```

4. **UI states** — the app needs to surface these errors:

   **Room-level error state:**
   - `<room-error-banner>` shows in the thread when the room has an error
   - "This room's encryption is out of sync. Syncing..." (auto-recovering)
   - "Unable to decrypt this room. This might require being re-added." (manual fix needed)

   **Message-level error state:**
   - Message renders with "[Unable to decrypt]" and a small warning icon
   - Hover shows "Message could not be decrypted"

   **Boot-level error state:**
   - If CoreCrypto fails to initialize entirely, show full-screen error
   - "Encryption could not initialize. Reload or contact support."

5. **Retry logic** — most errors retry automatically:
   - Epoch out-of-sync: retry immediately with fetched commits
   - Missing welcome: retry on welcome poll cycle
   - Commit rejection: retry immediately with re-commit
   - Keystore corruption: no auto-retry, requires user action
   - Decryption failure: no retry for individual messages

6. **Logging** — all MLS errors logged with:
   - Room ID
   - Error type
   - Epoch
   - Attempt count
   - Under no circumstances is the error message logged with plaintext

7. **`markRoomRequiresRejoin`** — helper:
   ```js
   async function markRoomRequiresRejoin(roomId) {
     await storage.execute(
       'UPDATE rooms SET requires_rejoin = 1 WHERE room_id = ?',
       [roomId]
     )
     actions.updateRoom(store, roomId, { requiresRejoin: true })
   }
   ```

   UI shows "This room requires re-adding" and disables the composer.

8. **User-facing recovery options:**
   - For "requires rejoin" rooms: show "Ask a member to re-add you" text
   - For "unable to decrypt": tooltip explaining what happened
   - For "encryption failed to initialize": "Reload" button

9. **Boot recovery** — on boot, before showing rooms:
   ```js
   async function recoverAllRooms(cc) {
     const rooms = await storage.query('SELECT room_id, epoch FROM mls_rooms')
     for (const room of rooms) {
       try {
         await cc.epoch(room.room_id)  // Validate state is readable
       } catch (err) {
         await recoverKeystoreCorruption(room.room_id)
       }
     }
   }
   ```

10. **`/status` integration** — error state shows in the status card:
    - "Encryption: syncing" (during epoch recovery)
    - "Encryption: out of sync (recovering)"
    - "Encryption: requires re-add"
    - "Encryption: error"

**Constraints:**

- Do not crash the app on MLS errors. Every error path must degrade gracefully.
- Do not auto-retry keystore corruption — wiping state is destructive and needs user awareness.
- Do not retry decryption failures automatically — they indicate missing state, not transient failures.
- Do not log plaintext on errors.
- Do not hide errors from the user. Silent failures erode trust.

**Acceptance criteria:**

1. Out-of-sync epoch: missed commit → auto-fetches → recovers → message decrypts.
2. Missing welcome: room state lost → fetches welcome → reprocesses.
3. Keystore corruption: room marked requires_rejoin, composer disabled, banner shown.
4. Decryption failure: message shows "[Unable to decrypt]", thread continues rendering.
5. Commit rejection: concurrent commit handled, our commit retried.
6. Group not initialized: welcome fetched, retry succeeds.
7. `/status` shows encryption state.
8. Boot recovers gracefully.
9. No crash on any error path.
10. Error logs are useful (contain room, epoch, error type) without leaking plaintext.

**Verification steps:**

```bash
pnpm test:batch mls --grep "error recovery"
# Simulate errors:
#   - Drop a commit → client recovers on next epoch change
#   - Delete mls_rooms row → client fetches welcome
#   - Corrupt keystore row → client marks requires_rejoin
#   - Corrupt ciphertext → message shows unable to decrypt
#   - Race two commits → retry works
```

**Out of scope:**

- Server-side MLS errors (server team's responsibility)
- MLS key compromise recovery (out of scope for v1)
- Historical message re-decryption after state loss (messages are lost)

**Notes for future readers:**

MLS error handling is the least glamorous part of the encryption stack but the most important for user trust. An app that crashes on a corrupt keystore is worse than an app that gracefully says "this room needs re-adding." An app that shows "[Unable to decrypt]" on a corrupted message is better than one that shows gibberish or hides the message.

The recovery strategies are tiered:
- **Automatic:** out-of-sync epoch, commit rejection, missing welcome — the app fixes these without user intervention
- **Destructive automatic:** keystore corruption — requires user awareness because it wipes state
- **Never automatic:** decryption failure — the user must decide what to do (report, ignore)

The "requires rejoin" state is the last resort. It means the client cannot recover the room's MLS state — only a new welcome from a current member can restore access. The UI must explain this clearly so users know to ask a friend.

Boot-time recovery ensures that errors are caught before the user interacts with the room. If a room's state is unreadable, the user sees it flagged in the conversation list, not after clicking into it and getting a crash.

The core principle: **MLS errors should never crash the app.** Every error path has a UX. Every UX explains what happened. None leak plaintext.

---

## 8. Wave 5 — Integration

---

### V2-204 Message send/receive with MLS

**Size:** L
**Spec reference:** Client Spec §8.7 (Group lifecycle — message send/receive)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── crypto/
│           ├── message-encrypt.js       (encrypt outgoing)
│           └── message-decrypt.js       (decrypt incoming)
```

**Requirements:**

1. **Encrypt outgoing messages** — called from `outbox.processItem` (currently a stub):

   ```js
   export async function encryptMessage(roomId, payload, cc) {
     // payload: { message_id, plaintext, created_at, reply_to, content_type }
     
     // Encapsulate the actual message content
     const messageContent = {
       text: payload.plaintext,
       reply_to: payload.reply_to ?? null,
       created_at: payload.created_at,
       content_type: payload.content_type ?? 'application'
     }
     
     const plaintextBytes = new TextEncoder().encode(JSON.stringify(messageContent))
     
     // MLS encrypt
     const ciphertext = await cc.encryptMessage(roomId, plaintextBytes)
     
     return ciphertext
   }
   ```

   The message content is JSON-serialized then MLS-encrypted. This lets us extend the payload (add fields) without changing the wire format — the server always sees opaque bytes.

2. **Decrypt incoming messages** — called when a message arrives via socket (`message.new`) or during initial fetch:

   ```js
   export async function decryptMessage(roomId, ciphertext, cc) {
     try {
       const plaintextBytes = await cc.decryptMessage(roomId, ciphertext)
       const content = JSON.parse(new TextDecoder().decode(plaintextBytes))
       return {
         text: content.text,
         reply_to: content.reply_to,
         created_at: content.created_at,
         content_type: content.content_type,
         decrypt_failed: false
       }
     } catch (err) {
       return {
         decrypt_failed: true,
         text: null,
         error: err.message
       }
     }
   }
   ```

3. **Update outbox processor** — replace the stub `encryptMessage` with the real one:

   ```js
   // In outbox/processor.js
   async function processItem(item) {
     const payload = JSON.parse(item.payload)
     
     const ciphertext = await encryptMessage(item.room_id, payload, cc)
     
     const response = await fetch(`/api/v1/rooms/${item.room_id}/messages`, {
       method: 'POST',
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Content-Type': 'application/json'
       },
       body: JSON.stringify({
         ciphertext: bytesToBase64(ciphertext),
         content_type: payload.content_type ?? 'application',
         client_id: crypto.getClientId()
       })
     })
     
     if (!response.ok) throw new Error(`Send failed: ${response.status}`)
     
     const result = await response.json()
     msgStore.update(payload.message_id, {
       send_state: 'sent',
       seq: result.seq,
       epoch: result.epoch
     })
   }
   ```

4. **Update message thread to decrypt** — when messages arrive from server (initial fetch or socket), decrypt before adding to store:

   ```js
   // In message-thread.html client()
   async function addRawMessage(raw) {
     const decrypted = await decryptMessage(state.roomId, raw.ciphertext, cc)
     msgStore.append({
       id: raw.id,
       type: 'message',
       sender_id: raw.sender_user_id,
       created_at: raw.created_at,
       seq: raw.seq,
       epoch: raw.epoch,
       plaintext: decrypted.text,
       reply_to: decrypted.reply_to,
       decrypt_failed: decrypted.decrypt_failed,
       send_state: 'sent',
       content_type: raw.content_type
     })
   }
   ```

5. **Socket event handler** — `message.new` event:

   ```js
   socket.on('message.new', async (event) => {
     if (event.content_type === 'commit' || event.content_type === 'proposal') {
       // Process as MLS commit/proposal
       await processCommit(event.room_id, base64ToBytes(event.ciphertext), cc)
       return
     }
     
     // Regular message
     await addRawMessage(event)
   })
   ```

6. **Update message thread fetch** — initial fetch and pagination:

   ```js
   // On mount
   const raw = await fetch(`/api/v1/rooms/${state.roomId}/messages?limit=50`).then(r => r.json())
   for (const msg of raw.messages) {
     await addRawMessage(msg)
   }
   ```

7. **Decryption failure UI** — the `<message-bubble>` renders based on `decrypt_failed`:

   ```html
   <div class="bubble-body">
     <span hidden="{{ notDecryptFailed }}" class="decrypt-error">
       <ui-icon name="lock-slash" size="sm"></ui-icon>
       Unable to decrypt this message
     </span>
     <span hidden="{{ decryptFailed }}">{{ text }}</span>
   </div>
   ```

8. **Own message echo** — when our own message is echoed via socket (`message.new` from our own client_id), skip if we already have it:

   ```js
   socket.on('message.new', async (event) => {
     if (msgStore.get(event.id)) {
       // Already have it — update send_state if it was 'sending'
       msgStore.update(event.id, { send_state: 'sent', seq: event.seq, epoch: event.epoch })
       return
     }
     // Otherwise process as normal
   })
   ```

9. **Read receipts prep** — the decrypted message has `created_at` (from the plaintext content, not the server's timestamp). Use the plaintext's timestamp for display to prevent server timestamp manipulation:

   ```js
   displayTime = decrypted.created_at || raw.created_at
   ```

   The server's `created_at` is used for ordering (msg seq), the plaintext's for user-visible timestamps.

10. **Composer update** — remove Phase F's stub send. Wire to `sendMessage`:

    ```js
    refs('sendBtn').addEventListener('click', async () => {
      const text = refs('input').value.trim()
      if (!text) return
      await sendMessage({ roomId: state.roomId, text, replyTo: state.replyToId })
    })
    ```

    Phase F's stub (with 300ms timeout) is deleted.

11. **Interplay with groups** — commit messages (`content_type: 'commit'`) are NOT added to `msgStore` as regular messages. They're processed as MLS state updates:

    ```js
    if (event.content_type === 'commit') {
      await processCommit(event.room_id, base64ToBytes(event.ciphertext), cc)
      // Don't add to msgStore
      return
    }
    ```

    The thread doesn't render commits. They're invisible group state changes.

12. **Message ordering with MLS** — messages have `(epoch, seq)`. Display ordering is by `seq` within `epoch`, and by `epoch` across. Since MLS maintains order (each message is encrypted under the group's current state), `seq` is monotonic per room.

    Timeline: `seq` ordering matches send order. Day separators use plaintext `created_at`.

13. **Message grouping** — Phase F's 5-minute grouping uses `created_at` from plaintext. Same logic applies.

14. **Encrypted attachments** — attachments (Phase J) will be encrypted separately, with a reference to the attachment ciphertext embedded in the message plaintext. Not in scope here.

15. **Reply decryption** — the `reply_to` field references a message ID that may be decrypted later. The reply preview component fetches the referenced message, decrypts, shows preview. If decryption fails, shows "[Reply to encrypted message]".

**Constraints:**

- Do not attempt decryption before group state is available. If `mls_rooms` has no row for the room, fetch welcome first.
- Do not add commits to the message store. They're handled separately.
- Do not trust the server's `created_at` for display timestamps. Use the plaintext timestamp.
- Do not log plaintext to console. Wrap debug logging.
- Do not decrypt the same message twice. Cache decrypted results.

**Acceptance criteria:**

1. Sending a message encrypts via MLS, POSTs ciphertext, waits for ack.
2. Other members receive the encrypted message via socket, decrypt, render plaintext.
3. Initial fetch decrypts all messages.
4. Pagination decrypts older messages.
5. Commits are processed but not rendered.
6. Decryption failures render "[Unable to decrypt]".
7. Own message echoes are deduplicated.
8. Reply references decrypt correctly.
9. Plaintext is never logged or sent to server.
10. Message timestamps come from plaintext, not server.
11. `/status` shows meaningful epoch/seq data.
12. Full round-trip: A sends, server stores, B fetches, B decrypts, B renders.

**Verification steps:**

```bash
pnpm test:batch mls --grep "message send receive"
# Two-client E2E test:
#   - A and B in room
#   - A sends message → B receives and displays plaintext
#   - B sends message → A receives and displays plaintext
#   - Reload both → messages persist decrypted
#   - Send while B offline → B sees on reconnect
#   - Corrupt one message → B shows unable to decrypt, others render fine
```

**Out of scope:**

- Attachments (Phase J)
- Editing (Phase I)
- Reactions (Phase I)
- Replies UI (Phase I — but reply decryption works)

**Notes for future readers:**

This is the task that turns Phase F's "message thread with fake send" into a real E2EE chat. The message thread, composer, and outbox all change to support real encryption. Every message goes through:
1. Plaintext → encrypt via MLS → ciphertext
2. Ciphertext → server → other clients
3. Ciphertext → decrypt via MLS → plaintext → render

The commits are a separate message type (`content_type: 'commit'`) that flows through the same `POST /rooms/:id/messages` endpoint but is handled differently. The server treats all messages as opaque ciphertext; the client distinguishes commits from regular messages by the server-provided `content_type` field.

The plaintext timestamp is important for anti-manipulation. The server could theoretically alter a message's `created_at` to reorder it. By embedding `created_at` inside the MLS-encrypted content, the server can't tamper with it. The client trusts the plaintext timestamp for display; the server timestamp is only used for cursor-based pagination (`seq`).

The decryption cache is important for performance. Once a message is decrypted, the plaintext is stored in `msgStore`. On reload, we re-fetch raw messages and re-decrypt. This is fine — the crypto operations are fast (milliseconds per message) and re-decrypting 50 messages takes under 100ms.

The interplay between local optimistic messages and server echoes needs care. When A sends a message:
1. A adds to msgStore with id `m_local_xyz` and send_state `sending`
2. A's outbox encrypts and POSTs
3. Server stores with id `m_server_abc` (server-assigned)
4. Server echoes to all members including A via socket
5. A receives the echo with id `m_server_abc`
6. A must reconcile: the local message `m_local_xyz` corresponds to server message `m_server_abc`

**Solution:** before enqueueing, generate the message ID locally. Send it to the server as part of the POST body (server accepts client-provided IDs). Then the echo has the same ID, and `msgStore.update(m_local_xyz, ...)` matches.

If the server doesn't accept client-provided IDs, the outbox processor must:
1. POST with no ID
2. Server returns `{ id: m_server_abc, seq, epoch }`
3. Client: `msgStore.remove(m_local_xyz); msgStore.append({ id: m_server_abc, ... })` (with the same content)

This is more complex. The client-provided ID approach is simpler and should be preferred. If the server doesn't support it, document the workaround.

---

## 9. Phase acceptance criteria

The phase is complete when:

1. All 11 tasks have merged and passed their individual acceptance criteria.
2. `client-verification.md` has a Phase H section documenting:
   - CoreCrypto version and initialization pattern
   - The MLS ciphersuite used (1)
   - The RMK GroupInfo extension type
   - Key package counts (20 target, 5 low water)
   - Outbox retry policy (5 attempts, exponential backoff)
3. End-to-end test passes:
   - Two Playwright contexts (A and B)
   - A creates a room, adds B, sends messages
   - B receives welcome, joins, receives messages, sends messages
   - A receives B's messages
   - A adds C, C joins, all three exchange messages
   - A leaves, B and C see A's removal (or pending removal)
   - Room metadata is encrypted on server, decrypted on all clients
4. Error recovery tests pass:
   - Out-of-sync epoch recovery
   - Missing welcome recovery
   - Keystore corruption handling
   - Decryption failure rendering
5. Outbox tests pass:
   - Offline queue and drain
   - Retry with backoff
   - Permanent failure after 5 attempts
   - Manual retry
6. All Playwright tests pass across mobile, tablet, desktop viewports.
7. `pnpm --filter @atoll/app build` succeeds for all six platforms.
8. `@axe-core/playwright` passes on all UI.
9. CoreCrypto WASM loads within 2 seconds on cold start across all platforms.
10. No plaintext leaks — verify via network inspection that only ciphertext goes to the server.
11. No crashes in any error path.
12. Screenshots of the app post-Phase H (real E2EE messages) in both themes.

---

## 10. What this unlocks

- **The app is now a real E2EE messenger.** Messages are encrypted end-to-end. The server never sees plaintext.
- **Phase I (Messaging features)** can begin. Editing, reactions, replies, mentions, disappearing messages all build on top of MLS. Each feature's payload is embedded in the MLS-encrypted content.
- **Phase J (Attachments)** can begin. Attachments use C2SP chunked encryption with a per-attachment key, and the reference (file ID + key) is embedded in the MLS-encrypted message.
- **Phase K (Comms)** can begin. Call signaling uses a separate ephemeral ECDH (V2-30), but the call metadata is exchanged via MLS messages or the session envelope.
- **Phase L (Settings)** can begin. Settings that affect encryption (e.g., disappearing timer) read/write encrypted room metadata.
- **Phase M (Notifications)** can begin. Push notifications reference room IDs but never message content.
- **Phase P (Platform)** can begin the native integrations. Native biometrics gating protects the device secret; native secure storage strengthens the keystore.

Without Phase H, every subsequent phase would build on plaintext messages — which would require re-encrypting everything later. Doing MLS first means every downstream feature starts from a correct foundation.

---

## 11. Deferred from this phase

- **Per-message forward secrecy** — MLS already provides this within epochs. Bot message forward secrecy (weaker, epoch-level) is a v2 concern.
- **Post-compromise security** — MLS provides this via epoch transitions. Automatic epoch rotation on a schedule is a v1.1 feature (the protocol supports it; the client doesn't trigger it).
- **Multiple devices per user** — the client supports one device per user per app install. Multi-device (same account on phone + laptop) works because each device has its own client_id and its own key packages. But the UX for managing multiple devices (showing "3 devices online") is a later phase.
- **Message history for new joiners** — per MLS, new members can't decrypt messages from before they joined. The server keeps encrypted history but it's not accessible to them. This is inherent to MLS, not a limitation.
- **Encrypted backups of MLS state** — losing the device loses MLS state. Users must be re-added to rooms after a device loss. Encrypted backups are a v1.1 feature.
- **Cross-platform state sync** — if user A has the app on phone and laptop, both devices have separate MLS state (separate client_ids). This works but isn't synchronized — each device has its own keystore. True state sync is a v2+ concern.
- **Attachment encryption** — Phase J.
- **Room list ordering by MLS state** — no change; ordering is by user preference.
- **CSP finalization** — Phase Q. Phase H requires `wasm-unsafe-eval` but the full CSP configuration lands later.

---

**End of Phase H.**

---

## Ready for Phase I?

Say "yes" and I'll write `09-phase-i-messaging-features.md`. This is the biggest feature phase: message editing, edit history, context menu, reactions, replies, mentions, disappearing messages, sending states, grouping, new-messages divider, read receipts, typing indicators, markdown rendering, link previews, voice messages, transcription, TTS, emoji picker, bundled stickers, and the removal of Phase F's stubs. Roughly 20 tasks. When Phase I is done, the chat surface is feature-complete for v1 except for attachments and calls.

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-94 renamed V2-204; two-phase commit; KT leaf_hash.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- V2-94 is renamed V2-204 throughout this document (Phase L's settings-shell V2-94 is unchanged).
- Two-phase MLS commit is implemented in `crypto-plugin.js`: prepare → POST → merge on 2xx; on 409
  clear the pending commit, process the winner, and retry. Tests assert both paths and endpoint order.
- Level 3 plugins at canonical positions 24–32 are registered: call, session, p2p, push,
  notificationRouter, kt, security, blocked, settings. The extensions plugin (position 33) lands in Phase N.
- `kt-plugin.js` uses the server-computed `leaf_hash` comparison, SHA-256(0x00 || leaf) for leaves and
  0x01-prefixed hashes for internal nodes, plus Ed25519 snapshot signature verification.
- `security-plugin.js` derives stable safety numbers and emits identity-change events;
  `SAFETY_NUMBER_MODE` controls the UX.
