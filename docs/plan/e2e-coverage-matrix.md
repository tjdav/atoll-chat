# E2E coverage matrix

Generated 2026-12-21 from the Playwright inventory (83 tests: 61 in the app
suite, 22 in the live E2E suite). Companion to the "E2E coverage review"
entry in `conformance-worklist.md`.

## Scope and method

- **In scope**: the app Playwright suite (`tests/*.spec.js`) and the live E2E
  suite (`tests/e2e/*.spec.js`).
- **Reference only**: unit tests (`tests/*.test.js`, 104 files / 517 cases),
  the Rust server suite (`server/tests`, 140+ binaries) and the design gallery
  (`packages/design/tests/screens.spec.js`).
- **Covered** means the behavior is asserted at the layer this matrix assigns
  to it. Critical rows (auth, E2EE, send/receive, recovery, account security)
  get an assertion-level check before they are marked done.
- A behavior may appear at two layers only when each asserts a different risk
  (UI state vs cross-process contract). Exact duplicates are listed in the
  redundancy report and removed.

## Layers

| Layer | Where | Infrastructure |
|---|---|---|
| `app` | `packages/app/tests/*.spec.js` | Static `dist`, mocked `/api/v1/*` |
| `live` | `packages/app/tests/e2e/*.spec.js` | Real Rust server + SQLite (+ optional Sockudo relay) |

## Tags and running rules

Suffix tags in the test title: `@<area>` is mandatory, plus any of:

- `@critical` - must never be skipped; the release gate subset, run in the web CI job with `pnpm test:smoke`.
- `@slow` - live/environment heavy.
- `@realtime` - needs `ATOLL_E2E_REALTIME=1` and the Sockudo relay.
- `@native` - needs a Capacitor/Tauri runtime.
- `@responsive` - asserts layout/touch/viewport behavior; runs on mobile,
  tablet and desktop. Untagged tests run on desktop only.

Areas: `@auth`, `@shell`, `@chat`, `@attachments`, `@calls`, `@sessions`,
`@curation`, `@settings`, `@security`, `@admin`, `@realtime`, `@a11y`.

## Matrix

### auth

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Login, registration, recovery OPAQUE flows | live | `flows.spec.js:5`, `flows.spec.js:34` | covered | Real crypto + server contract. |
| Session redirect / rejected-session gate | app | `app.spec.js:30`, `app.spec.js:36` | covered | |
| Login view (links, instance modal) | app | `app.spec.js:49` | covered | |
| Registration view (username modes, theme, reroll, invite prefill) | app | `app.spec.js:65` | covered | |
| Recovery view (mismatch) + recovery codes confirmation | app | `app.spec.js:81` | covered | |
| Pending generated username gate | app | `app.spec.js:2505` | covered | |
| Username-save and account-state pages | app | `app.spec.js:113`, `app.spec.js:154` | covered | Copy/clipboard, download file, tail confirmation, pending gate clear and start-over sign-out. |
| Passkey sign-in | - | - | gap | Deliberate: passkeys are a step-up, not a password replacement (E2EE key derivation). |

### shell

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Rail/surface layout | app | `app.spec.js:111` | covered | |
| Incompatible server version gate | app | `app.spec.js:420` | covered | |
| Boot hydration / owner rail | live | `extensions-live.spec.js:12` | covered | |
| Local storage (OPFS, keystore) | app | `storage-opfs.spec.js:6`, `keystore-persistence.spec.js:8` | covered | |

