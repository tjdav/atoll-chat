# Amendment register — client rebuild

Authoritative patch list applied on top of the verbatim phase documents (`client01` … `client17`).
Each phase doc carries a pointer to this register. Where a phase doc and this register disagree,
**this register wins**. All tasks inherit `authoring-rules.md` and the component inventory at
`packages/design/INVENTORY.md`.

## 0. Global changes

- Coralite is pinned to **1.5.0**; `coralite-scripts` is removed. `coralite check` is the lint gate.
- Clean slate: `packages/app` is emptied and rebuilt; no retrofitting of the old 118-file `src/`.
- Shared components live in `@atoll/ui`; the real app consumes them.
- No bots in v1. Bots, capsules, Kiko, and the operator console are v2.
- Settings keys use `app:`; `_system:` is retired and `_`-prefixed keys are rejected by the server.
- Structured data never crosses HTML attributes: slots, primitive IDs, and `lists.bind` only.
- No inline event handlers, no inline `style=""`, no state mutation inside `observe()`.
- Getters take `({ state })`; styles are destructured `style: { '--x': ({ state }) => … }`.
- Floating surfaces share a positioning wrapper with their trigger.
- Shared CSS classes live in `packages/ui/styles/base.css`.
- Raw specification inputs under `docs/specs/` are local-only and gitignored; the agreed decisions
  are captured in this register, `authoring-rules.md`, and `server-coordination.md`.

## Amendment round 2026-12-17 (ratified deviations)

The rebuild shipped three deviations from the phase documents. They are ratified here rather than
reworked:

- **Realtime client.** The Sockudo client is hand-rolled in `packages/app/src/lib/realtime`
  (driven by `socket-plugin`) instead of vendoring `pusher-js`. It speaks the Sockudo protocol the
  server expects, keeps the plugin interface (`socket.on`, `subscribeUser`, `connect`, `state()`)
  and is covered by unit tests plus the live E2E. Rationale: the plugin needs a thin, testable
  surface and no framework-specific transport.
- **Plugin count.** 35 plugins are registered, not the planned 34. `lists` (the framework list
  binding used by every list surface) is a first-class plugin in `PLUGIN_ORDER`; V2-00g asserts
  the canonical order including it.
- **Design tokens.** `packages/ui/styles/tokens.css` keeps the `--color-*` token names instead of
  the bare `--*` names in the spec text. The prefix is part of the published UI package API and
  every component consumes it; renaming would churn all of `packages/ui` without a behavior
  change.

## A — Verification (`client01`)

- V2-V-01…17: re-validate every framework assumption against Coralite 1.5.0. Phase 0.1 already
  exercised `defineComponent`, slots, scoped CSS, `coralite check`, `mode:'testing'`, static
  `data-testid`, getter context, floating-surface anchoring, and `hidden` handling.
- Confirmed 1.5.0 findings: getters use `({ state })` (`CORALITE-E105`); parent → child attribute
  changes do not re-render the child; `data-testid` is stripped unless
  `CORALITE_PRESERVE_TESTID=true`; `<details open>` cannot be driven by state; `[hidden]` needs an
  explicit global rule.
- V2-V-17: verify `@atoll/extend` against 1.5.0 — its peerDependency is still `1.0.0-rc.5`.
  Any incompatibility is an SDK-team ask, not a local patch.

## B — Setup (`client02`)

- **V2-00b**: clean slate + `coralite.config.js` using `defineConfig` from `coralite`; canonical
  34-plugin order defined here; no singleton guards; no `coralite-scripts`.
- V2-00c: design tokens loaded from `packages/ui/styles/tokens.css` and `base.css`.
- V2-00d: test batches at mobile/tablet/desktop viewports.
- V2-00e: native test harness (Appium + tauri-driver + CI).
- **New V2-00g**: regression test asserting the exact 34-plugin registration order and the
  init/context split. Fails the build on any deviation.

## C — Foundation (`client03`)

- Primitive and composite names come from `packages/design/INVENTORY.md` (75 components as of
  Phase 0.9), not from prose descriptions in the old task bodies.
- Structured data via slots (`<ui-select>`, `<ui-profile-group>`), primitive IDs, and `lists.bind`.
- Style signature is destructured; no inline handlers or styles; no `version` import.

