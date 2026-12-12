# Atoll Chat client conformance work list

Tracked gap list for the v1 client, derived from `docs/specs/client-spec-v3.md` (authoritative
system view) plus eight phase audits of the 17 task documents in `docs/plan/`.

Status legend: **D** done vs spec · **P** partial · **S** scaffold/stub · **M** missing.

Counts are approximate (137 ID checks; some IDs appear in more than one phase).

Framework: Coralite 1.6.1 (the spec text still says 1.5.0 in places; 1.6.1 is the pinned version).

## Progress log

| Date | Change |
|---|---|
| 2026-12-07 | Storage foundation: migrations 0001–0011 + transactional runner (#453), domain test batches (#454), OPFS web SQLite driver with a real-browser test (#455), schema-derived repositories + Tauri/Capacitor drivers + session bootstrap (#456), `blocked_users` persisted through the repository layer (#457). |
| 2026-12-07 | Native packaging (Phase P base) merged: Tauri 2 shell, Capacitor 7 config, Trapeze-managed deep links/icons, native CI matrix (PR #442 and follow-ups #450–#452). |
| 2026-12-07 | Engine/signaling: signaling envelope crypto (#477), MLS-only sends (#479), outbox reliability (#480), identity public key (#481), call key-exchange state (#482), RMK derivation + metadata (#483), socket reconnect tracking (#484), capabilities consumption (#485), RMK stored at room creation (#486), atomic room merge (#487), call key exchange wired (#488), CoreCrypto feasibility test (#490) and CoreCrypto engine wrapper (#491). |
| 2026-12-08 | MLS + multi-user: CoreCrypto is the browser MLS engine (#494), with a persistent keystore and serialized transactions (#508); key packages and welcome polling at boot and periodically (#495, #511); session signaling encrypted end to end (#497–#501); safety-number verification UI (#503); KT inclusion verification (#473); two-user join E2E (#509); RMK delivered from history (#510); privacy screen (#504); emergency wipe (#471); blocked-sender filtering (#505). |
| 2026-12-09 | Settings persistence over encrypted preferences (#533); media pipeline V2-79 (#534); composer media processing, preview and quality override V2-84 (#535, #537, #538); inline attachment rendering and server-backed thumbnails V2-83 (#536, #557); P2P primitives, sealed signaling, transfer session and plugin wiring V2-86 (#539–#542); i18n infrastructure V2-05 (#543); curation room-scoping V2-205–208 (#544); Web Push transport (#545); deep-link routing, lifecycle and native URL consumption V2-02d/e (#546–#548); native SQLite driver selection V2-02c (#549); WebAuthn biometrics V2-51 (#550). |
| 2026-12-10 | Axe audits for shell/auth/chat/settings/media/documents/links/calls plus contrast fixes V2-137/138 (#551, #561); web deploy pipeline V2-60 (#552); release playbook V2-203 (#553); tag-driven release orchestrator V2-61 (#554); multi-attachment messages (#555); attachment manifest inside MLS payloads V2-81 (#556); extension authoring guide V2-43 (#558); reachable incoming calls and peer-mesh connection (#559, #560); global minimized call PiP (#562); curation detail-view room scope (#563); Media & Storage settings with transcode quality (#564). |
| 2026-12-10 | i18n completed: every template string routed through the catalogs, French catalog at 100% (brand name excepted), locale switcher with document lang/dir sync, RTL-ready logical CSS (#566–#585, #590). P2P flow completed end to end: offer buffer with accept/decline, recipient UI, multi-recipient send, oversized-file picker, picker E2E (#586–#589, #591). Axe coverage extended to overlays, join, settings modals and the live admin console, with landmark/contrast fixes (#592, #595–#597). Ownership transfer and edit history are real components now (design mocks removed) and new components must be registered in `coralite.config.js` (#598, #599). Primitive-vs-component rule documented; `ui-progress` added with two consumers (#600, #601). Calls/Read Aloud settings, real speech synthesis, room nickname titles and persistent room ordering (#602–#606). Sync no longer calls the API without a token and member lookup errors stay visible (#593, #594). |

**Status note (2026-12-10):** the phase table and gap lists below still reflect the 2026-12-08 audit. Most P0 sections have since moved to done or partial (plaintext path, secrets at rest, decrypted attachment persistence, safety screens, identity verification, signaling encryption, destructive account flows, C2SP manifest), along with large parts of P1 (settings persistence, media pipeline, composer, P2P transfer, i18n infrastructure, notifications, calls, foundational plugins) and P2 (curation room scope, axe audits). See the progress log for the merged PRs. A full re-audit is still needed to move individual IDs; treat the tables below as the 2026-12-08 baseline.

**Status note (2026-12-08):** the phase table above predates this work. Since then: V2-10 is done; V2-128 (KT proofs), V2-129 (safety numbers), V2-202 (emergency wipe), V2-53 (privacy screen, web) and V2-88 (CoreCrypto engine) have moved to implemented/partial; V2-135/V2-136 are partially done (RMK storage, metadata encryption, history delivery); V2-72 sends and receives encrypted session signals. Multi-user MLS works end to end (13/13 E2E).

Open follow-up discovered during the storage port: the 0001–0011 schema has no home for
extension `ctx.storage` data (the legacy store had `ext_storage`). Decide whether it maps onto
`user_preferences` with the `ext:` prefix or needs its own table in a later migration.

## Phase summary

| Phase | Area | D | P | S | M | Headline |
|---|---|---|---|---|---|---|
| C–D | Foundation / infra | 2 | 17 | 2 | 2 | Plugins exist, SQLite storage foundation landed; contexts, floating and primitives largely absent |
| E–F | Auth gate / chat core | 0 | 16 | 2 | 3 | Real auth flows; chat core missing pagination, room order, avatar upload |
| H–I | MLS / messaging | 0 | 13 | 7 | 9 | Crypto library works but the app never creates an MLS group; most messaging features are absent |
| J | Attachments / curation | 0 | 7 | 4 | 2 | Framing and upload plumbing exist; media pipeline, P2P, blob lifecycle absent |
| K | Comms | 0 | 9 | 0 | 2 | Real WebRTC peer manager; no production caller; signaling unencrypted; CallKit absent |
| L–M–N | Settings / notifications / extensions | 0 | 7 | 6 | 4 | Settings do not persist; Phase M effectively absent; authoring guide absent |
| O–P | Security / native | 0 | 6 | 5 | 5 | Wipe and privacy screen landed; web device linking works with manual entry; KT/safety/blocking are scaffolds |
| Q | Build / release | 0 | 2 | 3 | 1 | Builds run in CI; nothing deploys, signs or releases |

The only requirement judged fully implemented is **V2-69 TURN credentials** (core contract; TTL-based
refresh still missing).

**Update (2026-12-07): V2-10 migrations is now done** — the eleven migrations, runner, driver
contract and repository layer are on `main` (feature repositories are added per port as the task
allows). The C–D row above reflects that.

---

## P0 - Trust boundary (the app currently makes promises it does not keep)

### P0-1. Close the plaintext message path
**Audit (2026-12-10): closed for the send path.** `chat.send` refuses to send without an MLS group and receive renders `[Unable to decrypt]`; CoreCrypto is the engine and welcomes/commits are processed. Remaining: typed MLS errors, recovery and `requires_rejoin` polish.
- **IDs:** V2-88, V2-90, V2-91, V2-92, V2-93, V2-204
- **State:** No MLS group is created at room creation, so `chat.send` falls back to
  `btoa(plaintext)` (`packages/app/src/plugins/chat-plugin.js:178`). Receive falls back to
  raw/base64 instead of "[Unable to decrypt]". Incoming commits are not processed
  (`content_type` ignored). No typed MLS errors, recovery, `requires_rejoin`, or leave cleanup.
- **Done when:** room creation creates a group, sends are MLS-only, commits/welcomes are processed,
  decrypt failures render an error state, and a two-client E2E asserts ciphertext-on-the-wire.

### P0-2. Encrypt secrets and storage at rest
**Audit (2026-12-10): done on web.** The session token lives in encrypted IndexedDB (E2E asserts no Web Storage), SQLite opens with the device key and the MLS keystore is encrypted. Native keychain/keyring backends remain.
- **IDs:** V2-02b, V2-02b-native, V2-88 (keystore)
- **State:** Session token in `localStorage`, read by ~15 modules; secure-storage cache in plaintext
  `sessionStorage`; `storage.open()` never receives an encryption key; MLS state and messages sit in
  plaintext IndexedDB.
- **Done when:** web uses IndexedDB + SubtleCrypto, mobile keychain/keystore, desktop keyring;
  no token in web storage; database opened with the device key.

### P0-3. Stop persisting decrypted attachments
**Audit (2026-12-10): done.** Decrypted bytes live in the in-memory refcounted blob cache; object URLs are revoked on eviction and nothing plaintext is written to disk.
- **IDs:** V2-85 (and V2-81/V2-82)
- **State:** Decrypted bytes are written to OPFS (`chat-plugin.js:470,494`); no LRU/refcounted blob
  cache, no revocation on unmount or room switch.
- **Done when:** an in-memory refcounted cache owns blob URLs and nothing plaintext touches disk.

### P0-4. Make the safety-critical screens real
**Audit (2026-12-10): done on web.** Emergency wipe, privacy screen and persisted blocks (filtering messages, reactions, notifications) are implemented. Native privacy screen and P2P filtering remain.
- **IDs:** V2-202, V2-202-native, V2-53, V2-130
- **State:** Emergency wipe screen is static, unreachable, and has no `executeWipe`; privacy screen
  absent on all platforms; blocked users are an in-memory set enforced nowhere.
- **Done when:** wipe performs full local wipe + redirect (with confirmation and triggers);
  privacy screen blurs on background; blocks persist and filter messages, reactions, typing,
  notifications, members and P2P.

### P0-2b. Verify identities instead of pretending
**Audit (2026-12-10): done/partial.** KT inclusion proofs are verified and cached, and safety numbers are shown and verifiable. The full two-party construction and QR/mode UX remain.
- **IDs:** V2-128, V2-129
- **State:** KT has only hashing primitives (no inclusion proof, cache, badge, UI; server
  `verifySnapshot` always false). Safety numbers hash one key once into 18 digits, with no display,
  QR, or mode handling; the `SAFETY_NUMBER_MODE` UX is absent.
- **Done when:** `GET /kt/user/:id` proofs are verified and cached with honest auditor display;
  safety numbers use the full two-party construction and are shown/verifiable.

### P0-5. Encrypt call and session signaling
**Audit (2026-12-10): done.** Call key exchange, session signaling (RMK key + Ed25519 signature) and P2P signaling (RMK key + Ed25519 signature) are implemented and unit tested.
- **IDs:** V2-62, V2-72
- **State:** Plain base64 JSON for calls; sessions post `{payload, signature}` while the server
  expects `{sender_client_id, target_client_id?, envelope}` and listen on the wrong channel name.
- **Done when:** X25519 call-key distribution and AES-GCM envelopes are implemented with key
  rotation, and sessions use the RMK-derived key with client-side signature verification.

### P0-6. Fix destructive account flows
**Audit (2026-12-10): partially fixed.** Recovery-code regeneration now calls the real server endpoint (`POST /users/me/recovery-codes/regenerate`, which invalidates the old set transactionally). Password change is blocked on missing server infrastructure: per spec §3.3 it rotates the identity key and KT leaf, but there is no identity-rotation endpoint, KT leaf update or MLS credential re-issue. An OPAQUE-only change would leave devices with mismatched identity keys, so the client stub stays until that design lands (design: `docs/identity-rotation.md`).
- **IDs:** V2-95 (password, recovery codes)
- **State:** Password change rotates a key locally and never calls the server (also calls a
  nonexistent `security.recordIdentity`); recovery-code regeneration invents local codes.
- **Done when:** both call the real server endpoints, revoke sessions, and clear secure storage.

### P0-7. Attachment manifest and C2SP correctness
**Audit (2026-12-10): done.** C2SP key/nonce derivation matches the spec with test vectors, and the attachment manifest now crosses the MLS payload (server id, key, sizes).
- **IDs:** V2-80, V2-81
- **State:** The HKDF context is not the C2SP spec's (`'c2sp-v1'` info, purpose/room unbound), the
  nonce counter overwrites instead of XOR, and attachment metadata is never included in the MLS
  payload, so recipients can never download.
- **Done when:** key/nonce derivation matches the reference format with test vectors, and the
  manifest (`file_id`, thumbnail, size, content type) crosses the wire.

---

## P1 - Core function incomplete

### P1-1. Messaging features
- **IDs:** V2-105, V2-106, V2-107, V2-108, V2-109, V2-110, V2-112, V2-113, V2-114, V2-115,
  V2-116, V2-117, V2-118, V2-119, V2-120, V2-121, V2-122, V2-123
- **State:** Markdown, mentions, typing, emoji picker, voice messages, stickers: M. Context menu,
  sending states, divider, edit history: S. Edits/replies/reactions/read receipts/link previews: P.
- **Done when:** each feature is wired to the plugin data layer with behavioral tests.

### P1-2. Media and P2P
- **IDs:** V2-79, V2-83, V2-84, V2-86, V2-87
- **State:** Media pipeline M (no dependencies installed); rendering/composer S; P2P `send` returns
  `null`, no data channel, picker is an unused static mock.

### P1-3. Outbox and key packages
- **IDs:** V2-89, V2-103, V2-104
- **State:** In-memory FIFO with no backoff/cap/ordering/retry UI; key packages have no
  replenishment loop and are never called by the app.

### P1-4. RMK and room metadata
- **IDs:** V2-135, V2-136
- **State:** M. Room names are sent to the server in plaintext.

### P1-5. Notifications (Phase M)
- **IDs:** V2-50a, V2-50b, V2-50c, V2-50d, V2-131, V2-200, V2-132
- **State:** token POST stub, no-op router, category map, unused inline-reply bridge. No push
  transports, banner host, SW registration, or action wiring.

### P1-6. Settings
- **IDs:** V2-94, V2-94b, V2-95, V2-96, V2-97
- **State:** Both settings and preferences are in-memory maps (nothing persists). 8 sections vs 11;
  Media/Transcription/Read Aloud unreachable; `setting-field` is dead code; Calls section absent.

### P1-7. i18n
- **IDs:** V2-05
- **State:** `t(key) => key`; every string is hardcoded English. Locale files, loader, formatter,
  `setLocale`, and subscription are absent.

### P1-8. Foundational plugins
- **IDs:** V2-02, V2-03, V2-04, V2-08, V2-09, V2-11, V2-36, V2-36a, V2-36b
- **State:** Migrations (V2-10) landed on 2026-12-07 (schema, runner, repos, drivers). Contexts
  (V2-09) M; reconnect tracker (V2-36a) M; floating controller S; storage/preferences/store/sync/
  capabilities/socket P.

### P1-9. Calls and sessions
- **IDs:** V2-62, V2-63, V2-64, V2-65, V2-66, V2-67, V2-68, V2-70, V2-71, V2-72
- **State (2026-12-10):** Incoming calls are routed from `call.started` with a ringtone,
  the in-call view connects the peer mesh (glare-free), and the minimized PiP is global.
  Still missing: CallKit/ConnectionService, a two-client call E2E, and video polish.

### P1-10. Native boundary
- **IDs:** V2-02c, V2-02d-native, V2-02e-native, V2-51-native, V2-54-native, V2-133, V2-134
- **State (2026-12-12):** Native SQLite driver selection, deep-link routing/consumption, lifecycle
  for web/Capacitor/Tauri and WebAuthn biometrics are implemented. Device linking now has the
  server relay, the new-device page, the approving-device UI and a two-context web E2E (manual
  link entry); QR scanning and native shells remain. Still missing: picker return values, native
  push registration and auth edge cases.

### P1-11. Primitives
- **IDs:** V2-15a, V2-15b, V2-15c, V2-15d
- **State:** 22 of the 27 spec'd primitives exist in `packages/ui/components` (`ui-progress`
  and `ui-input` landed with real consumers). Missing:
  `ui-context-menu`, `ui-profile`, `ui-sheet`, `ui-skeleton`,
  `ui-spinner`. No JSON schemas; axe audits now cover the main app surfaces but not the
  primitives themselves. `ui-icon` uses inline `style=""` contrary to the authoring rules.
- **Follow-up:** add the 6 missing primitives (each with real consumers, per `AGENTS.md`),
  then generate JSON schemas and primitive-level axe tests. The primitive-vs-component
  decision rule is now in `AGENTS.md`.

---

## P2 - Completeness

### Chat core and rooms
- **IDs:** V2-12, V2-13, V2-14, V2-16, V2-20, V2-44, V2-45, V2-46, V2-47a, V2-47b, V2-47c,
  V2-47d, V2-47e, V2-47f, V2-48a, V2-48b, V2-48c, V2-49, V2-124, V2-125
- Highlights: `list-page-control` M; room ordering M; room avatar upload M; nicknames S (saved but
  never read); ownership transfer mounts a dead mock in production; unauthenticated `/app` does not
  redirect to the auth gate; generated usernames are 3 words + 4 digits with no save-screen gating.

### Curation
- **IDs:** V2-205, V2-206, V2-207, V2-208
- Views read only local IndexedDB, ignore room scope, and do not consume the `curation-*` components.

### Cross-cutting UI
- **IDs:** V2-137, V2-138
- Empty states are inconsistent (no unified variant API); no axe audit exists anywhere despite every
  acceptance criterion requiring one.

---

## P3 - Build, release and documentation

- **V2-60** web deploy: no deploy workflow at all; only build + artifact.
- **V2-57 / V2-58** iOS/Android: unsigned simulator check and debug APK only; no signing,
  Fastlane, store upload, or version injection.
- **V2-59** desktop: unsigned bundles; no notarization/Authenticode; versions fixed at `0.0.0`.
- **V2-61** orchestrator: no release workflow, version scripts, or nightly.
- **V2-203** release playbook: M.
- **V2-43** extension authoring guide: M (`packages/app/docs/` does not exist).
- macOS desktop and iOS jobs are intentionally manual now (`macos` input); Windows code-signing
  certificate remains the long-lead blocker.

---

## Cross-cutting debt

1. **Test depth.** No axe, no screenshots, many existence-only assertions. The spec's
   `packages/app/test-batches.js` manifest and `pnpm test:batch` do not exist. Add behavioral tests
   per work item above.
2. **Shared-component consolidation.** `@atoll/ui` design mocks are mounted as production routes
   (`room-transfer`, `chat-edit-history`) and the real chat UI is duplicated in `packages/app`,
   contradicting "the real app consumes shared components".
3. **Architectural deviations to ratify or rework** (record in an amendments round):
   IndexedDB instead of SQLite-WASM, `ts-mls` instead of Wire CoreCrypto, hand-rolled Sockudo client
   instead of pusher-js, 35 plugins instead of 34 (`lists`), `--color-*` token names vs the spec's
   `--*` names.
4. **Documentation drift.** `packages/design/INVENTORY.md` documents 75 components vs 87 present;
   `client00-phase-index.md` and spec §11.3 mark phases complete that are not.
5. **Silent stubs.** No TODO/FIXME markers exist despite dozens of stubs; consider a lint rule or
   an explicit `STUB` annotation convention.

## CoreCrypto migration notes (for the MLS engine swap)

Verified facts from the feasibility research; do not repeat it.

- Package: `@wireapp/core-crypto` **10.5.2** (GPL-3.0; the app is AGPL-3.0 - flagged for
  counsel). ESM-only, subpath exports `@wireapp/core-crypto/browser` and `/native`.
- WASM: `dist/browser/autogenerated/wasm-bindgen/index_bg.wasm` (7.5 MB) must be copied to a
  served path and passed to `initWasmModule(url)`. esbuild does not emit it. `initWasmModule`
  requires `window` to exist, so it is browser-only; tests can shim `globalThis.window`.
- Keystore: `Database.open(location, new DatabaseKey(bytes))` (SQLite over an IndexedDB VFS) or
  `Database.inMemory()` for tests. `CoreCrypto.new(database)`, then work inside
  `core.transaction(async (ctx) => ...)`.
- API names: `ctx.mlsInit(clientId, transport)`, `ctx.addCredential(Credential.basic(cipherSuite, clientId))`,
  `ctx.createConversation`, `ctx.generateKeyPackage`, `ctx.addClientsToConversation`,
  `ctx.processWelcomeMessage(new Welcome(bytes))`, `ctx.encryptMessage`, `ctx.decryptMessage`,
  `ctx.commitPendingProposals`, `ctx.wipeConversation`.
- `ClientId` = `new ClientId(new Uuid(...), new DeviceId(bigint), domain)`.
- Commits are **transport-driven**: implement `MlsTransport.sendCommitBundle` to POST and throw
  `MlsTransportError.MessageRejected` on 409. There is no public `mergePendingCommit` /
  `clearPendingCommit` in 10.5.2.
- Existing ts-mls group state cannot be imported; discard local MLS state (nothing shipped).
- CC11 discards 10.x browser keystores, so pin 10.5.2 deliberately.

## Deliberately deferred (not gaps)

- v1.1: search, starred items, admin UI, screen sharing, background blur, custom stickers,
  advanced curation filters, extension OAuth, passkeys, per-room theme UI.
- v2: bots, Kiko, capsules, operator console, publisher keys, whisper UI.
- Phase Q docs exclude native signing and store submission from v1 (the pipelines themselves are
  still in scope).