### chat

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Room create / send / slash / dismiss / clear | app | `app.spec.js:152` | covered | Compound - split in refactor. |
| Slash command state, theme cycle, leave | app | `app.spec.js:287` | duplicate | Overlaps `app.spec.js:152` on the palette; keep the command-specific assertions. |
| Markdown rendering (HTML stripped) | app | `app.spec.js:446` | covered | |
| Mentions pill + code spans | app | `app.spec.js:488` | covered | |
| Member list grouping + kick | app | `app.spec.js:532` | covered | Moderation live flow is a gap. |
| Room privacy + retention PATCH | app | `app.spec.js:592` | covered | |
| Room creation with members, default name, nudge | app | `app.spec.js:715` | covered | |
| Leave/delete confirmation | app | `app.spec.js:824` | covered | |
| Composer autogrow, per-room draft, mic | app | `app.spec.js:1028` | covered | |
| Message grouping + tombstones | app | `app.spec.js:1097` | covered | |
| Jump-to-latest FAB | app | `app.spec.js:1141` | covered | |
| Link preview card | app | `app.spec.js:1206` | covered | |
| Disappearing timer + banner | app | `app.spec.js:1309` | covered | Live timer sync is a gap. |
| Sticker send | app | `app.spec.js:1342` | covered | |
| Context menu actions | app | `app.spec.js:1366` | covered | |
| Reply quote/jump/deleted placeholder | app | `app.spec.js:1441` | covered | |
| Swipe-to-reply vs scroll | app | `app.spec.js:1473` | covered | `@responsive` (touch). |
| Pagination | app | `app.spec.js:1507` | covered | |
| Last room reopen | app | `app.spec.js:1539` | covered | |
| Conversation list preview / unread | app | `app.spec.js:1564` | covered | |
| Room rename -> encrypted metadata | app | `app.spec.js:1582` | covered | |
| Room mute indicator + persistence | app | `app.spec.js:1676` | covered | |
| Failed send retry/discard | app | `app.spec.js:1731` | covered | |
| 1:1 block toggle | app | `app.spec.js:1831` | covered | `@responsive` (branches on mobile). |
| Room reorder (keyboard) | app | `app.spec.js:2469` | covered | |
| Message send/sync/read-state | live | `flows.spec.js:116` | covered | Cross-process contract; mocked UI states stay in the app suite. |
| New-messages divider | live | `flows.spec.js:513` | covered | |
| Chat room + message + link index | live | `extensions-live.spec.js:44` | covered | Shares the link-indexing assertion with `app.spec.js:1765`. |
| Join deep link redeem | live | `extensions-live.spec.js:203` | duplicate | Mocked prefill lives in `app.spec.js:2159`; keep prefill mocked and redeem live. |
| MLS two-client round trip | live | `extensions-live.spec.js:233` | covered | |
| Member added by username + MLS messages | live | `extensions-live.spec.js:366` | covered | |
| Edit / delete / reactions over realtime | - | - | gap | Only mocked message actions exist. |
| Realtime message delivery (new message event) | - | - | gap | Only typing is covered over the relay. |

### attachments

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| C2SP upload + ranged download | live | `flows.spec.js:246` | covered | |
| Media pipeline before upload | live | `flows.spec.js:302` | covered | |
| Multi-attachment message | live | `flows.spec.js:401` | covered | |
| Video (mp4) through composer | live | `flows.spec.js:216` | covered | |
| Oversized upload -> P2P picker | live | `flows.spec.js:471` | covered | |
| Room avatar upload + reload | live | `flows.spec.js:168` | duplicate | Mocked list display in `app.spec.js:1616`; keep display mocked, upload live. |
| Voice message record/send | app | `app.spec.js:956` | covered | |

### calls

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| TURN credentials, join, signal, end | live | `flows.spec.js:427` | covered | |
| In-call controls, PiP, history | live | `extensions-live.spec.js:112` | duplicate | Same row as `app.spec.js:2046`; keep UI controls mocked, server session + TURN live. |
| Call/hangout UI start/end + persistent hangouts | app | `app.spec.js:2046` | duplicate | Compound - split. |
| Incoming call + accept/decline | - | - | gap | Mocked call lifecycle exists in unit tests only. |

### sessions

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Create/list/edit/leave hangouts | live | `extensions-live.spec.js:112` | covered | Shares the calls test; split in refactor. |
| Full view + strip | - | via the same test | covered | Folded into the calls test. |

