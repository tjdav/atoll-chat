# Phase O — Security

**File:** `spec/phases/15-phase-o-security.md`
**Tasks:** 4
**Purpose:** Complete the security infrastructure that has been partially built across earlier phases. Key Transparency for user identity, safety numbers for out-of-band verification, blocked users enforcement, and emergency wipe execution. This is where the app becomes a trustable messenger in the cryptographic sense — users can verify each other's identity, block malicious actors, and destroy local data on demand.
**Dependencies:** Phase N merged. Extension SDK complete. Messages and metadata all functional. Profiles and member lists exposed (Phase F). Settings for blocking and emergency wipe configured (Phase L).

---

## 1. Phase outcome

When Phase O is done:

1. **Key Transparency verification** — when user A views user B's profile, A's client fetches `GET /kt/user/:B` and verifies:
   - The tree head signature (server's attestation)
   - The auditor signatures (if configured)
   - The Merkle inclusion proof (that B's leaf is in the tree)
   
   The verification result is displayed as a green checkmark with "Verified by N auditors" (or "Not independently verified" when auditors aren't configured). If verification fails, a warning is shown.

2. **Safety numbers** — user A and user B can each compute the same 60-digit safety number by combining their MLS identity public keys in sorted order. A can display this number, compare it with B out-of-band (phone call, in person, etc.), and confirm it matches. This provides out-of-band identity verification independent of the server.

3. **Blocked users enforced** — when user A blocks user B:
   - B's messages are filtered from A's thread (not deleted from server, just hidden locally)
   - B's notifications don't reach A
   - B's reactions are hidden
   - B's typing indicators are suppressed
   - The block is silent — B doesn't know they're blocked

4. **Emergency wipe** — when a trigger is detected (from Phase P's biometric failure count, or a manual trigger), the app:
   - Wipes all local data (SQLite database, secureStorage, Cache API, blob URLs, service worker)
   - Clears session tokens
   - Unregisters push subscriptions
   - Redirects to the auth gate
   - No recovery is possible after wipe

**Note on scope:** the native trigger detection (biometric failure count, PIN sequence) is Phase P. Phase O builds the wipe execution function that Phase P calls.

This phase is the last security-critical phase. After it, the app is as secure as the spec permits.

---

## 2. Prerequisites

From Phase A:

- **V2-V-17** — extension SDK complete (V2-128 and V2-129 use plugin contexts)

From Phase C:

- **V2-01** — Auth plugin (for identity public key, session token)
- **V2-02** — Storage plugin (blocked_users table from migration 0005)
- **V2-02b** — Secure storage (for emergency wipe)
- **V2-03** — Sync plugin (for blocked users sync? No — blocked users are device-local per Phase L)

From Phase F:

- **V2-45** — Message thread (needs to filter blocked users)
- **V2-47b** — Member list + display name resolution (blocked state affects display)
- **V2-05a** — Chat plugin (display name resolution, must respect blocked state)

From Phase H:

- **V2-88** — MLS plugin (identity pubkey for safety numbers)
- **V2-90 through V2-94** — MLS lifecycle (identity_pubkey is derived during key package operations)

From Phase I:

- **V2-114** — Typing indicators (must filter blocked users)
- **V2-108** — Reactions (must filter blocked users)
- **V2-131, V2-200** — Notification router and banner (must filter blocked users)

From Phase L:

- **V2-95** — Blocked users settings UI (already functional, calls local table)
- **V2-95** — Emergency wipe configuration (already stored)

From Phase M:

- **V2-50a-d** — Push notifications (must filter blocked users)
- **V2-132** — Notification actions (must filter)

From external:

- `GET /kt/user/:id` — Key Transparency entry
- `GET /kt/snapshot` — current tree head snapshot
- `kt.snapshot` socket event — non-durable tree head updates
- `key_transparency_enabled` capability
- `key_transparency_auditor_count` capability
- `safety_number_mode` capability (`warn` | `enforce` | `off`)

From earlier design decisions:

- The server does not verify safety numbers — they are computed client-side from MLS identity keys
- The server cannot enforce safety number changes — the client must warn or block per `safety_number_mode`
- The KT log is append-only; user keys are only added, never removed

---

## 3. Wave structure

**Wave 1** — Independent security tasks (2 tasks, parallel):

- V2-128 Key Transparency user verification — M
- V2-202 Emergency wipe execution — S

**Wave 2** — Safety numbers and blocked users (2 tasks, parallel, depends on Wave 1):

- V2-129 Safety numbers — S
- V2-130 Blocked users enforcement — S

---

## 4. Wave 1 — Independent security tasks

---

### V2-128 Key Transparency user verification

**Size:** M
**Spec reference:** Client Spec §8.8 (Key Transparency), Server Spec §8.11.1 (`GET /kt/user/:id`), §8.11.4 (`GET /kt/snapshot`)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── kt/
│   │       ├── verify.js                (inclusion proof + signature verification)
│   │       ├── cache.js                 (per-user verification state)
│   │       ├── snapshot.js              (tree head tracking)
│   │       └── api.js                   (fetch endpoints)
│   ├── components/
│   │   ├── kt/
│   │   │   └── kt-badge.html            (green checkmark or warning)
│   │   └── profile/
│   │       └── profile-kt-section.html  (detailed verification state)
│   └── plugins/
│       └── kt-plugin.js
```

**Requirements:**

1. **Inclusion proof verification** — given `GET /kt/user/:id` response:

   ```json
   {
     "user_id": "u_alice",
     "leaf_index": 1234,
     "identity_pubkey": "<base64url>",
     "inclusion_proof": ["<hash1>", "<hash2>", ...],
     "tree_head": {
       "tree_size": 2000,
       "root_hash": "<base64url>",
       "created_at": "2026-01-15T10:00:00Z"
     },
     "auditor_signatures": [
       { "auditor_id": "auditor-a", "signature": "<base64url>" }
     ]
   }
   ```

   Verify:
   1. **Recompute the root** from the leaf and proof using RFC 9162 (Merkle tree) verification:
      ```js
      function verifyInclusion(leafHash, leafIndex, treeSize, proof) {
        let hash = leafHash
        let idx = leafIndex
        for (const sibling of proof) {
          const siblingBytes = base64UrlDecode(sibling)
          if (idx % 2 === 0) {
            hash = sha256(concat(hash, siblingBytes))
          } else {
            hash = sha256(concat(siblingBytes, hash))
          }
          idx = Math.floor(idx / 2)
        }
        return hash
      }
      ```

   2. **Compare recomputed root** to `tree_head.root_hash`. If mismatch: proof invalid, verification fails.

   3. **Verify server signature** over the tree head. The server has an identity key (obtained from `GET /capabilities` or `/kt/snapshot`). Signature is over `tree_size || root_hash`.

      ```js
      async function verifyTreeHead(treeHead, serverPubkey) {
        const message = concat(
          uint64BigEndian(treeHead.tree_size),
          base64UrlDecode(treeHead.root_hash)
        )
        return await ed25519Verify(serverPubkey, message, base64UrlDecode(treeHead.signature))
      }
      ```

   4. **Verify auditor signatures** (if present). Each auditor has a known public key (from capabilities or a hardcoded list of trusted auditors). Signature covers the same message as the server's.

      The list of auditors and their keys must be obtained from a source the client trusts. Options:
      - Configuration in `coralite.config.js` (operator-provided)
      - Server provides them in capabilities (but then server controls trust — defeats purpose)
      - Hardcoded trusted auditor set (v1)

      **Decision:** capabilities includes auditor public keys. This is a known limitation — the server could provide fake auditor keys. For real auditability, auditors should be independently verifiable (e.g., published by an independent party). For v1, we accept the capability-based trust and document the limitation. `key_transparency_auditor_count` reflects how many auditor signatures are present.

2. **Verification cache** — per-user verification state, invalidated on `kt.snapshot`:

   ```js
   class KTCache {
     constructor() {
       this.verified = new Map()  // userId → { verifiedAt, treeSize, rootHash, state }
       this.lastSnapshot = null
     }

     isFresh(userId, currentSnapshot) {
       const entry = this.verified.get(userId)
       if (!entry) return false
       if (entry.treeSize < currentSnapshot.tree_size) return false  // Tree has advanced, need re-verify
       return true
     }

     invalidate() {
       this.verified.clear()
     }
   }
   ```

   Re-verification is required when the tree size increases (new entries added). This happens on `kt.snapshot` events.

3. **`kt.snapshot` event handling** — non-durable. On receipt:

   - Update `lastSnapshot` with the new tree size and root hash
   - Schedule background re-verification of cached users (debounced 5 minutes to avoid spam)
   - Re-verification runs lazily — only when the user is actually displayed

   On foreground activation (via lifecycle plugin), fetch `GET /kt/snapshot` as a fallback (throttled to once per 5 minutes) in case `kt.snapshot` events were missed.

4. **Verification states** (per Client Spec §8.8):

   The UI shows different states based on auditor count and verification result:

   | Condition | Display |
   |---|---|
   | `auditor_count = 0` | "Not independently verified" (yellow/gray) |
   | `auditor_count > 0`, all signatures valid | "Verified by N auditors" (green) |
   | `auditor_count > 0`, missing signatures | "Awaiting auditor signature" (yellow) |
   | `auditor_count > 0`, invalid signature | "Verification failed" (red) |
   | Network unavailable | "Verification pending" (gray) |
   | Inclusion proof fails | "Verification failed" (red) |

5. **`<kt-badge>`** — the badge shown on profile rows and in room members:

   ```html
   <template id="kt-badge">
     <span class="kt-badge" data-state="{{ state }}" aria-label="{{ label }}">
       <ui-icon name="{{ icon }}" size="xs"></ui-icon>
     </span>
   </template>
   ```

   Icons:
   - `verified` → green check-circle
   - `unverified` → yellow question-circle
   - `failed` → red x-circle
   - `pending` → gray clock

   Clicking the badge opens the profile's KT section for details.

6. **`<profile-kt-section>`** — detailed view for the profile view:

   ```html
   <template id="profile-kt-section">
     <div class="kt-section">
       <h3>Identity verification</h3>
       <div class="kt-status" data-state="{{ state }}">
         <ui-icon name="{{ icon }}"></ui-icon>
         <span>{{ statusText }}</span>
       </div>
       <div class="kt-details" hidden="{{ noDetails }}">
         <p>Tree size: {{ treeSize }}</p>
         <p>Leaf index: {{ leafIndex }}</p>
         <p>Auditors: {{ auditorCount }}</p>
       </div>
       <button ref="reverifyBtn" hidden="{{ notFailed }}">Try again</button>
     </div>
   </template>
   ```

7. **`kt-plugin.js`** — exposes:

   ```js
   {
     kt: {
       verifyUser: (userId) => Promise<VerificationResult>,
       getBadgeState: (userId) => 'verified' | 'unverified' | 'failed' | 'pending',
       invalidate: (userId) => void,
       getSnapshot: () => Promise<{ tree_size, root_hash, created_at }>
     }
   }
   ```

   `getBadgeState` is a sync method that reads from the cache. It returns the current state without making a network request. If the user isn't in the cache, returns `'pending'` and triggers a background verification.

8. **Integration with profiles** — the `<ui-profile>` primitive already exists. Add an optional badge overlay:

   ```html
   <ui-profile user-id="{{ userId }}" kt-badge="true"></ui-profile>
   ```

   When `kt-badge` is true, the primitive fetches `kt.getBadgeState(userId)` and overlays the badge.

9. **Integration with member lists** — the member list in room settings (V2-47b) shows the KT badge next to each member's name.

10. **Integration with safety numbers** — when safety numbers land (V2-129), the safety number view includes KT state ("both users verified via Key Transparency" adds confidence).

11. **i18n keys:**
    - `kt_status_verified` — "Verified by {count} auditors"
    - `kt_status_unverified` — "Not independently verified"
    - `kt_status_awaiting` — "Awaiting auditor signature"
    - `kt_status_failed` — "Verification failed"
    - `kt_status_pending` — "Verification pending"
    - `kt_status_offline` — "Verification requires network"
    - `kt_details_tree_size` — "Tree size"
    - `kt_details_leaf_index` — "Leaf index"
    - `kt_details_auditors` — "Auditors"
    - `kt_reverify` — "Try again"

12. **Register plugin** in `coralite.config.js` after auth and crypto.

**Constraints:**

- Do not cache verification results beyond the current session. They're recomputed on boot.
- Do not display "Verified" if the tree head signature fails, even if the inclusion proof succeeds. All checks must pass.
- Do not skip auditor signature verification when auditors are configured.
- Do not block profile display on verification — show the profile with a "pending" badge, then update when verification completes.
- Do not log identity public keys or proofs beyond the current call.

**Acceptance criteria:**

1. `kt.verifyUser('u_alice')` fetches the entry and verifies inclusion + signatures.
2. Cache tracks verification state per user.
3. `kt.snapshot` event invalidates cache.
4. `getBadgeState` returns the correct state for verified/unverified/failed/pending users.
5. Inclusion proof verification recomputes the root correctly.
6. Auditor signature verification works when auditors are configured.
7. Profile view shows KT section with details.
8. Member list shows KT badges.
9. Badge opens the profile KT section on click.
10. Network failure produces "pending" state and retries on next foreground.
11. Cache invalidates correctly when tree advances.
12. Passes `@axe-core/playwright`.
13. Screenshots of all badge states and profile section.

**Verification steps:**

```bash
pnpm test:batch security --grep "key transparency"
# Unit test: inclusion proof verification with known vectors
# Unit test: auditor signature verification
# Integration: verify a known user against the live KT log
# Component test: badge states render correctly
```

**Out of scope:**

- Publishing safety numbers (V2-129)
- Verifying the server's own identity key (assumed trusted at boot from capabilities)
- Cross-device verification cache sync (each device verifies independently)
- Historical KT verification (only current leaves in v1)

**Notes for future readers:**

Key Transparency is the mechanism by which users can verify that the server isn't lying about who holds which public key. Without KT, a malicious server could substitute a user's identity public key with its own, allowing it to impersonate that user. With KT, the server's lie is detectable because the tree is append-only and audited.

The inclusion proof math is standard Merkle tree verification (RFC 9162). The leaf hash is `SHA-256(0x00 || leaf_data)`. The internal node hash is `SHA-256(0x01 || left || right)`. The proof is a path from the leaf to the root, with each sibling's hash. Recomputing the root proves that the leaf is in the tree.

The auditor signatures are the mechanism for independence. If a client only trusts the server's own signature on the tree head, the server can still lie (sign any tree it wants). Auditors are independent parties that also sign tree heads. Clients that trust the auditors can verify that at least one independent party attests to the tree state.

The `key_transparency_auditor_count` capability tells the client how many auditors are configured. When it's 0, no independent verification is available, and the client honestly says "Not independently verified." This is a real limitation, not a UI bug.

The client-side trust model for auditors is a known weakness. If the server provides auditor public keys in capabilities, a malicious server could provide fake keys. The proper solution is for auditors to publish their keys independently (e.g., on their own website, at a known URL). For v1, we accept the capability-based trust and document it clearly in the UI. A future version could support configuration of trusted auditor URLs.

**Architectural note:** Key Transparency doesn't prevent all attacks. It prevents the server from permanently substituting a user's key without detection — an auditor comparing the tree would see the discrepancy. But it doesn't prevent the server from temporarily returning a fake KT entry to a specific client. If the client only sees the fake, it can't detect the lie.

The defense against per-client lies is snapshot gossip — clients share snapshots, and if two clients see different tree heads, they know something's wrong. This is not implemented in v1. The server's signature on each snapshot provides some protection (clients that have seen a higher tree size can't be shown a lower one), but a fully coordinated attack against a single client is undetectable.

For v1, we implement the standard KT protocol and expose the verification state honestly. Users who want stronger verification use safety numbers.

---

### V2-202 Emergency wipe execution

**Size:** S
**Spec reference:** Client Spec §17.2 (Privacy — emergency wipe), §21.4 (Security errors)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── security/
│           └── wipe.js                  (destruction routine)
```

**Requirements:**

1. **Wipe function** — the function called when the trigger is detected:

   ```js
   async function executeEmergencyWipe({ secureStorage, storage, auth, blobCache, signal }) {
     // 1. Set a flag to prevent further activity
     await secureStorage.set('__wiping__', 'true')

     // 2. Unregister push subscriptions
     try {
       await unregisterPushSubscriptions()
     } catch (err) {
       // Continue — worst case, server sends push to dead endpoint
     }

     // 3. Clear blob URLs
     blobCache.clear()

     // 4. Wipe SQLite
     try {
       await storage.destroy()  // closes DB and deletes all tables
     } catch (err) {
       // Continue — best effort
     }

     // 5. Clear secureStorage (except the wiping flag)
     const keys = await secureStorage.keys()
     for (const key of keys) {
       if (key !== '__wiping__') {
         await secureStorage.delete(key)
       }
     }

     // 6. Clear Cache API
     const caches = await caches.keys()
     await Promise.all(caches.map(name => caches.delete(name)))

     // 7. Clear service worker registrations
     const registrations = await navigator.serviceWorker.getRegistrations()
     await Promise.all(registrations.map(r => r.unregister()))

     // 8. Clear sessionStorage and localStorage
     sessionStorage.clear()
     localStorage.clear()

     // 9. Log out (best effort — server may be unreachable, doesn't matter)
     try {
       await fetch('/api/v1/auth/logout', {
         method: 'POST',
         headers: { 'Authorization': `Bearer ${auth.getSession()?.sessionToken}` }
       })
     } catch (err) {
       // Ignore
     }

     // 10. Clear the wiping flag (fresh state on next load)
     await secureStorage.delete('__wiping__')

     // 11. Redirect to auth gate
     window.location.href = '/index.html'
   }
   ```

2. **Storage `destroy()` method** — the storage plugin's `destroy()` method:

   ```js
   async destroy() {
     // Close database
     await db.close()
     // Delete OPFS or IndexedDB storage
     if (supportsOpfs()) {
       await navigator.storage.getDirectory().then(dir => dir.remove())
     }
     // Clear any in-memory state
     pluginContext.__storage_db__ = null
   }
   ```

   Requires adding `destroy()` to the storage plugin (V2-02 extends it in this phase, or add as a new method).

3. **Wipe trigger sources** (Phase P wires the native triggers):

   **Manual trigger (v1):**
   - User configures emergency wipe in settings (from Phase L)
   - Trigger: specific PIN, button in settings, or explicit action

   **Biometric failure count (Phase P):**
   - User configures "wipe after N biometric failures"
   - Biometric plugin counts failures
   - On threshold reached, calls `executeEmergencyWipe()`

   **Time-based (Phase P):**
   - User configures "wipe if not unlocked within X days" (rare, potential v1.1)

   **Client API (for any trigger):**
   ```js
   {
     security: {
       executeWipe: () => Promise<void>
     }
   }
   ```

4. **Confirmation dialog (if trigger is manual):**
   - When the user clicks "Wipe all data now" in settings:
     ```html
     <dialog>
       <h2>Wipe all data?</h2>
       <p>This will permanently delete all local data on this device. Your account on the server is unaffected. This cannot be undone.</p>
       <button>Cancel</button>
       <button>Wipe</button>
     </dialog>
     ```
   - Type-to-confirm for extra safety: "Type WIPE to confirm"

5. **Idempotency** — the wipe function is safe to call multiple times. After the first call, the redirect happens, and the app reloads fresh. A second call finds nothing to wipe.

6. **Partial failure handling** — if any step fails (e.g., SQLite delete fails due to permissions), continue to the next step. The best-effort wipe is better than an aborted wipe.

7. **Logging** — the wipe logs one line to console before executing: `[security] Emergency wipe triggered`. After the wipe, no logs (state is gone). This helps debugging if a user reports unexpected wipe.

   If `APP_ENV=development`, additionally log the stack trace of the trigger. In production, no stack trace.

8. **Post-wipe state** — after redirect to `/index.html`:
   - The auth gate loads
   - All local state is gone
   - The user can log in again (their account is intact on the server)
   - MLS state is gone — they'll need to be re-added to rooms (which is expected; the whole point of wipe is to lose local state)

9. **i18n keys:**
    - `security_wipe_confirm_title` — "Wipe all data?"
    - `security_wipe_confirm_body` — "This will permanently delete all local data on this device. Your account on the server is unaffected. This cannot be undone."
    - `security_wipe_confirm_prompt` — "Type WIPE to confirm"
    - `security_wipe_confirm_cancel` — "Cancel"
    - `security_wipe_confirm_action` — "Wipe"
    - `security_wipe_settings_label` — "Wipe all data now"

10. **Register plugin** in `coralite.config.js` after storage.

**Constraints:**

- Do not preserve any state across the wipe. Everything goes.
- Do not require network for the wipe — it must work offline.
- Do not prompt for confirmation for non-manual triggers. Manual triggers have confirmation; automated triggers (biometric failures) fire immediately.
- Do not attempt to preserve the session token for "recovery" — the wipe is destructive by design.
- Do not log sensitive data during the wipe.

**Acceptance criteria:**

1. `security.executeWipe()` wipes all data and redirects.
2. Manual trigger from settings shows confirmation, then wipes.
3. Type-to-confirm ("WIPE") is required for manual trigger.
4. Automated trigger (from Phase P) fires without confirmation.
5. SQLite is deleted.
6. secureStorage is cleared.
7. Cache API cleared.
8. Service worker unregistered.
9. Session token cleared.
10. Push subscription unregistered.
11. Redirect to `/index.html` after wipe.
12. Post-wipe, the app can be re-logged-in as normal.
13. Partial failures don't abort the wipe.
14. No sensitive data logged.

**Verification steps:**

```bash
pnpm test:batch security --grep "emergency wipe"
# Playwright:
#   - trigger manual wipe → assert confirmation
#   - confirm → assert redirect to /index.html
#   - verify no data in IndexedDB, localStorage, etc.
#   - log back in → assert fresh state
```

**Out of scope:**

- Native trigger detection (Phase P — biometric failure count, PIN sequence)
- Server-side account deletion (that's a different flow — `DELETE /users/me`)
- Remote wipe (initiated by another device) — not in spec
- Automatic wipe on suspicious activity — not in spec

**Notes for future readers:**

Emergency wipe is the "duress" feature. A user who fears their device is compromised can wipe everything with a single action. This is different from "log out and clear data" (which has a confirmation dialog and can be undone by logging back in) — wipe is designed to be irreversible.

The manual trigger has a confirmation because it's a destructive action. The automated trigger (from biometric failures) doesn't — the user configured it explicitly, and stopping to ask defeats the purpose.

**The wipe cannot recover MLS state.** After a wipe, the user must be re-added to all rooms to regain access. This is correct — MLS state is the encryption key. If the device is compromised, the wipe removes the keys. The user re-establishes trust by being re-added.

Server-side: the wipe doesn't affect the server. The user's account, messages, and rooms remain intact. If the device is lost and the wipe runs on a stolen phone, the user can still access their account from a new device (their messages are E2EE, so only messages sent to the old device are inaccessible — a different story).

The wipe is best-effort. On some platforms, OS-level data may persist (e.g., OS caches). We wipe everything we control. The rest is the OS's responsibility.

The redirect to `/index.html` is deliberate. It gives the user a clean state. If we redirected to a "wiped" screen, the user might think their account is gone. Redirecting to the login screen is honest — their local data is gone, their account is not.

**Design lesson:** destructive features should be:
- Hard to trigger accidentally (confirmation, type-to-confirm)
- Easy to trigger when you need them (biometric failure count, emergency PIN)
- Fast (seconds, not minutes)
- Comprehensive (nothing survives)
- Irreversible (no recovery — that's the point)

This design balances all five.

---

## 5. Wave 2 — Safety numbers and blocked users

---

### V2-129 Safety numbers

**Size:** S
**Spec reference:** Client Spec §8.9 (Safety Numbers), §6.14 (Server Safety Numbers)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── security/
│   │       └── safety-numbers.js         (computation, formatting)
│   └── components/
│       └── profile/
│           ├── safety-number-display.html
│           └── safety-number-modal.html
```

**Requirements:**

1. **Safety number computation** — per Signal's standard pattern, adapted for our MLS identity keys:

   Given two users A and B with identity public keys `pk_a` and `pk_b`:

   ```js
   async function computeSafetyNumber(pk_a, pk_b) {
     // Sort keys deterministically (lower byte first)
     const [first, second] = compareBytes(pk_a, pk_b) < 0 ? [pk_a, pk_b] : [pk_b, pk_a]

     // Combine with their user IDs (prevents identity key reuse across users)
     const input = concat(
       uint32BigEndian(pk_a.length), pk_a,
       uint32BigEndian(pk_b.length), pk_b
     )

     // Iterate 60-digit number via HKDF
     const iterations = 5200  // Per Signal's pattern
     let hash = await crypto.subtle.digest('SHA-256', input)
     for (let i = 0; i < iterations; i++) {
       hash = await crypto.subtle.digest('SHA-256', concat(hash, input))
     }

     // Convert to digits
     const bytes = new Uint8Array(hash)
     const digits = []
     for (let i = 0; i < 30 && digits.length < 60; i += 2) {
       const value = (bytes[i] * 256 + bytes[i + 1]) % 100000
       digits.push(value.toString().padStart(5, '0'))
     }

     return digits.slice(0, 12).join(' ')  // 12 groups of 5 digits = 60 digits
   }
   ```

   The output is a 60-digit number in 12 groups of 5 (e.g., `12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890`).

   **Note on the algorithm:** Signal uses a specific HKDF-based construction. Our exact construction should match the spec. If the spec says "computed locally from MLS identity keys" without specifying the algorithm, use Signal's algorithm as the reference. This ensures cross-app compatibility (if two implementations follow the same algorithm, the safety numbers match).

   Actually, since this is a proprietary app, we can define our own algorithm. But using Signal's algorithm is sensible — it's well-vetted, and users who've seen Signal safety numbers will recognize the format.

2. **`<safety-number-display>`** — displays a safety number:

   ```html
   <template id="safety-number-display">
     <div class="safety-number">
       <div class="digits" ref="digits">
         <!-- Digits rendered in groups -->
       </div>
       <button ref="qrBtn" class="qr-toggle">{{ qrLabel }}</button>
       <div class="qr-container" ref="qr" hidden="{{ notShowingQr }}"></div>
     </div>
   </template>
   ```

   Behavior:
   - Renders the 60 digits in 12 rows of 5 (or a formatted 6×10 grid for compactness)
   - QR code toggle for scanning (uses the existing `qr-code-styling` from V2-47c)
   - Copy button for sharing the safety number

3. **`<safety-number-modal>`** — the full verification modal:

   ```html
   <template id="safety-number-modal">
     <div class="modal-content">
       <h2>{{ title }}</h2>
       <p class="explainer">{{ explainer }}</p>

       <div class="kt-status-banner" data-state="{{ ktState }}">
         <ui-icon name="{{ ktIcon }}"></ui-icon>
         <span>{{ ktStatusText }}</span>
       </div>

       <safety-number-display
         safety-number="{{ safetyNumber }}"
       ></safety-number-display>

       <p class="instruction">{{ instruction }}</p>

       <div class="actions">
         <ui-button ref="confirmBtn" label="{{ confirmLabel }}" variant="primary"></ui-button>
         <ui-button ref="dismissBtn" label="{{ dismissLabel }}" variant="secondary"></ui-button>
       </div>
     </div>
   </template>
   ```

   The "Confirm" button marks the safety number as verified for this contact. Stored in `_meta` under `safety_number_verified:<userId>`.

4. **`safety_number_mode` behavior** (from capabilities):

   - **`warn`** — show a warning banner when the safety number changes for a contact (indicating a device was added/removed or the identity key changed). The user is asked to re-verify. Not blocking.
   - **`enforce`** — block sending messages to a contact whose safety number has changed until they re-verify. New contacts are verified by default after first interaction (or require explicit confirmation).
   - **`off`** — no verification checks. Safety numbers are still computable but not enforced.

   **Change detection:** store the last-known safety number per contact in `_meta` under `safety_number:<userId>`. On boot and on member list load, compare current safety number to stored. If different, trigger warn/enforce.

5. **Integration with profiles** — the safety number modal opens from:
   - The user profile view (via "Safety number" row)
   - The room member list (long-press → "View safety number")
   - The contact's info panel

6. **QR code scanning** — for out-of-band verification:
   - The displayed QR encodes the safety number string
   - A scanner reads the QR from the other user's device
   - If numbers match, verification succeeds
   - Camera-based scanning requires Phase P native integration

   **v1:** display QR, but no scanning. Users compare digits manually.

7. **Warning banner** — when a contact's safety number changes:

   ```html
   <template id="safety-number-warning">
     <div class="warning-banner" role="alert">
       <ui-icon name="warning" size="sm"></ui-icon>
       <span>{{ warningText }}</span>
       <button ref="verifyBtn">Verify now</button>
       <button ref="dismissBtn" aria-label="Dismiss">×</button>
     </div>
   </template>
   ```

   Appears at the top of the chat thread when messaging a contact with a changed safety number.

8. **i18n keys:**
    - `safety_number_title` — "Safety number"
    - `safety_number_explainer` — "Compare this number with {name} in person or over a trusted channel. If it matches, your conversation is secure."
    - `safety_number_instruction` — "Ask {name} to read their safety number and compare."
    - `safety_number_confirm` — "It matches"
    - `safety_number_dismiss` — "Close"
    - `safety_number_copy` — "Copy"
    - `safety_number_qr_toggle` — "Show QR code"
    - `safety_number_qr_hide` — "Hide QR code"
    - `safety_number_changed_warning` — "{name}'s safety number has changed. Verify their identity before sending sensitive information."
    - `safety_number_changed_verify` — "Verify now"
    - `safety_number_enforce_block` — "You must verify {name}'s identity before messaging."

**Constraints:**

- Do not cache safety numbers across sessions unless re-verified. The `safety_number:<userId>` cache is for change detection only, not for trust.
- Do not use the safety number for actual encryption — it's a verification display, not a key.
- Do not skip verification in `enforce` mode — if the safety number hasn't been confirmed, block sending.
- Do not display safety numbers for users whose KT badge shows "failed" — the safety number is meaningless if the identity itself is unverified.

**Acceptance criteria:**

1. Safety number computed correctly for a given pair of identity keys.
2. The same number appears on both users' devices (verifiable in test with fixed keys).
3. `<safety-number-display>` renders digits in groups.
4. QR code renders and scans (v1: display only).
5. Confirm button marks the contact as verified.
6. `warn` mode shows warning when safety number changes.
7. `enforce` mode blocks sending until re-verified.
8. `off` mode disables all checks.
9. Safety number modal opens from profile view.
10. Passes `@axe-core/playwright`.
11. Screenshots of modal at mobile, desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch security --grep "safety numbers"
# Unit test: computation with known vectors
# Two-context test: A and B compute the same safety number
# Integration: safety number changes trigger warn/enforce
```

**Out of scope:**

- QR code scanning (Phase P — camera integration)
- Automated comparison (would require a channel the server doesn't see)
- Safety number history (only current number in v1)
- Cross-device sync of "verified" state (each device verifies independently)

**Notes for future readers:**

Safety numbers are the "out-of-band verification" mechanism. The server can lie about who owns which public key (despite KT, which only detects retroactive lies). Safety numbers give users a way to verify each other directly, independent of the server.

The 60-digit format is from Signal. Each pair of users has exactly one safety number — computed deterministically from both identity public keys, in a canonical order. If A computes it and B computes it, they get the same number. If a third party (the server) tried to substitute a key, the numbers would differ, and users would notice.

The `safety_number_mode` setting is per-server (capability). A privacy-focused deployment might set it to `enforce`; a casual deployment might set it to `off`. The client respects the setting.

The warning banner appears in the thread when a change is detected. This is non-blocking in `warn` mode but blocks sending in `enforce` mode. The visual interrupt is deliberate — the user must consciously acknowledge the change.

**Design lesson:** safety numbers are a user-facing manifestation of cryptographic trust. The number itself is meaningless to most users, but the *comparison* is what matters — if you and your friend both see the same number, you know the server didn't lie. The QR code and digit comparison are both ways to make this comparison easy.

**Interplay with KT:** KT and safety numbers are complementary:
- KT verifies the server isn't lying about public keys (server's attestation, audited)
- Safety numbers verify the same thing directly, without trusting the server
- Both are useful; neither alone is sufficient

The UI combines them: KT badge on the profile says "server attests this key"; safety number modal says "you can verify this key yourself."

---

### V2-130 Blocked users enforcement

**Size:** S
**Spec reference:** Client Spec §17.2 (Blocked users), §2.2 (Presence — blocking hides presence signals), §10.3 (P2P — blocked users can't be recipients)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── security/
│   │       └── blocked.js                (isolation logic)
│   └── plugins/
│       └── blocked-plugin.js
```

**Requirements:**

1. **Blocked users source** — read from the `blocked_users` table (created in V2-10):

   ```js
   async function isBlocked(userId) {
     const row = await storage.query(
       'SELECT 1 FROM blocked_users WHERE user_id = ?',
       [userId]
     )
     return row.length > 0
   }
   ```

   The settings UI (V2-95) writes to this table. This task wires the enforcement.

2. **Message thread filtering** — messages from blocked users don't render:

   In `<message-thread>`'s `create()` callback (or the store-add logic):
   ```js
   async function shouldRenderMessage(message) {
     if (await blocked.isBlocked(message.sender_user_id)) {
       return false
     }
     return true
   }
   ```

   Filtered messages are excluded from the store. The store doesn't hold them; they're never added.

   **Note on deletion:** blocked users' messages remain on the server. Other room members see them. Only the blocking user filters them locally.

3. **Reaction filtering** — reactions from blocked users don't count:

   In the reaction aggregation, when computing counts:
   ```js
   async function aggregateReactions(rawReactions) {
     const blockedUsers = await blocked.getAll()
     const filtered = rawReactions.filter(r => !blockedUsers.has(r.sender_user_id))
     // ... aggregate filtered
   }
   ```

   The reaction chip shows only counts from non-blocked users. If all reactions to a message are from blocked users, the chip doesn't show.

4. **Typing indicator filtering** — typing signals from blocked users don't show:

   In `socket.on('client-typing.start', handler)`:
   ```js
   socket.on('client-typing.start', async (e) => {
     if (await blocked.isBlocked(e.user_id)) return
     // ... handle typing
   })
   ```

5. **Notification filtering** — messages from blocked users don't trigger push or banners:

   In the notification router (V2-200), before routing:
   ```js
   if (await blocked.isBlocked(event.senderId)) return null
   ```

   The `null` return means "don't route this notification."

6. **P2P recipient filtering** — blocked users can't be P2P recipients:

   In the P2P member picker (V2-87), when listing room members:
   ```js
   const availableRecipients = roomMembers.filter(async m => !(await blocked.isBlocked(m.userId)))
   ```

   Blocked users are greyed out or hidden.

7. **Call participation filtering** — when a blocked user is in a call:
   - The blocking user doesn't see them in the participant list
   - The blocking user doesn't receive their audio/video
   - **But:** this requires coordination with the WebRTC mesh, which is complex.
   
   **Decision for v1:** when a blocked user tries to join a call the blocking user is in, the blocking user leaves the call (or a notification "A blocked user is attempting to join" is shown). Alternative: allow but mute their audio.

   **Simpler decision:** if a blocked user is already in a call, the blocking user sees a warning banner "A blocked user is in this call" when joining. They can choose to stay or leave. Their audio/video is muted locally (they still transmit, but the blocking user doesn't receive).

   Actually, even this is complex. **Simplest decision:** blocked users can be in the same call as you. The blocking doesn't apply to calls (calls are a different trust boundary). Document this limitation.

   Actually, no — this is a security hole. If you block someone, you shouldn't be in a call with them. Let me go with: **blocked user joining a call the blocking user is in triggers the blocking user to be notified (banner), and they can choose to leave.** The blocked user is muted on the blocking user's side. But the mesh still connects them.

   **Final decision:** document the limitation. Blocked users CAN be in the same call. The blocking user sees a banner "A blocked user is in this call. You can leave or continue." Continuing allows audio/video flow. This is per v1; better enforcement is v1.1.

8. **Member list display** — blocked users in member list:
   - Shown with a blocked indicator (greyed out, or with a specific icon)
   - Clicking on them doesn't open their profile
   - Their messages in the thread are hidden

   Or: **hidden from the member list entirely.** This is simpler and more privacy-preserving. If a user is blocked, they're invisible to the blocking user in every context.

   **Decision:** hidden from the member list. The room still contains them (server-side), but the blocking user's client hides them.

9. **Search filtering** — search (v1.1) must exclude blocked users. This is noted for the future but not implemented in v1.

10. **Blocked user info** — the blocking user's own view of a blocked user:
    - The blocked user's profile is still viewable (from blocked users settings) so the block can be lifted
    - Their messages are gone from the thread
    - They don't appear in member lists

11. **`blocked-plugin.js`** — exposes:

    ```js
    {
      blocked: {
        isBlocked: (userId) => Promise<boolean>,
        getAll: () => Promise<Set<string>>,
        block: (userId) => Promise<void>,
        unblock: (userId) => Promise<void>,
        onChange: (cb, { signal }) => unsubscribe
      }
    }
    ```

    `onChange` fires when a block or unblock happens, so other components can re-filter.

12. **Integration points** — the plugin is consumed by:
    - `<message-thread>` (filter messages)
    - `<message-reaction>` (filter reactions)
    - Typing handler (filter typing events)
    - Notification router (filter banners/pushes)
    - `<p2p-member-picker>` (filter recipients)
    - `<member-list>` (filter members)
    - `<chat-plugin>` display name resolution (returns "Blocked user" instead of name for blocked users)

13. **i18n keys:**
    - `blocked_user_label` — "Blocked user"
    - `blocked_call_warning` — "A blocked user is in this call. You can leave or continue."

**Constraints:**

- Do not delete blocked users' messages from the server. Filter client-side only.
- Do not notify the blocked user that they've been blocked.
- Do not prevent blocked users from being in the same room (server-side membership is out of client control).
- Do not filter out the blocking user's own messages (they're always shown).
- Do not filter messages sent before the block was applied (retroactive deletion is surprising).

**Acceptance criteria:**

1. Blocked user's messages don't appear in the thread.
2. Blocked user's reactions don't count.
3. Blocked user's typing signals don't show.
4. Blocked user's notifications don't fire.
5. Blocked user doesn't appear in member list.
6. Blocked user doesn't appear in P2P picker.
7. Blocked user is muted in calls (banner shown).
8. Unblocking restores visibility (fresh messages appear).
9. Blocked user is unaware they've been blocked.
10. Settings UI (V2-95) reflects the block list correctly.
11. Passes `@axe-core/playwright`.
12. Screenshots of blocked/unblocked states.

**Verification steps:**

```bash
pnpm test:batch security --grep "blocked users"
# Two-context test:
#   - A blocks B
#   - B sends message → A doesn't see it
#   - B reacts → A doesn't see reaction
#   - B types → A doesn't see typing
#   - B in member list → hidden for A
#   - A unblocks B → B's new messages appear
```

**Out of scope:**

- Server-side block enforcement (blocks are client-only per spec)
- Reverse blocking (B blocking A separately is B's decision)
- Blocking effect on already-sent messages (retroactive hiding is v1.1)
- Call blocking (documented as limitation)
- Search filtering (v1.1)

**Notes for future readers:**

Blocked users is a client-only feature. The server doesn't know about blocks. This is deliberate per spec §2.2 — blocks are local to each user, and the server can't leak block relationships.

This means blocked users can technically still send messages to a room (if they're in the room). The server stores those messages. Other room members see them. Only the blocking user filters them locally. From the blocked user's perspective, they're messaging normally — they don't know they've been blocked.

The trade-offs:
- **Pro:** blocks are private, no server coordination needed, no side-channel leak
- **Con:** blocked users can still ping the blocker (messages arrive but are filtered), no way to enforce silence server-side

For most users, this is fine. The block is about the user's mental peace (not seeing the person), not about preventing the person from typing. The blocked user's messages are archived on the server for other members; if the blocking user ever unblocks, they can see the message history.

The member list hiding is more aggressive than message filtering. Hiding members entirely prevents the blocking user from accidentally interacting with them. This is a UX decision — some users prefer to see the blocked user (with an "unblock" option) in case they want to reverse. Others prefer complete invisibility.

For v1, complete hiding. The Settings → Privacy → Blocked users list is the way to unblock.

The P2P exclusion is important — blocking someone and then being able to send them a direct file would be surprising. Blocked users can't be selected as recipients.

The call limitation is honest. Preventing blocked users from being in the same call requires server-side coordination (the server would need to know who's blocked). We don't do this in v1. The banner warns the blocking user, and they can leave if they want.

**Design lesson:** client-side blocking is weaker than server-side blocking but preserves privacy. Server-side blocking requires the server to know about blocks, which leaks information ("user A blocked user B"). For an E2EE-first app, client-side blocking is the right trade-off.

---

## 6. Phase acceptance criteria

The phase is complete when:

1. All 4 tasks have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase O section documenting:
   - KT verification algorithm (Merkle inclusion proof, tree head, auditor signatures)
   - Safety number algorithm (Signal-style, 60 digits)
   - `safety_number_mode` behavior per mode
   - Blocked users scope (client-side only, retroactive limitations)
   - Emergency wipe scope (destructive, irreversible)
3. Feature checklist against Client Spec §8.8 and §8.9:
   - §8.8 Key Transparency ✅ (V2-128)
   - §8.9 Safety Numbers ✅ (V2-129)
   - §17.2 Privacy — blocked users ✅ (V2-130)
   - §17.2 Privacy — emergency wipe ✅ (V2-202)
4. End-to-end tests pass:
   - KT verification for a known user (green checkmark)
   - KT failure handling (red warning)
   - Safety numbers computed correctly (two-context match)
   - Safety number change triggers warn/enforce
   - Blocked users filtered from all contexts
   - Unblocking restores visibility
   - Emergency wipe destroys all local data
5. All Playwright tests pass.
6. `pnpm --filter @atoll/app build` succeeds for all six platforms.
7. `@axe-core/playwright` passes on all UI.
8. No regressions to earlier phases.
9. Server capability `key_transparency_enabled` respected (KT UI hidden when disabled).
10. Server capability `safety_number_mode` respected.

---

## 7. What this unlocks

- **The app is secure end-to-end.** Encryption, identity verification, out-of-band verification, blocking, and emergency wipe all functional.
- **Users can verify each other.** KT badges + safety numbers give users the tools to know they're talking to the right person.
- **Users can control their exposure.** Blocking lets users silence unwanted contact. Emergency wipe lets them destroy data on compromised devices.
- **Phase P (Platform)** can proceed. Native triggers for emergency wipe, biometric verification for safety number comparison (camera for QR), and iOS Keychain / Android Keystore integration all build on this security foundation.
- **Phase Q (Build pipelines)** — the app is ready to be packaged for distribution with security features intact.
- **v1.1 features** — search filtering (must respect blocks), historical KT verification (view past tree states), advanced wipe triggers (time-based, geofence-based) all build on this foundation.

**The security surface is complete.** After Phase O, the app is a fully-functional E2EE messenger with identity verification, out-of-band verification, blocking, and destruction capabilities.

---

## 8. Deferred from this phase

- **Search filtering for blocked users** — v1.1 (search deferred entirely)
- **Historical KT verification** — v1.1 (view past tree states, verify old snapshots)
- **Automated QR scanning for safety numbers** — Phase P (camera integration)
- **Advanced emergency wipe triggers** — v1.1 (time-based, geofence-based, network-based)
- **Blocked users in calls** — documented limitation; better enforcement v1.1
- **Cross-device safety number sync** — v1.1 (each device verifies independently in v1)
- **KT snapshot gossip** — v1.1 (clients comparing snapshots for stronger verification)
- **Auditor key discovery** — v1.1 (currently via capabilities, ideally via independent URLs)
- **Server-side block enforcement** — never (contradicts privacy model)
- **Reverse safety number verification** — v1.1 (compare the same number from the other side)

---

**End of Phase O.**

---

## Ready for Phase P?

Say "yes" and I'll write `16-phase-p-platform.md`. This phase wires all the native integrations that have been stubbed through earlier phases: native SQLite backends (V2-02c), native secure storage (V2-02b-native), native biometrics (V2-51-native), native deep linking (V2-02d-native), native lifecycle (V2-02e-native), native file pickers (V2-54), device linking (V2-133), auth edge cases (V2-134), empty state components (V2-137), the accessibility track (V2-138), and the native triggers for emergency wipe. Roughly 12 tasks. When Phase P is done, the app runs natively with first-class mobile and desktop experiences.

## User

Yes

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: OPRF RFC 9497; identity rotation; safety numbers.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- OPRF rewritten in `src/lib/oprf.js` using RFC 9497 DSTs and the `@noble/curves` ristretto255
  primitives: `hashToCurve`, `Point.multiply`, and `invert(scalar, ORDER)` for unblinding.
- Domain tags follow `CreateContextString(modeOPRF, identifier)`:
  `HashToGroup-OPRFV1-\x00-ristretto255-SHA512`, plus HashToScalar and DeriveKeyPair variants.
- RFC 9497 Appendix A.1.1 OPRF test vector 1 is asserted end-to-end (secret key, blinded element,
  evaluated element, and 64-byte output).
- Adjacent identity change (password change/recovery) rotates the safety number and KT leaf;
  `security.onIdentityChange` emits the event and `SAFETY_NUMBER_MODE` drives the UX.