## D — Infrastructure (`client04`)

- **V2-69 (TURN credentials) moves here from Phase K**. It depends only on auth/platform/capabilities
  and unblocks Phase J P2P. Response shape: `{ urls: string[], username, credential, ttl }`.
- New **V2-51** (biometrics interface + web implementation) and **V2-54** (pickers interface + web
  implementation) join Level 1; native versions are V2-51-native / V2-54-native in Phase P.
- **V2-24 is deleted** (superseded).
- Nine plugins (auth, sync, preferences, chat, socket, outbox, push, deepLink, turn) create their API
  in context Phase 1; only `store` uses init.
- Auth derives the Ed25519 keypair from OPAQUE `exportKey` with HKDF info `identity-ed25519-v1`;
  secureStorage holds `derived:preferences_key`, `derived:display_name_key`,
  `derived:device_name_key`, `derived:identity_private_key`.
- One database per user (`atoll_${userId}`); `auth.onSessionChange` opens/closes it;
  "log out and clear" deletes the file.
- All migrations live in V2-10 (0001–0011), including `left_at`, `requires_rejoin`, `send_state`,
  `welcome_processed`, `room_secrets`, `local_messages`. No later `ALTER TABLE`.
- Capabilities: nested `websocket: { url, protocol, app_key, auth_endpoint }`, top-level
  `client_events_enabled`, auth path `/ws/auth`, channel prefixes hardcoded.
- Typing uses `socket.trigger()` with `client-` prefix; P2P signal uses
  `POST /api/v1/rooms/{id}/p2p/signal` and the `p2p.signal` user-channel event.

## E — Auth gate (`client05`)

- `register_finish` returns `session_token` + 8 `recovery_codes`; `recover_start` accepts
  `lookup_token` (optional) with `username_token` retained.
- Token and `lookup_token` are memory-only; derived keys are stored for cold boot.
- Password change rotates the identity keypair, therefore safety numbers and the KT leaf.

## F — Chat core (`client06`)

- Shell, conversation list, thread, and composer bodies are rewritten from the §4.2 living-spec
  components. Floating surfaces (attachment picker, hover bar, reactions, context menu) must be
  anchored to their trigger; see `authoring-rules.md`.
- No page script queries component internals.

## G — Wrappers (`client07`)

- Capacitor/Tauri wrappers built with Coralite 1.5.0 config only; no `coralite-scripts`.
- Deep links and safe-area insets follow `DESIGN.md`.

## H — MLS (`client08`)

- **V2-94 is renamed to V2-204** (MLS message send/receive). V2-94 in Phase L remains the settings
  shell task.
- Commit is two-phase: `commitPendingProposals` → POST → `mergePendingCommit` on 2xx; on 409 clear
  the pending commit, process the winner, retry.
- Use the server-computed `leaf_hash`; prepend `0x01` for internal nodes. Snapshot signature is present.

## I — Messaging features (`client09`)

- Read state: `POST /api/v1/users/me/read-state` with `{ room_id, last_read_message_id }`.
- Link preview and extension proxy use X25519 ECDH `{ ephemeral_pubkey, nonce, ciphertext }`,
  never RSA; `extension_proxy_key` is nullable.
- Edit history, reactions, replies, mentions, and disappearing messages use the §4.4 components.

## J — Attachments and curation (`client10`)

- **Curation views are v1 work**: V2-205 (media grid), V2-206 (documents + links lists),
  V2-207 (media viewer), V2-208 (document/link detail).
- V2-80: `padToBucket` throws `AttachmentTooLargeError` instead of clamping; returns
  `paddedSize`, `originalPlaintextSize`, `noncePrefix` (7 bytes), hex `fileId`, `encryptedSize`.
- V2-81: multipart form with padded `plaintext_size`, actual `encrypted_size`, base64url
  `nonce_prefix`; room-scoped endpoint.
- V2-82: `Range` header on `GET /attachments/{id}`.
- V2-84: preview label uses `originalPlaintextSize`; V2-87 picker triggers at the per-room clamped
  bucket ceiling (128 MiB default), not `effective_max_file_size_bytes`.