### curation

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Rail switching media/documents/links + link indexing | app | `app.spec.js:1765` | duplicate | Indexing half is live in `extensions-live.spec.js:44`; keep rail switching mocked only. |
| Documents list/detail | - | - | gap | Mocked via gallery only. |
| Media grid/viewer | - | - | gap | Mocked via gallery only. |

### settings

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Dispatch, canonical routes, live settings, profile edit, extension settings | app | `app.spec.js:1907` | covered | Compound - split. |
| Account/security modals + chat room modals | app | `app.spec.js:2208` | duplicate | Compound; overlaps `app.spec.js:1907` and the room settings tests. Split and drop the room half (covered elsewhere). |
| Settings persist across reload | live | `extensions-live.spec.js:504` | covered | Different risk than dispatch; keep both. |
| Profile PATCH + capabilities probe | live | `extensions-live.spec.js:82` | covered | |

### bots

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Room bot grants, capability edits, surface visibility persistence | app | `bot-platform.spec.js:69` | covered | Mocked API; desktop/tablet/mobile axe audits. |
| Capsule surface catalog and generated UI mount | app | `bot-platform.spec.js:146` | covered | Mounts validated generated component with mocked manifest; desktop/tablet/mobile axe audits. |
| Bot inbox preferences opt-in/block behavior | app | `bot-platform.spec.js:227` | covered | Blocking clears and disables DM opt-in; desktop/tablet/mobile axe audits. |
| Operator console payload decrypt + encrypted response | app | `bot-operator-console.spec.js:18` | covered | Mocked queue APIs; verifies response envelope with bot key; desktop/tablet/mobile audit plus mobile list navigation. |
| Capsule builder match/compose/preview/dry-run UI/deploy | app | `bot-platform.spec.js:346` | covered | Mocked builder APIs; validates preview mount and deploy payload; desktop/tablet/mobile axe audits. |
| Bot asset slot upload/bind + room/session selectors | app | `bot-platform.spec.js:543` | covered | Mocked APIs; verifies upload ciphertext/key-wrap and bind payload; desktop/tablet/mobile axe audits. |
| Capsule slot surface docking + action bridge | app | `bot-platform.spec.js:708` | covered | Docks into chat header slot, sends command, hides from modal catalog; desktop/tablet/mobile axe audits. |
| Capsule rail/list/detail surface docking | app | `bot-platform.spec.js:830` | covered | Opens docked into native rail/list/detail shell regions via catalog, emits commands, closes via button/Escape; mobile/tablet/desktop axe audits. |
| Capsule overlay surface focus, Escape and floating drag behavior | app | `bot-platform.spec.js:1005` | covered | Modal/sheet/popover/floating dialog semantics, focus trap, Escape/focus restore, floating drag persistence across mobile/tablet/desktop; axe audits. |
| Capsule build/deploy/provision/grant/surface action/result | live | `bot-platform-live.spec.js:21` | covered | Real Rust server + SQLite, bobtail-engine and bot runtime (`ATOLL_E2E_BOTS=1`); verifies activated version, room grant, generated UI action and decrypted durable result. |
| `keyword-alert` CoreCrypto MLS grant → decrypt → reply → revoke | live | `bot-platform-live.spec.js:115` | covered | Browser UI build/approve with keyword/reply slots, `read_content` + `post_message` grant and MLS join, decrypted plain-text `replyTo` reply, non-exposure in ciphertext/sync, case-sensitive non-match and grant revoke. |

### security

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Screen lock after timeout | app | `app.spec.js:348` | covered | |
| Privacy screen on background | app | `app.spec.js:2447` | covered | |
| Device link code page + approval mints session | app | `app.spec.js:2514`, `app.spec.js:2532` | duplicate | Full two-context link is live in `flows.spec.js:563`; keep UI states mocked, link live. |
| Device link end-to-end | live | `flows.spec.js:563` | duplicate | |
| Safety number modal | live | `extensions-live.spec.js:339` | covered | |
| Passkey add/remove (mocked WebAuthn) | app | inside `app.spec.js:2208` | covered | Hidden in a compound test; split out. |
| Password change | - | - | gap | Mocked only. |
| Recovery codes regeneration | live | `account-security-live.spec.js:4` | covered | Closed 2026-12-21. |
| Account deletion | live | `account-security-live.spec.js:16` | covered | Closed 2026-12-21 with a throwaway account. |
| Blocked users | - | - | gap | Mocked only. |
| Device revoke | - | - | gap | Mocked only. |
| Emergency wipe | - | - | gap | Mocked only. |
| Push registration | - | - | blocked | Needs a native runtime (`@native`). |

### admin

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Owner boot, admin rail, live endpoints | live | `extensions-live.spec.js:12` | covered | |
| Non-admin guard/redirect | app | `app.spec.js:2195` | covered | Different risk (authorization UI); keep. |
| Admin axe | live | `axe-live.spec.js:14` | covered | |

### realtime

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| Boot connects socket to capabilities URL | app | `app.spec.js:389` | covered | Mocked connection only. |
| Typing indicators over the relay | live | `realtime-typing.spec.js:13` | covered | Opt-in (`@realtime`). |
| Message/reaction/call events over the relay | - | - | gap | |

### a11y

| Aspect | Layer | Tests | Status | Notes |
|---|---|---|---|---|
| 8 app surfaces | app | `axe.spec.js:15`-`303` | covered | |
| Admin surface | live | `axe-live.spec.js:14` | covered | Not covered by the app axe suite. |

## Redundancy report

Cross-layer overlaps (resolved by keeping each unique half):

| Behavior | Mocked | Live | Resolution |
|---|---|---|---|
| Join deep link | `app.spec.js:2159` | `extensions-live.spec.js:203` | prefill/UI mocked, redeem live |
| Calls/hangouts | `app.spec.js:2046` | `extensions-live.spec.js:112` | UI controls mocked, session + TURN live |
| Room avatar | `app.spec.js:1616` | `flows.spec.js:168` | list display mocked, upload/reload live |
| Links indexing | `app.spec.js:1765` | `extensions-live.spec.js:44` | rail switching mocked, indexing live |
| Device linking | `app.spec.js:2514`, `app.spec.js:2532` | `flows.spec.js:563` | UI states mocked, full link live |

Same-layer overlaps (merge/split in the domain PRs):

- `app.spec.js:152` vs `app.spec.js:287` - slash palette asserted twice.
- `app.spec.js:1907` vs `app.spec.js:2208` - settings dispatch asserted twice; the room half of `2208` duplicates the room settings tests.
- `app.spec.js:1616` and `flows.spec.js:168` both cover avatar.

## Gap list (prioritized)

Priority 1 - account security / data loss:
1. Password change (live).
2. Account deletion (live).
3. Recovery-code regeneration (live).
4. Passkey enrolment (live or virtual authenticator).
5. Device revoke (live).

Priority 2 - E2EE / messaging correctness:
6. Edit/delete/reactions over the realtime path.
7. Realtime new-message delivery.
8. Disappearing-message timer sync across clients.

Priority 3 - core flows:
9. Incoming call + accept/decline.
10. Moderation kick/promote live.
11. Blocked users live.
12. Curation documents/media live.

Priority 4 - polish:
13. Username-save and account-state dedicated tests.

## Refactor sequence

1. This matrix (docs only).
2. `@auth` - split compound auth tests, echo cleanup, `@responsive` tags.
3. `@chat` - split the compound specs, remove same-layer duplicates.
4. `@attachments`.
5. `@calls` + `@sessions`.
6. `@curation`.
7. `@settings` + `@security`.
8. `@admin` + `@realtime` + `@a11y`.
9. Enforcement script (`@area` tag + matrix membership) and a closing worklist entry.

Each domain PR: dedupe, split compound tests, add per-domain fixtures, tag, and close the priority gaps it owns (priority 1-2 during the `@security`/`@chat` passes).