- `claimed_id` = 64 lowercase hex SHA-256 of the full blob including the 56-byte header.
- Validation rules 1–7 and the startup invariant are in `server-coordination.md`.
- V2-80/81/82 integration testing is `blocked-on-server-v3.0.6`; authoring proceeds now.
- v3.0.5 ciphertext-side padding remains an interim fallback and must be removed when v3.0.6 ships.

## K — Comms (`client11`)

- V2-69 is removed (moved to Phase D).
- V2-51 / V2-54 names here refer to the native implementations: V2-51-native, V2-54-native.
- TURN credentials use `urls` arrays; `JoinCallResponse.ice_servers` also uses `urls`.
- Session signal is verified client-side against the KT-verified `identity_pubkey` — the server does
  not verify the Ed25519 envelope signature.

## L — Settings (`client12`)

- V2-94 (settings shell) is unchanged by the Phase H rename.
- New **V2-94b**: `<setting-field>` dispatcher selecting the correct field renderer by setting type,
  with extension-provided fields via slots.
- All 33 settings keys use `app:`; extensions cannot write `app:` keys.
- Settings sub-modals are the §4.9 living-spec components.

## M — Notifications and offline (`client13`)

- Service-worker "mark as read" reads the session token from IndexedDB via
  `secure-storage-swi.js`.
- Android inline reply bridges to JS via the Capacitor `REPLY_FROM_NOTIFICATION` intent.

## N — Extensions (`client14`)

- No bots in v1. Bot-owned extension surfaces are deferred.
- Extension proxy uses X25519, not RSA; read nullable `extension_proxy_key`.
- `@atoll/extend` is consumed, not modified; verify peer dependency under V2-V-17.

## O — Security (`client15`)

- OPRF rewritten with RFC 9497 DSTs and correct `@noble/curves` API: `hashToCurve`,
  `Point.multiply`, `invert(scalar, ristretto255.CURVE.n)`. A test vector is required.
- Adjacent identity change rotates safety numbers and the KT leaf;
  `SAFETY_NUMBER_MODE` drives the UX.

## P — Native capabilities (`client16`)

- V2-51 → V2-51-native (biometrics); V2-54 → V2-54-native (pickers).
- Platform capabilities part 2 runs after wrappers; all six platforms ship simultaneously.

## Q — Build pipelines (`client17`)

- `"lint": "coralite check"`; no `coralite-scripts`.
- CSP additions: `media-src blob:`, `worker-src blob:`, `img-src https:`, S3 origin.
- `working-directory: packages/app` for all app workflows; `workflow_call:` on all build workflows.

## New task bodies

- **V2-00g** (S): Playwright regression test asserting the canonical 34-plugin order from V2-00b and
  the init/context split; zero singleton guards. Depends V2-00b. Acceptance: fails on reordering.
- **V2-51** (M): define platform-neutral `biometrics` interface (`available`, `enrol`, `verify`,
  `wipePIN`, `failureCount`) plus web implementation using WebAuthn where available and a graceful
  fallback; emits safety-number warnings on failure. Depends V2-00b, V2-10.
- **V2-54** (M): define platform-neutral `pickers` interface (`file`, `image`, `camera`, `contact`)
  plus web implementation with `<input type=file>` and `MediaDevices`; returns blobs, never paths.
  Depends V2-00b.
- **V2-94b** (S): `<setting-field>` dispatcher selecting `app:` setting field renderers by type;
  extension fields via slot; no structured data in attributes. Depends V2-94 (Phase L) and V2-00c.
- **V2-205** (L): media grid + `core.media` extension list surface; V2-206 (M): documents and links
  lists + `core.documents` / `core.links`; V2-207 (M): media viewer detail surface; V2-208 (S):
  document and link detail. All consume the §4.6 living-spec components and the shared blob cache.
- **V2-69** (S): TURN credentials service in Phase D, `POST /api/v1/calls/turn-credentials`,
  response `{ urls, username, credential, ttl }`; shared with calls and P2P.
- **V2-209** (M): server/instance selection. Add §4.1.7 entry screen and a Server / instance row in
  Settings; validate the entered host/domain, persist the chosen instance, switch to its per-instance
  database, and warn before leaving the current instance. Acceptance: entry-screen chooser and
  Settings row open the same modal; switching resets session state and re-fetches `/capabilities`;
  E2E covers selecting a second local instance. Source reference:
  `docs/design/stitch/mobile/4.1.7-instance-selection.png`.
