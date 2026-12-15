# Atoll Chat client conformance work list

Tracked gap list for the v1 client, derived from `docs/specs/client-spec-v3.md` (authoritative
system view) plus eight phase audits of the 17 task documents in `docs/plan/`.

Status legend: **D** done vs spec · **P** partial · **S** scaffold/stub · **M** missing.

Counts are approximate (137 ID checks; some IDs appear in more than one phase).

Framework: Coralite 1.6.1 (the spec text still says 1.5.0 in places; 1.6.1 is the pinned version).

## Progress log

| Date | Change |
|---|---|
| 2026-12-15 | V2-138 chat action contrast: the own-message action buttons were translucent (35% black over the bubble), so axe could composite them over the light thread during a re-render and report white-on-#9f9f9f (2.64:1). They are now opaque with the equivalent color, making the contrast independent of the ancestor painted at scan time; the axe chat test went from ~50% failing to 8/8 passing under repeat-each. |
| 2026-12-15 | V2-62 call feed: the client now handles the server's `call.ended` room event (previously only `call.started`): it settles the history row, clears a lingering incoming ring and tears down this device's media if it was in the call. Event names are in `SOCKET_EVENTS`; a unit test covers the ended ring and an unrelated ended call. `CallTransport` and call-key signatures/rotation remain. |
| 2026-12-15 | V2-67 resizable PiP: the minimized call window has a top-left resize handle (it is anchored bottom-right, so dragging left/up grows it), clamped to 160-420px wide and 90-280px tall, tracked on the document so the gesture survives leaving the handle. The calls Playwright test drags the handle and asserts both dimensions grew; native PiP remains out of scope. |
| 2026-12-15 | V2-65 audio output: a tested `lib/calls/audio-output.js` picks the output device for the speaker state (default when on, another output when off, unchanged when only one exists) and applies it with `setSinkId` to every media element of the call view; the in-call speaker button re-routes after each toggle. The spec's earpiece/Bluetooth routing is owned by the native audio session (CallKit, blocked), so on web this is the only available mechanism. |
| 2026-12-15 | V2-114 two-client simulation: the chat unit test now runs a second plugin instance for Bob whose `sendTyping` trigger is delivered to Alice's room-channel handler, asserting her typing tracker adds and removes him. The realtime Playwright E2E remains blocked: the local Rust server exposes only `/ws/auth`, while the realtime relay is an external Sockudo service. |
| 2026-12-15 | V2-116 timer sync and open-time purge: the room's disappearing timer is now written into the encrypted room metadata (via the existing metadata update, which PATCHes the room) and mirrored into the local timer cache whenever metadata is decrypted, so other members see the banner and stamp `expires_at` on their sends; the local preference remains a fallback for rooms without an RMK and the server retention call stays only for the preview. Expired messages are also purged when a room opens, not just on the 60s timer. A unit test covers the open-time purge. |
| 2026-12-15 | V2-14 command cards: `/help`, `/commands`, `/status` and `/whoami` return card results (`contentType: 'card'` with grouped commands or label/value rows), local messages persist `content_type`/`card_data` (the columns already existed) and the thread renders them as a card. Public-event schemas only carry primitives, so the card crosses the `chat:post-local-message` event as JSON. The unit test covers the round-trip. |
| 2026-12-15 | V2-125 aliases: the composer's `@` mention popover now shows the room's per-member aliases instead of the server display name (falling back to it), matching the thread's sender labels and the members modal. |
| 2026-12-15 | V2-114: attempted the two-client realtime typing E2E. Both clients reach the same room, but the local Rust server has no realtime WebSocket (only `/ws/auth`; Sockudo is an external service in production), so typing events never cross. The test was dropped and the gap documented; the plugin event path remains covered by the chat unit test. |
| 2026-12-15 | V2-110/V2-113 read counts: a read-state write now publishes a non-durable `read.count` room event with the aggregate of members whose last read message is at or after the target in (epoch, seq) order (best effort - a publish failure never fails the write, and an integration test captures the event with a mock Sockudo). The chat plugin keeps the latest marker per room and exposes `readCount`/`onReadCount`; the thread shows the count on the newest own message it covers (hidden when the read-receipts setting is off) and re-renders when it changes. en + fr copy. |
| 2026-12-15 | V2-02 storage interface and lifecycle: the storage plugin now exposes spec §2.10's `open()`, `query(sql, params)`, `execute(sql, params)`, `meta` (get/set/delete/keys) and `repos()` bound to the authenticated user's database, on top of the existing `openSqlite`/`openCuration`/`close`/`remove`. It subscribes to `auth.onSessionChange`: the database opens on login and closes on logout (data kept), while clear-data keeps using the explicit `remove`. A failed open no longer poisons the per-user cache. A unit test covers the interface and the session close. |
| 2026-12-15 | V2-11 floating middleware: the controller now has `toggle` (same type + reference closes instead of stacking), a shared configuration surface (`offset`, `padding`, per-type `placements`, extra `middleware`) plus per-surface overrides, and arrow middleware that positions the arrow element and exposes the resolved side. Two unit tests cover the toggle cycle and the configured placement/arrow data. |
| 2026-12-15 | Coralite 1.7.0: the app now uses the framework's global store declared in `coralite.config.js` (the 1.6.1 release silently dropped the option during normalization). The legacy `storeActions` plugin is a thin adapter over it, so all existing consumers share one reactive source of truth, and `lib/store/actions.js`/`selectors.js` name the supported mutations and reads. Both `coralite` dependencies are `^1.7.0`; the full suite is green. |
| 2026-12-15 | V2-08 store foundation: the store plugin now declares its whole shape (user, composer edit/insert/reply, emoji/sticker selections, toast, local messages) and exposes `keys()`/`snapshot()`; `lib/store/actions.js` names every app-owned mutation, `lib/store/selectors.js` holds shared derived reads and `lib/store/persistence.js` is an opt-in restore/subscribe-and-persist helper with debounce. Four unit tests cover actions, selectors and persistence round-trips. Coralite 1.6.1 normalizes away the top-level `store` option, so the framework store cannot be used yet; persistence has no production key because rooms, preferences, read state and the session are already persisted by their owners. |
| 2026-12-15 | V2-36a reconnect tracker: a pure `createReconnectTracker` state machine (disconnected/connecting/connected/reconnecting) fires `onReconnect` only when a lost connection returns, not on the initial connect. The Sockudo client drives it, the socket plugin exposes `state()`, and five unit tests cover the acceptance criteria (initial connect silent, one reconnect signal, multiple listeners with unsubscribe, max attempts, state transitions). |
| 2026-12-15 | V2-03 device state: the sync transaction now applies `device_state` rows to the local `device_names` cache (upsert by device, removal on `deleted_at`), so the devices view can decrypt names synced from another device. The initial boot sync was already wired in `startRealtime`; the audit line now says so. The sync unit test covers an upserted and a deleted device row. |
| 2026-12-15 | V2-04 async writes: `preferences.set` and `preferences.delete` update the cache synchronously (validation still throws immediately) but return a promise resolving after the encrypted SQLite write and server mirror settle - `delete` resolves to whether the key existed. Extension preference facades propagate it. `get` stays synchronous by design. A unit test asserts the row exists when the promise resolves and is gone after `delete`. |
| 2026-12-15 | V2-03 device state: the sync transaction now applies `device_state` rows to the local `device_names` cache (upsert by device, removal on `deleted_at`), so the devices view can decrypt names synced from another device. The initial boot sync was already wired in `startRealtime`; the audit line now says so. The sync unit test covers an upserted and a deleted device row. |
| 2026-12-15 | V2-04 async writes: `preferences.set` and `preferences.delete` update the cache synchronously (validation still throws immediately) but return a promise resolving after the encrypted SQLite write and server mirror settle - `delete` resolves to whether the key existed. Extension preference facades propagate it. `get` stays synchronous by design. A unit test asserts the row exists when the promise resolves and is gone after `delete`. |
| 2026-12-15 | V2-36b event constants: every socket event name now comes from one frozen `SOCKET_EVENTS` module (`lib/realtime/events.js`) instead of literals spread across the chat, call, session, p2p, preferences and socket plugins plus host services. Plugin client contexts import it at runtime (Coralite's serialization boundary forbids closing over a static import), and the p2p context became async with its tests updated. The hand-rolled Sockudo client remains a ratified deviation. |
| 2026-12-15 | P3 status refresh: the release orchestrator (V2-61), release playbook (V2-203) and extension authoring guide (V2-43) are marked done - the workflows and docs have existed on main since 2026-12-10 - and web deploy (V2-60) is described as manual-only rather than missing. iOS/Android/desktop signing (V2-57/58/59) remains blocked on certificates and store accounts. |
| 2026-12-15 | V2-27 auth gate in place: `/app` now shows a session-expired gate (title, explanation, sign-in action) over the shell when `/users/me` rejects the stored session (401/403), instead of leaving the shell open; an unreachable server still keeps the shell usable offline. The gate is a self-contained card because embedding the page-level login component anywhere on `/app` silently stops extension registration in this Coralite version. The Playwright test loads `/app` with a token and a rejected session and asserts the gate and its sign-in link. |
| 2026-12-14 | V2-118 preview timeout: the client preview budget is 10s, matching the server proxy's own 5s fetch/10s total budget; the old 3s value aborted previews the server was still producing. |
| 2026-12-14 | V2-118 preview gate race: the tap-to-load gate used the per-render abort signal, so a superseded render left a dead button in the DOM until it was replaced (the recurring proxy-test flake). It now uses the component lifetime signal and remembers revealed images across re-renders; the proxy test passes repeated runs. |
| 2026-12-14 | V2-68 call history: a new `GET /api/v1/rooms/{id}/calls` endpoint (member-only, newest first, OpenAPI + integration test) lets the calls history view merge a room's server history when its route is room-scoped; the call test binary also compiles again (missing AppState field). The live E2E reloads into the calls route and finds the row from the server.
| 2026-12-14 | V2-138 contrast: the chat message action buttons (reply, read aloud, retry, discard, edit history) now use solid high-contrast surfaces, with a dark overlay and white text on own bubbles. Axe had flagged them once the thread audit opened the emoji picker.
| 2026-12-14 | V2-15 bookkeeping: `ui-menu` is documented as the spec's `ui-context-menu`, and the primitive schema is recorded as the existing `extensions:vocab --json` output rather than a new artifact.
| 2026-12-14 | V2-138 axe batches: the chat audit now opens the per-message reactions picker, and a new session audit covers the create-session modal, the active session bar and the full session view (which now has a real `h1` title - axe caught the missing heading on mobile). The P2P picker is not reachable in the static suite.
| 2026-12-14 | V2-03 sync transaction + resync reconciliation: the delta is applied inside one SQLite transaction so a partial failure never advances the cursor, and after a full resync server-backed rooms missing from the refetched list are removed locally. The sync unit test asserts the removed room.
| 2026-12-14 | V2-96 storage summary: Media & Storage shows the local footprint (SQLite size from PRAGMA page_count × page_size, attachment bytes, decrypted blob cache) and can clear the cached media, backed by new `chat.storageUsage`/`chat.clearCache` APIs. Unit and settings Playwright tests cover both.
| 2026-12-14 | V2-05 auth/calls i18n: the login error, the recovery password-mismatch message (reusing the existing catalog key) and the PiP "Call ended" label now come from the catalogs, with `i18n` passed into the three components that needed it.
| 2026-12-14 | V2-05 hangouts i18n: the session name fallback, You, Join/Joined, participant counts and Focus/Grid view labels in the hangouts views and the default session name move to shared `hangouts.*` catalog keys (en + fr).
| 2026-12-14 | V2-69 TURN refresh: a tested `turnCacheValid` helper keeps credentials until 90% of their TTL, and the call plugin force-refreshes them when a peer connection fails. Nothing is re-fetched on every call any more.
| 2026-12-14 | V2-47b room deletion events: the server publishes `room.deleted` on the room channel when the owner deletes a room or the last member leaves, and the chat plugin removes the room (cascading its messages) and notifies on receipt. The chat plugin unit test drives the socket handler; the server library tests and `openapi-check` stay green.
| 2026-12-14 | V2-138 axe coverage: the overlays audit now also checks the safety-number verification modal and the profile-edit overlay, reopening each surface since an overlay replaces the previous one.
| 2026-12-14 | V2-15d toast: `ui-toast` was rebuilt as a presentational primitive (message, info/success/error variant, localized dismiss label, dismiss event) and now confirms copying a message and copying a link, auto-hiding after 3s. en + fr keys; the Playwright tests cover show and dismiss on both surfaces.
| 2026-12-14 | V2-200 notifications off: the desktop-notifications setting was stored but never consumed. The notification router now suppresses banners and pushes while it is off (default on), and a unit test covers both app states.
| 2026-12-14 | V2-95 compact mode: the appearance setting was stored but never consumed. The chat room list now renders its rows with the compact density and updates live when the setting changes; the settings test creates a room after enabling it and asserts the row density.
| 2026-12-14 | V2-95 appearance at boot: the settings plugin applies the saved theme to the document as soon as it loads (and on change), instead of only when the settings surface is open; the chat test asserts the default is applied at boot.
| 2026-12-14 | V2-200/V2-95 message previews: the privacy setting was stored but never consumed. The chat plugin now blanks the notification body (sender kept) when previews are off, and room settings has a per-room override (`room:previews:<id>`). Unit tests cover the global off and the room override, and the room settings test covers checkbox persistence.
| 2026-12-14 | V2-11 floating autoUpdate: anchored surfaces now reposition on scroll and viewport resize through @floating-ui's autoUpdate (injectable and unit-tested with a fake document), in addition to the existing content-size observer; it stops on close.
| 2026-12-14 | V2-67 draggable PiP: the minimized-call window drags via a transform (independent of its containing block) and snaps to the nearest corner on release. The calls Playwright test drags it and asserts the transform.
| 2026-12-14 | V2-106 edit history: the modal labels the first archived version Original and appends the live text as Current (oldest → newest), and the axe suite opens and audits it after a real edit. en + fr keys.
| 2026-12-14 | V2-95 biometrics settings: Privacy shows the biometric-unlock status (unavailable/disabled/enabled) and an Enable/Disable action when a platform authenticator exists, closing the loop with the login screen's unlock button; the settings test asserts the unavailable state in headless Chromium.
| 2026-12-14 | V2-96 metadata stripping: the media pipeline takes a `stripMetadata` option (default on) and the chat upload passes the new setting, so Media & Storage can turn stripping off (with a warning). A pipeline unit test checks kept ID3 tags when disabled, and the settings test checks the warning.
| 2026-12-14 | V2-137 no-results variant: searching the room list with no matches shows the no-results empty state with the create action hidden (clearing the search restores "No chats yet"); the Playwright test covers both.
| 2026-12-14 | V2-96 Media & Storage defaults: the global section has auto-download toggles for photos, videos and documents, and `chat.autoDownload` now falls back to them when a room has no override (a per-room choice still wins). Unit and settings Playwright tests cover the fallback.
| 2026-12-14 | V2-02e heartbeat pause: session heartbeats are skipped while the app is backgrounded (no battery or data spend), and a tested `heartbeatOutcome` helper disconnects immediately on a not-a-participant answer (403/404/409) instead of waiting for three retries, so the rejoin UI appears promptly on resume.
| 2026-12-14 | V2-117 performance guard: a unit test renders a 30k-character markdown message under a generous 1.5s budget (normally ~10ms) to catch accidental quadratic work. Markdown is now D for the audited scope.
| 2026-12-14 | V2-117 link handoff: a tested `openExternal` bridge sends http(s) links to the Tauri opener plugin command, the Capacitor App plugin or `window.open` (in that order), rejecting other schemes; markdown links use it instead of only handling the web case. The markdown Playwright test stubs `window.open` and asserts the delegated click.
| 2026-12-14 | V2-97 sign-out row: the Sign Out section now has a plain sign-out (revokes the session, clears the token and secure storage, keeps local data, returns to the auth gate) next to the existing sign-out-and-clear action; the settings Playwright test follows it to the login view.
| 2026-12-14 | V2-137 empty states: the blocked-users modal renders the shared empty state instead of a bare paragraph, and the admin console shows the error variant with the failure text and a Retry action that re-runs the section fetch. The settings Playwright test adds and removes a blocked user through the modal.
| 2026-12-14 | V2-119 waveform scrubbing: the voice-message waveform is a focusable `role="slider"` (aria-valuenow tracks playback) where a click seeks to the tapped position and ArrowLeft/ArrowRight seek ±5%, seeking the audio element when one is playing.
| 2026-12-14 | V2-108 reaction pills: the aggregation carries the reacting sender ids, the pill is highlighted when the local user reacted and its title names the reactors (nickname → learned name → You/id). The no-session local sender 'you' counts as self so the highlight is consistent before auth resolves.
| 2026-12-14 | V2-105 edit guards: edits are refused for other people's messages or outside the capability's edit window, unchanged text creates no version, and the PATCH now carries MLS ciphertext (the plaintext was previously base64'd into the ciphertext field); without an MLS group the edit stays local. Escape cancels an edit/reply in the composer. Unit tests cover the guards and the no-plaintext path.
| 2026-12-14 | V2-112 pagination-aware divider: a tested `dividerWindowPosition` helper maps the first-unread index into the newest page; when the unread marker is older than the window the divider renders at the top of the window instead of disappearing.
| 2026-12-14 | V2-66 participant components: the in-call grid tiles are now `call-participant` (video slot, avatar fallback, name, mic status, speaking ring) and the self PiP is `call-self-view`, both registered app components; the in-call view keeps only layout and media ownership.
| 2026-12-14 | V2-66 focused speaker: in the focus layout the main tile follows the active speaker (slots re-distribute without a re-render), and pinning a filmstrip tile keeps it focused.
| 2026-12-14 | V2-66 focus view: a new `call-focus-view` component lays out one focused tile plus a horizontal filmstrip, and group calls toggle between grid and focus; clicking a filmstrip tile pins it. A tested `focusOrder` helper picks the focused peer and ignores stale pins.
| 2026-12-14 | V2-66 speaking detection: a tested `watchSpeaking` helper samples a remote stream's audio energy and reports threshold transitions; grid tiles ring while a participant speaks and the watcher stops with the render. No real media in the suite, so the analyser is faked.
| 2026-12-14 | V2-138 axe coverage: the curation audits now also open the media viewer (after adding an image) and the document detail (after adding a text file), so those batch surfaces are checked for violations too.
| 2026-12-14 | V2-04 preference size limit: `set` rejects a value whose sealed size (JSON + 28-byte IV/tag) exceeds `capabilities.preferences_max_encrypted_bytes` (default 128 KiB), before mutating memory or storage; the capability loads with the plugin context. Unit tests cover the default and a lowered server limit.
| 2026-12-14 | V2-04 live preferences: the preferences plugin subscribes to `preference.updated`, refetches the announced key (removing it on 404) and reloads, so another device's change reaches open subscribers without waiting for a sync; a unit test seeds a real encrypted row and drives the socket handler.
| 2026-12-14 | V2-04 preference sync: the encrypted preferences plugin mirrors every write to `PATCH /users/me/preferences/:key` (and deletes with DELETE), and the sync delta now upserts `user_preferences` rows then asks the preferences plugin to reload and notify live subscribers. Unit tests cover the mirrored request bodies, the delete, and a reload from another device's row. |
| 2026-12-07 | Storage foundation: migrations 0001–0011 + transactional runner (#453), domain test batches (#454), OPFS web SQLite driver with a real-browser test (#455), schema-derived repositories + Tauri/Capacitor drivers + session bootstrap (#456), `blocked_users` persisted through the repository layer (#457). |
| 2026-12-07 | Native packaging (Phase P base) merged: Tauri 2 shell, Capacitor 7 config, Trapeze-managed deep links/icons, native CI matrix (PR #442 and follow-ups #450–#452). |
| 2026-12-07 | Engine/signaling: signaling envelope crypto (#477), MLS-only sends (#479), outbox reliability (#480), identity public key (#481), call key-exchange state (#482), RMK derivation + metadata (#483), socket reconnect tracking (#484), capabilities consumption (#485), RMK stored at room creation (#486), atomic room merge (#487), call key exchange wired (#488), CoreCrypto feasibility test (#490) and CoreCrypto engine wrapper (#491). |
| 2026-12-08 | MLS + multi-user: CoreCrypto is the browser MLS engine (#494), with a persistent keystore and serialized transactions (#508); key packages and welcome polling at boot and periodically (#495, #511); session signaling encrypted end to end (#497–#501); safety-number verification UI (#503); KT inclusion verification (#473); two-user join E2E (#509); RMK delivered from history (#510); privacy screen (#504); emergency wipe (#471); blocked-sender filtering (#505). |
| 2026-12-09 | Settings persistence over encrypted preferences (#533); media pipeline V2-79 (#534); composer media processing, preview and quality override V2-84 (#535, #537, #538); inline attachment rendering and server-backed thumbnails V2-83 (#536, #557); P2P primitives, sealed signaling, transfer session and plugin wiring V2-86 (#539–#542); i18n infrastructure V2-05 (#543); curation room-scoping V2-205–208 (#544); Web Push transport (#545); deep-link routing, lifecycle and native URL consumption V2-02d/e (#546–#548); native SQLite driver selection V2-02c (#549); WebAuthn biometrics V2-51 (#550). |
| 2026-12-10 | Axe audits for shell/auth/chat/settings/media/documents/links/calls plus contrast fixes V2-137/138 (#551, #561); web deploy pipeline V2-60 (#552); release playbook V2-203 (#553); tag-driven release orchestrator V2-61 (#554); multi-attachment messages (#555); attachment manifest inside MLS payloads V2-81 (#556); extension authoring guide V2-43 (#558); reachable incoming calls and peer-mesh connection (#559, #560); global minimized call PiP (#562); curation detail-view room scope (#563); Media & Storage settings with transcode quality (#564). |
| 2026-12-10 | i18n completed: every template string routed through the catalogs, French catalog at 100% (brand name excepted), locale switcher with document lang/dir sync, RTL-ready logical CSS (#566–#585, #590). P2P flow completed end to end: offer buffer with accept/decline, recipient UI, multi-recipient send, oversized-file picker, picker E2E (#586–#589, #591). Axe coverage extended to overlays, join, settings modals and the live admin console, with landmark/contrast fixes (#592, #595–#597). Ownership transfer and edit history are real components now (design mocks removed) and new components must be registered in `coralite.config.js` (#598, #599). Primitive-vs-component rule documented; `ui-progress` added with two consumers (#600, #601). Calls/Read Aloud settings, real speech synthesis, room nickname titles and persistent room ordering (#602–#606). Sync no longer calls the API without a token and member lookup errors stay visible (#593, #594). |
| 2026-12-12 | Device linking completed end to end: approving-device UI, relay public key, device ID propagation, sealed-bundle retry, mocked relay test and two-context live E2E (#620). |
| 2026-12-12 | Full P1/P2 conformance re-audit: every P1/P2 group reclassified from code and tests. Notable moves: registration and pre/incoming call UI to D; media/P2P, outbox, key packages, RMK/metadata, notifications, settings, i18n, foundational plugins, calls/sessions, native boundary, primitives, chat core, curation and cross-cutting UI to P; contexts remains M. |
| 2026-12-12 | V2-117 Markdown rendering: snarkdown + DOMPurify `chat-message-body` component, wired into the message thread, with parser/fallback unit tests, XSS coverage and an axe-audited markdown message. |
| 2026-12-12 | V2-114 typing indicators: per-room tracker with 5s expiry, composer emitter with 4s debounce/3s idle stop, room-channel `client-typing.*` events, thread strip and conversation-row preview. Two-client realtime E2E remains blocked by the harness. |
| 2026-12-12 | V2-115 @mentions: `@` popover filtered from room members (code-span aware), keyboard selection, mention spans carried in the MLS message envelope, a `mentions` cache column (migration 0014), and pill rendering with self-mention emphasis. |
| 2026-12-12 | V2-122 emoji picker: `chat-emoji-picker` wrapper around emoji-picker-element with locally served emoji data (no CDN), opened as a floating `picker` from the composer and per-message reaction actions. Axe-audited while open. |
| 2026-12-12 | V2-119 voice messages: MediaRecorder wrapper with live peak sampling, hold/tap/slide-to-cancel gestures, preview with discard/send, attachment upload and a waveform player in the thread. Voice metadata travels in the MLS envelope and is cached in migration 0015. |
| 2026-12-12 | V2-118 link previews: sender-side fetch through the encrypted server proxy (HKDF context matching the server), OG/title parsing, card rendering in the thread, domain fallback, envelope + migration 0016 persistence, and a repaired curation helper. |
| 2026-12-12 | V2-116 disappearing messages enforced: the room timer is stored per room and stamped into new sends, expiry travels in the MLS envelope, a 60s local task deletes whole rows, and the thread shows a timer badge, a session-dismissible banner and an expired-reply placeholder. |
| 2026-12-12 | V2-112 new-messages divider: read state positions the divider, the thread scrolls to it on mount, and scrolling past or reaching the bottom clears it and posts read state. Also fixed a thread render race where an older render could append duplicate messages. |
| 2026-12-12 | V2-110 sending states: sending/sent/failed indicators in the thread footer, failed sends marked in storage, and retry/discard actions wired to the outbox (retry disabled while in flight to avoid a discard race). |
| 2026-12-12 | V2-123 bundled stickers: SVG default pack + manifest loader, sticker tab in the emoji picker, sticker messages in the envelope (options-object refactor) cached in migration 0017, and thread rendering with pop entrance, reduced-motion support and alt text. The floating controller now repositions surfaces when async content resizes. |
| 2026-12-12 | V2-107 message context menu: generic `ui-menu` primitive, right-click/long-press/overflow triggers, and actions (copy, reply, react, edit, unsend, delete for me, read aloud, show original) with sender/age permissions. Adds unsend and delete-for-me chat APIs, a `--color-danger-text` token for menu contrast, and an rtl-ignore escape hatch for pointer coordinates. |
| 2026-12-12 | V2-44 conversation list indicators: per-room unread/mention summary from read state, a trailing unread/mention badge, last-message preview with typing fallback, and live refresh on new messages. Fixed a render loop caused by notifying room listeners from read-state writes. |
| 2026-12-12 | V2-208 curation detail views: document detail previews cached image/video/audio/PDF/text bytes, explains when a file must first be opened in chat, and links back to the room; link detail adds host/path info, OG image and site name, copy feedback and view-in-chat. |
| 2026-12-12 | V2-136 room metadata reaches the server: create and rename PATCH the RMK-encrypted base64url metadata, room open refreshes it, and `room.updated` updates it live; the room-settings modal gained a rename field. Also made thread appends idempotent per message id to stop duplicate bubbles from racing renders. |
| 2026-12-12 | V2-207 media viewer: room-scoped thumbnail strip, prev/next navigation (buttons, arrow keys, horizontal swipe), 1×–5× zoom for images, download and open-in-chat actions. |
| 2026-12-12 | V2-09 contexts: \`atoll:room\` and \`atoll:theme\` context identifiers (createContext) with value typedefs and a stability test. Providers/consumers arrive with their first real consumer per the phase plan. |
| 2026-12-12 | V2-125 member nicknames: the nicknames modal now edits per-member aliases in the `nicknames` table (members from the API, message-sender fallback offline), and the thread resolves sender labels through them. The room-title preference hack is gone in favour of the real room name. |
| 2026-12-12 | V2-47e room avatar: downscaled square WebP avatar stored in the encrypted room metadata (synced to members), shown in room settings and the conversation list via a new `avatar-src` on `ui-list-item`. |
| 2026-12-13 | V2-16 pagination: `list-page-control` composed component (sr-only until focused) and a windowed thread (newest 50, load-more with scroll preservation), backed by a tested `windowMessages` helper. |
| 2026-12-13 | V2-200/V2-44 room mute: per-room mute in room settings, a mute indicator in the conversation list, muted rooms fed into the notification router (mentions override), and a preferences fix so component mounts without a session stop wiping the in-memory cache. |
| 2026-12-13 | V2-47c invite links: per-invite QR code (on-demand QR library), share with clipboard fallback, copy feedback, and uses/expiry metadata; the invite row is fully i18n'd. |
| 2026-12-13 | V2-47b member management: a tested `canDo` role matrix (owner/moderator/member, Discord vs Messenger), paginated role-grouped member list with chips and inline kick/promote/demote, owner/moderator UI gating (settings, delete, message menu), self-removal banners and left-room reconciliation via a `server_room` flag (migration 0018), and `/capabilities.moderation_mode` now reads the admin-editable config. |
| 2026-12-13 | V2-44 conversation previews: a tested `room-summary` helper now derives the preview from the last live message (text, 📷 photo, 📹 video, 🎤 duration, 📎 filename, sticker), falls back past tombstones, and ignores own/tombstoned rows for unread counts and mention detection.
| 2026-12-13 | V2-49 recovery revocation: the live recovery flow now signs a second device in before recovering and asserts that its session is rejected (401) afterwards, covering the server's session revocation.
| 2026-12-13 | V2-115/V2-200 notification routing moves into the chat plugin's decrypted `message.new` handler: the banner carries the decrypted text and sender name, mentions of the local user upgrade the category (overriding a mute), and the router receives the active room, muted rooms, blocked senders and own id. The shell no longer routes raw (ciphertext) payloads.
| 2026-12-13 | V2-131 notification banners: Escape dismisses the newest banner, touch users can swipe one away horizontally (vertical scroll untouched, animation only without reduced motion), and the dismiss label is localized through the host. The room-creation app test covers the banner and its Escape dismissal.
| 2026-12-13 | V2-15a primitives: new `ui-profile` primitive (avatar/initials, name, subtitle, trailing slot) used by the member list rows and the settings account row, with a gallery demo. The conversation-list mock's two dead getters are gone, so `coralite check` is now warning-free.
| 2026-12-13 | V2-47c QR scanning: the join view opens the camera (environment facing), detects invite QR codes with the platform BarcodeDetector, fills the code field, and stops cleanly on cancel, route teardown or errors (denied/no camera/failed each get a message). A tested `join-scan` helper covers support detection, error mapping and stream cleanup; without a detector the device is told to paste the code.
| 2026-12-13 | V2-47a invite shortcut: "Invite via link" in the create-room modal runs the same creation flow (room, metadata, MLS group, selected members) and opens the room invite overlay instead of the thread.
| 2026-12-13 | V2-47a default room avatar: room settings gained a profile block (name, room id, E2EE badge) whose avatar is the custom one or a locally generated SVG composite of up to four member initials with stable colors (tested `room-avatar` helper). Also fixed an avatar-preview race where the delayed initial metadata read could overwrite a just-picked avatar.
| 2026-12-13 | V2-47a room ordering sync: manual reorder PATCHes `/users/me/room-order`, the sync plugin applies the server order on boot, and `room_order.sync` reorders the list live on other devices.
| 2026-12-13 | V2-47b/V2-125 peer names: the message envelope carries the sender's display name (end-to-end encrypted), recipients cache it in the local `users` table, and the thread and member list resolve names as nickname → learned name → placeholder. No server or migration change.
| 2026-12-13 | V2-50a push settings: the Notifications section shows the Web Push state (enabled/disabled/blocked/unsupported) and enables or disables the subscription, backed by a new side-effect-free `push.subscription()` that only reads the existing registration.
| 2026-12-13 | V2-95/V2-131 notification settings: a message-preview privacy toggle now hides banner text (sender kept), and Notifications lists every muted room with an unmute action backed by the existing per-room mute preferences. |
| 2026-12-13 | V2-47d collapsible sections: media, retention and moderation collapse behind persisted per-room disclosures (aria-expanded + chevron), restored on open and stored in encrypted preferences. The privacy/retention test covers the default, expansion and persistence. |
| 2026-12-13 | V2-47d drawer presentation: overlays may declare `presentation: 'drawer'`; on desktop the room settings now slide in as an off-canvas inline-end panel without a scrim (transparent backdrop keeps click-outside dismissal), while tablet/mobile keep the centered modal. Logical CSS keeps it RTL-safe. |
| 2026-12-13 | V2-14 command polish: registrations are case-insensitively unique (duplicates keep the original handler), and executed command lines feed a 50-entry history that ArrowUp/ArrowDown browse in the composer, restoring the typed draft when leaving the history. |
| 2026-12-13 | V2-47d moderation: `PATCH /rooms/:id` accepts an owner-only `moderation_override` (messenger/discord/null, validated, published in `room.updated`), room settings gains a moderation section, and member/thread/settings permission checks now use the room's effective mode instead of the instance mode. |
| 2026-12-13 | V2-205 local attachments: migration 0019 rebuilds `attachments` with a nullable `message_id`, so documents/media added from curation (which have no owning message) are stored instead of failing the message foreign key; real message attachments still cascade on delete. |
| 2026-12-13 | V2-205 document/link grouping: the documents and links lists now split entries into sticky day groups (Today/Yesterday/date) with the same tested day helpers as media and the thread. |
| 2026-12-13 | V2-205 media curation: the media grid groups tiles by day (Today/Yesterday/date, sticky) and previews a hovered/focused tile with its cached image and name; a tested `startOfDay` helper backs the grouping. |
| 2026-12-13 | V2-47d Media & Storage: per-room auto-download preferences (photos/videos/documents) that pre-load matching attachments in the thread, a storage summary (stored bytes + in-memory cached media) and a room-scoped cache clear. Also fixes outbox replays rendering the raw envelope: `send` now unwraps replayed envelopes and keeps their preview/mentions/expiry. |
| 2026-12-13 | V2-47f leave/delete polish: leave asks once and keeps local history (room hidden via left_at), delete is owner-only with type-to-confirm matching the room name, both call the server and only touch local data on success, and a `room.deleted`-style live update is documented as missing (the boot room-list reconciliation covers it). |
| 2026-12-13 | V2-103 outbox processor: exponential backoff between attempts (capped at 30s), background auto-flush on boot, enqueue, socket reconnect, browser online and a 30s interval, one shared in-flight flush, and `fromOutbox` sends that no longer reset their own retry bookkeeping. Fixes a browser-only illegal-invocation crash from unbound timer methods. |
| 2026-12-13 | V2-89 KeyPackage lifecycle: target 20 with a low-water mark of 5, 30-day rotation (upload replacements, then delete the old set), three upload attempts, and boot/foreground/5-minute scheduling. Adds `DELETE /api/v1/keypackages` (client-id ownership, optional cutoff) with server tests, and a tested `ensureKeyPackages` covering top-up, rotation, quota ordering and failures. |
| 2026-12-13 | V2-47c invite management: a tested `invites` helper (link, normalization, merge, list/create/revoke/regenerate transport) backs per-invite regenerate and revoke with inline confirmation, honest offline errors instead of a fabricated code, and hidden copy/share/QR for invites whose code the server no longer returns. |
| 2026-12-13 | V2-47a room creation: member lookup (OPRF + `/users/lookup`) with removable chips, a default name derived from the other members (1:1 peer name, `A + B`, then `A + B + N` counting self), the name field hidden for 1:1 rooms, auto-focus at five participants, and a tested `room-create` helper. Failed invites no longer lose the created room: they are reported and retried from settings. |
| 2026-12-13 | V2-13 slash palette: a tested `slash-palette` helper (source grouping, prefix/name/description ranking, header-skipping wrapping navigation) drives an inline listbox with an active `aria-activedescendant` row, arrow-key selection, Enter/Tab insertion, Enter-to-run for a fully typed command, `//` escape and a no-match state. |
| 2026-12-13 | V2-45 jump-to-latest: a floating FAB appears whenever the thread is scrolled up, badges messages that arrived while parked on an unread divider, pins fresh own sends back to the end, and smoothly returns to the latest message (which also clears the divider and marks the room read). |
| 2026-12-14 | V2-03 full resync: when the delta asks for a full resync, the sync plugin discards the cursor (persisted as 0) and refetches from zero once before applying, instead of silently continuing from a stale cursor. The sync unit test asserts both requests and the applied rows.
| 2026-12-14 | V2-03 sync read state: the sync delta now applies `read_state` rows to the local read-state repo (and removes rows the server deleted), so read markers and the new-messages divider follow the account across devices. The sync unit test seeds an upserted and a deleted row.
| 2026-12-14 | V2-72 session edit: the full view has an edit action that reopens the create modal prefilled (name, description, icon) and submits a PATCH of the encrypted metadata through the new `session.update` API; the live hangouts E2E renames a session and asserts the title.
| 2026-12-14 | V2-121 read aloud: the speech plugin reports utterance end, the per-message read-aloud action rings the bubble until it finishes, and a composer toggle (persisted as `readAloudAuto`) auto-reads incoming messages in the active room. The Playwright test stubs speech synthesis and covers the ringing plus the toggle state.
| 2026-12-14 | V2-15c primitives: new `ui-sheet` (grabber, optional title, slotted body) used to present the message actions and the composer emoji picker as bottom sheets on phones through the floating `sheet` surface; desktop keeps the anchored menu/picker. The Playwright tests assert the sheet on the mobile project only.
| 2026-12-14 | V2-118 link-preview privacy: preview images are no longer fetched automatically in the thread or the link detail; a 'Show preview image' gate loads them on request, so the linked site cannot see the reader's IP until they ask. The proxy Playwright test asserts no image request before the tap and exactly one after.
| 2026-12-14 | V2-65/V2-66 calls layout: a tested `callLayout` helper chooses voice/video 1:1 or group layouts, group calls switch to a grid, and audio-only grid tiles show an avatar and peer label instead of a black video element; the group voice variant hides the big stage and self PiP. Speaker routing and speaking detection remain.
| 2026-12-14 | V2-05 i18n sweep: the notification host/banner fallbacks, recovery-modal copy labels, device-list loading/count status, member-list initial status, admin console statuses and the join invite preview text are now catalog keys (en + fr), and a Playwright assertion checks a French modal after switching locale. Only language names, demo mocks and server error text remain hardcoded.
| 2026-12-14 | V2-47b 1:1 detection fix: rooms are marked `direct` in the encrypted metadata at creation when exactly one peer is selected, and the conversation block requires that marker plus exactly two members, so a two-member group keeps its members/invites. This fixes the regression where adding a second member hid the member list (caught by the live MLS E2E). The 1:1 Playwright test now creates the room through the real one-peer flow.
| 2026-12-14 | V2-205 media filtering: the media grid has kind filter chips (all/photos/videos/audio/documents) that re-render the grouped list, a filtered count, and a no-results empty state with a declarative clear-filter action; adding a file resets the filter so the new item is visible. en + fr keys; the Playwright test adds an image and an audio file and switches filters.
| 2026-12-14 | V2-36/V2-36b boot hardening: capabilities now fall back to frozen off-by-default flags when the fetch fails (never cached, so the next call retries; `lastError()`/`available()` expose the state), and a regression test proves the socket connects at boot with the capabilities websocket URL.
| 2026-12-14 | V2-138 primitive axe coverage: the axe suite now audits the thread's empty state, the member-list spinner while its request is gated, and the linked-device skeleton while its request is gated (both need a session token to request at all), so the newest shared primitives are checked in context.
| 2026-12-14 | V2-36 capability halt: the shell fetches capabilities at boot and, when the server's major version differs, shows a blocking `role="alert"` notice with the server version and a reload action; a compatible server leaves the shell untouched. The Playwright test covers both.
| 2026-12-14 | V2-109 swipe-to-reply: a horizontal touch drag on a message bubble reveals a reply hint and replies past the threshold, while vertical intent is left to the scroller and a drag cancels the long-press menu. The Playwright test covers both directions and cancelling the reply strip.
| 2026-12-14 | V2-109 replies: the quoted strip is now a keyboard-reachable button that scrolls to and highlights the original message, and a tombstoned original renders an "Original message deleted" placeholder instead of an empty quote (the chat mapping carries the deleted flag). en + fr keys; the Playwright test covers quote, jump and unsend.
| 2026-12-14 | V2-72 session events: the session plugin subscribes to `session.created`/`updated`/`deleted` on the room channel; created/updated sessions refresh their room metadata and a deleted joined session stops its heartbeat/peers and clears the joined state. A tested `interpretSessionEvent` helper owns the policy.
| 2026-12-14 | V2-47b 1:1 conversation settings: a two-member room (detected from the member list, since rooms have no type) hides members/invites and shows a "This conversation" block with the peer name and a Block/Unblock action backed by the persisted blocked-users plugin; the room settings Playwright test covers the presentation and both toggles.
| 2026-12-14 | V2-02e native lifecycle: the Sockudo client gains `pause()`/`resume()` (pausing drops the socket and suppresses reconnects; resuming reconnects with the last configuration and re-subscribes channels), the socket plugin exposes them, and the shell wires lifecycle background/foreground to them so sync catches up on resume (client spec §5). Unit-tested with the fake WebSocket harness.
| 2026-12-14 | V2-96 Transcription settings: the missing section is now in the nav and detail view with auto-transcribe and show-transcript toggles, a Fast/Accurate/Multilingual default mode and an auto/en/fr language select, persisted through the settings plugin (en + fr keys). The downloaded-modes list stays out because the transcription plugin has no model store yet.
| 2026-12-14 | V2-200 30-second background rule: a tested `background-clock` helper tracks time since backgrounding from lifecycle transitions, the lifecycle plugin exposes `backgroundedFor()`, and the notification router suppresses pushes for the first 30 seconds (the user may return) before pushing.
| 2026-12-14 | V2-68 call history: a new `GET /api/v1/rooms/{id}/calls` endpoint (member-only, newest first, OpenAPI + integration test) lets the calls history view merge a room's server history when its route is room-scoped; the call test binary also compiles again (missing AppState field). The live E2E reloads into the calls route and finds the row from the server.
| 2026-12-14 | V2-138 contrast: the chat message action buttons (reply, read aloud, retry, discard, edit history) now use solid high-contrast surfaces, with a dark overlay and white text on own bubbles. Axe had flagged them once the thread audit opened the emoji picker.
| 2026-12-14 | V2-15 bookkeeping: `ui-menu` is documented as the spec's `ui-context-menu`, and the primitive schema is recorded as the existing `extensions:vocab --json` output rather than a new artifact.
| 2026-12-14 | V2-138 axe batches: the chat audit now opens the per-message reactions picker, and a new session audit covers the create-session modal, the active session bar and the full session view (which now has a real `h1` title - axe caught the missing heading on mobile). The P2P picker is not reachable in the static suite.
| 2026-12-14 | V2-03 sync transaction + resync reconciliation: the delta is applied inside one SQLite transaction so a partial failure never advances the cursor, and after a full resync server-backed rooms missing from the refetched list are removed locally. The sync unit test asserts the removed room.
| 2026-12-14 | V2-96 storage summary: Media & Storage shows the local footprint (SQLite size from PRAGMA page_count × page_size, attachment bytes, decrypted blob cache) and can clear the cached media, backed by new `chat.storageUsage`/`chat.clearCache` APIs. Unit and settings Playwright tests cover both.
| 2026-12-14 | V2-05 auth/calls i18n: the login error, the recovery password-mismatch message (reusing the existing catalog key) and the PiP "Call ended" label now come from the catalogs, with `i18n` passed into the three components that needed it.
| 2026-12-14 | V2-05 hangouts i18n: the session name fallback, You, Join/Joined, participant counts and Focus/Grid view labels in the hangouts views and the default session name move to shared `hangouts.*` catalog keys (en + fr).
| 2026-12-14 | V2-69 TURN refresh: a tested `turnCacheValid` helper keeps credentials until 90% of their TTL, and the call plugin force-refreshes them when a peer connection fails. Nothing is re-fetched on every call any more.
| 2026-12-14 | V2-47b room deletion events: the server publishes `room.deleted` on the room channel when the owner deletes a room or the last member leaves, and the chat plugin removes the room (cascading its messages) and notifies on receipt. The chat plugin unit test drives the socket handler; the server library tests and `openapi-check` stay green.
| 2026-12-14 | V2-138 axe coverage: the overlays audit now also checks the safety-number verification modal and the profile-edit overlay, reopening each surface since an overlay replaces the previous one.
| 2026-12-14 | V2-15d toast: `ui-toast` was rebuilt as a presentational primitive (message, info/success/error variant, localized dismiss label, dismiss event) and now confirms copying a message and copying a link, auto-hiding after 3s. en + fr keys; the Playwright tests cover show and dismiss on both surfaces.
| 2026-12-14 | V2-200 notifications off: the desktop-notifications setting was stored but never consumed. The notification router now suppresses banners and pushes while it is off (default on), and a unit test covers both app states.
| 2026-12-14 | V2-95 compact mode: the appearance setting was stored but never consumed. The chat room list now renders its rows with the compact density and updates live when the setting changes; the settings test creates a room after enabling it and asserts the row density.
| 2026-12-14 | V2-95 appearance at boot: the settings plugin applies the saved theme to the document as soon as it loads (and on change), instead of only when the settings surface is open; the chat test asserts the default is applied at boot.
| 2026-12-14 | V2-200/V2-95 message previews: the privacy setting was stored but never consumed. The chat plugin now blanks the notification body (sender kept) when previews are off, and room settings has a per-room override (`room:previews:<id>`). Unit tests cover the global off and the room override, and the room settings test covers checkbox persistence.
| 2026-12-14 | V2-11 floating autoUpdate: anchored surfaces now reposition on scroll and viewport resize through @floating-ui's autoUpdate (injectable and unit-tested with a fake document), in addition to the existing content-size observer; it stops on close.
| 2026-12-14 | V2-67 draggable PiP: the minimized-call window drags via a transform (independent of its containing block) and snaps to the nearest corner on release. The calls Playwright test drags it and asserts the transform.
| 2026-12-14 | V2-106 edit history: the modal labels the first archived version Original and appends the live text as Current (oldest → newest), and the axe suite opens and audits it after a real edit. en + fr keys.
| 2026-12-14 | V2-95 biometrics settings: Privacy shows the biometric-unlock status (unavailable/disabled/enabled) and an Enable/Disable action when a platform authenticator exists, closing the loop with the login screen's unlock button; the settings test asserts the unavailable state in headless Chromium.
| 2026-12-14 | V2-96 metadata stripping: the media pipeline takes a `stripMetadata` option (default on) and the chat upload passes the new setting, so Media & Storage can turn stripping off (with a warning). A pipeline unit test checks kept ID3 tags when disabled, and the settings test checks the warning.
| 2026-12-14 | V2-137 no-results variant: searching the room list with no matches shows the no-results empty state with the create action hidden (clearing the search restores "No chats yet"); the Playwright test covers both.
| 2026-12-14 | V2-96 Media & Storage defaults: the global section has auto-download toggles for photos, videos and documents, and `chat.autoDownload` now falls back to them when a room has no override (a per-room choice still wins). Unit and settings Playwright tests cover the fallback.
| 2026-12-14 | V2-02e heartbeat pause: session heartbeats are skipped while the app is backgrounded (no battery or data spend), and a tested `heartbeatOutcome` helper disconnects immediately on a not-a-participant answer (403/404/409) instead of waiting for three retries, so the rejoin UI appears promptly on resume.
| 2026-12-14 | V2-117 performance guard: a unit test renders a 30k-character markdown message under a generous 1.5s budget (normally ~10ms) to catch accidental quadratic work. Markdown is now D for the audited scope.
| 2026-12-14 | V2-117 link handoff: a tested `openExternal` bridge sends http(s) links to the Tauri opener plugin command, the Capacitor App plugin or `window.open` (in that order), rejecting other schemes; markdown links use it instead of only handling the web case. The markdown Playwright test stubs `window.open` and asserts the delegated click.
| 2026-12-14 | V2-97 sign-out row: the Sign Out section now has a plain sign-out (revokes the session, clears the token and secure storage, keeps local data, returns to the auth gate) next to the existing sign-out-and-clear action; the settings Playwright test follows it to the login view.
| 2026-12-14 | V2-137 empty states: `util-empty-state` gained a `variant` API (`empty`/`no-results`/`error` with per-variant default icons and an error tone) and a declarative `action-label` that emits an `action` event; the calls idle state uses the action and the thread's bespoke empty state was replaced by the shared base (with a new localized body line).
| 2026-12-14 | V2-14 core commands: `/theme` now cycles and persists light→dark→system (and applies the document theme), `/leave` leaves the current room through `chat.leaveRoom` and returns to the chat list (ownership/HTTP errors explained, local-only leave allowed), `/status` reports live connection/sync/outbox/server state, and `/whoami` the session display name, user id and token prefix instead of fixed strings. A Playwright test covers all four.
| 2026-12-14 | V2-15 primitives: new `ui-skeleton` (text/heading/media/avatar/button variants, width and animated attributes, decorative `aria-hidden`, reduced-motion aware) with real app consumers in the link preview card and the linked-device list; the device-linking Playwright test gates the devices request and asserts the skeleton shows then hides.
| 2026-12-14 | V2-15 primitives: new `ui-spinner` (label/size/show-label, accessible status label, reduced-motion aware) with real app consumers in the join invite preview and the member-list status line, replacing hand-rolled loading text; the member-list Playwright test gates the members request and asserts the spinner shows then hides. |
| 2026-12-13 | V2-45 thread: sticky day separators (Today/Yesterday/short date), 5-minute same-sender runs with initials avatars and names only on the first bubble, timestamps on every bubble, tightened group corners, and in-place tombstones for `delete for everyone` (the realtime `message.deleted` path now keeps the row and clears the content). Day/run helpers live in a tested `thread-groups` module. |
| 2026-12-13 | V2-46 composer: per-room drafts in the `drafts` table (debounced saves, reply-target restore, room-list preview, cleared on send), a textarea that auto-grows to six lines, Enter-to-send that respects `enterToSend` and leaves newlines to phones with an open soft keyboard, and the empty-state mic toggle that starts hands-free recording from the send button. |
| 2026-12-13 | V2-47d room privacy and retention: per-room read-receipt and typing-indicator overrides (global setting fallback) wired into read-state flushing and typing events, and an owner-only Retention & limits section with `POST /rooms/:id/retention/preview`, a retention-only `PATCH /rooms/:id` (clamped to instance/server limits, metadata version untouched, `room.updated` carries the change) and a client-side effective-limits cache. |

**Status note (2026-12-12):** P1 and P2 were re-audited against the current code and tests. Their group states and the P1/P2 summary table below are current; P0 keeps its dated audit notes and P3 remains at baseline. The phase table counts above are retained as the 2026-12-08 baseline only. See the progress log and group sections for the merged PRs and remaining gaps.

Open follow-up discovered during the storage port: the 0001–0011 schema has no home for
extension `ctx.storage` data (the legacy store had `ext_storage`). Decide whether it maps onto
`user_preferences` with the `ext:` prefix or needs its own table in a later migration.

## Phase summary (2026-12-08 baseline; P1/P2 superseded below)

The counts and headlines in this table predate the 2026-12-12 P1/P2 re-audit. Use the P1/P2 summary
below for current state; this table is retained for the P0/P3 baseline.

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

The P1/P2 re-audit found three fully implemented IDs: **V2-48b registration**, **V2-64 pre-call /
incoming call UI**, and **V2-69 TURN credentials** (the latter moved to Phase D; its cache now
refreshes at 90% of the TTL and after a failed peer connection). Every other audited P1/P2 ID is P,
S or M.

### P1/P2 re-audit summary (2026-12-12)

| Group | D | P | S | M | Headline |
|---|---|---|---|---|---|
| P1-1 Messaging features | 0 | 17 | 1 | 0 | Every messaging feature is at least partial; only STT is still a scaffold |
| P1-2 Media and P2P | 0 | 5 | 0 | 0 | Real image pipeline and P2P primitives; video/audio transcode, resume, presence and full E2E remain |
| P1-3 Outbox and key packages | 0 | 3 | 0 | 0 | Persistent outbox with backoff and auto-triggers, key packages at 20 with rotation |
| P1-4 RMK and metadata | 0 | 2 | 0 | 0 | RMK and local metadata encryption; no server write/sync/versioning/joiner decrypt |
| P1-5 Notifications | 0 | 3 | 3 | 1 | Web Push, banner and routing logic; native APNs/FCM/Tauri and actions incomplete |
| P1-6 Settings | 0 | 4 | 1 | 0 | Encrypted persistence and most sections; Transcription absent, `setting-field` unused |
| P1-7 i18n | 0 | 1 | 0 | 0 | Full infrastructure and near-complete fr catalog; scattered hardcoded English |
| P1-8 Foundational plugins | 0 | 8 | 0 | 1 | Storage/sync/preferences/store/socket partial; contexts entirely missing |
| P1-9 Calls and sessions | 1 | 7 | 0 | 2 | Pre/incoming UI D; CallKit and ConnectionService M |
| P1-10 Native boundary | 0 | 4 | 3 | 0 | Native drivers/deep links/lifecycle/device link P; biometrics/pickers/auth edge cases S |
| P1-11 Primitives | 0 | 4 | 0 | 0 | Four category IDs P; 22/27 primitives, five missing, no schemas or primitive axe |
| P2 Chat core and rooms | 1 | 15 | 2 | 2 | Registration D; pagination and room avatar M; commands and nicknames S |
| P2 Curation | 0 | 4 | 0 | 0 | Room-scoped SQLite views; rich media/viewer/document/link UI incomplete |
| P2 Cross-cutting UI | 0 | 2 | 0 | 0 | Shared empty-state base and partial axe coverage; no full variants or manual a11y pass |

Counts are IDs per group (P1-11 counts its four primitive-category IDs, not individual primitives).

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
- **Audit (2026-12-12): 0 D · 17 P · 1 S · 0 M.** P: V2-105 edits (version archive + MLS-encrypted PATCH with window/unchanged guards, Escape cancel and a local-only fallback when no MLS group exists), V2-106 edit history (real modal over local versions with Original/Current labels and axe coverage), V2-107 context menu (generic `ui-menu` primitive with keyboard navigation, right-click/long-press/overflow triggers, copy/reply/react/edit/unsend/delete-for-me/read-aloud/show-original actions; owner-moderation delete and multi-select are omitted as unavailable), V2-108 reactions (pills with an own-reaction highlight and a reactor tooltip, picker and realtime aggregation), V2-109 replies (strip/quote, a keyboard-reachable quote that jumps to and highlights the original, a deleted-original placeholder and a horizontal touch swipe that replies), V2-110 sending states (sending/sent/failed indicators with retry and discard wired to the outbox, plus the aggregate read count on the newest own message the room has read), V2-113 read receipts (debounced state; the server publishes a non-durable `read.count` aggregate on read-state writes and the thread shows it, respecting the receipts setting), V2-114 typing indicators (tracker/emitter with thread strip and room-list preview; a two-client simulation covers Bob's plugin emitter reaching Alice's tracker, while the realtime E2E stays blocked locally because the Rust server only exposes /ws/auth and the relay is an external Sockudo service), V2-115 mentions (`@` popover filtered from room members, keyboard selection, spans in the MLS envelope, pill rendering with self emphasis, and a mention notification override routed from the decrypted message), V2-116 disappearing messages (room timer stored in the encrypted room metadata so every member learns it, mirrored locally and stamped into sends, per-message expiry in the MLS envelope, 60s local purge of full rows plus a purge on room open, timer badge, session-dismissible banner and expired-reply placeholder; the server only receives the timer for its retention preview and does not enforce expiry), V2-112 new-messages divider (positioned at the first unread message from read state, kept at the top of the window when the first unread is older than the rendered page, scrolled into view on mount, cleared when scrolled past or read to the bottom, and read state posted), V2-118 link previews (sender-side encrypted proxy fetch with OG parsing, card in the thread, fallback card, and receiver-side images gated behind an explicit tap so the linked site never sees the reader's IP unasked), V2-119 voice messages (MediaRecorder with live peaks, hold/tap gestures, slide-to-cancel, preview with discard/send, upload as attachment and waveform playback with click and keyboard scrubbing in the thread; no native m4a capture), V2-121 read-aloud (Web Speech, a per-message button that rings the bubble while the utterance plays, and a composer auto-read toggle that reads incoming messages in the active room), V2-122 emoji picker (`chat-emoji-picker` wrapping emoji-picker-element with locally served data; composer insert and per-message reaction pickers), V2-123 stickers (bundled SVG pack with manifest loader, sticker tab in the picker, sticker messages carried in the envelope and cached in migration 0017, pop entrance with reduced-motion support and alt text; shared/custom packs and combining remain v1.1). S: V2-120 STT (stub).
- **Done when:** each feature is wired to the plugin data layer with behavioral tests.

### P1-2. Media and P2P
- **IDs:** V2-79, V2-83, V2-84, V2-86, V2-87
- **Audit (2026-12-12): all five partial (P).** The real media pipeline is wired from
  `chat.uploadAttachment` and tested: probe, image AVIF/WebP transcode, thumbnail, ID3 strip,
  passthrough, abort and worker pool. Video/audio still pass through because no transcoder
  dependency is installed, and poster/EXIF-JPEG coverage is missing. Inline rendering, the
  composer preview/quality override and multi-file send are real and covered by E2E, but the
  specced attachment components do not exist and the picker menu/voice path are absent. P2P has
  real WebRTC channels, sealed signaling, per-recipient encryption, ack/resume primitives,
  offers/accept/decline and a wired oversized-file picker with unit tests. Still missing: resume
  wiring, a full two-client transfer E2E, presence/offline gating, non-recipient placeholders,
  a real recipient client id (currently `'default'`) and attachment axe/screenshot coverage.
- **Done when:** each feature is wired to the plugin data layer with behavioral tests.

### P1-3. Outbox and key packages
- **IDs:** V2-89, V2-103, V2-104
- **Audit (2026-12-12): all three partial (P).** The outbox is a persistent SQLite FIFO with
  per-room ordering, a 5-attempt cap, retry/discard APIs and unit tests. It now backs off
  exponentially (2s → 30s cap), flushes on boot, enqueue, reconnect, online and a 30s interval,
  and shares one in-flight flush; the thread already shows failed sends with retry/discard.
  Key packages now keep 20 per device (low water 5), rotate after 30 days by uploading
  replacements before deleting the old ones through a new `DELETE /keypackages` endpoint, retry
  uploads three times, and run on boot, foreground and every five minutes; rotation metadata is
  kept per client id in encrypted preferences. Sends are mirrored optimistically as
  `sending` and settle on ack, but there is no queued/failed row state, sending-state icon or
  retry/delete UI; a failed send is silently enqueued.
- **Done when:** each feature is wired to the plugin data layer with behavioral tests.

### P1-4. RMK and room metadata
- **IDs:** V2-135, V2-136
- **Audit (2026-12-12): both partial (P).** The RMK is generated, derived, stored encrypted at
  room creation and delivered by the MLS `room-key` fallback; the local metadata blob is
  encrypted and tested. Metadata now reaches the server: creation and the room-settings rename
  PATCH the base64url blob, room open refreshes it for the device, and `room.updated` updates it
  live. Remaining: joiners only decrypt the name after the RMK arrives (delivery still uses the
  history fallback), and there is no server-side sync of rooms in `/users/me/sync`.
- **Done when:** metadata is written, synced and versioned end to end for every member.

### P1-5. Notifications (Phase M)
- **IDs:** V2-50a, V2-50b, V2-50c, V2-50d, V2-131, V2-200, V2-132
- **Audit (2026-12-12): group P.** V2-50a P (Web Push subscribe/unsubscribe/permission and server rows are tested, but it is web-only, has no action/category API and no boot-time SW registration); V2-50b S (Capacitor plugin installed, no APNs bridge/registration/token upload); V2-50c S (plugin listed, no FCM config, permission, channels or JS bridge); V2-50d M (no Tauri notification plugin/bridge); V2-131 P (banner host is mounted with queue/cap/category timing and tap navigation, and banners now dismiss on Escape and horizontal swipe with reduced-motion handling and an i18n'd dismiss label; it still renders all queued banners and lacks axe/screenshot coverage); V2-200 P (suppression/banner/push routing tested and wired from the decrypted `message.new` in the chat plugin, with real per-room muted rooms, a mention override and the 30-second background rule: lifecycle tracks background time and the router only pushes after it, plus message previews that honour both the global privacy setting and a per-room override; call/member-change subscriptions remain); V2-132 S (unused inline-reply bridge; SW has call/deep-link actions but no message Reply/Mark-read actions or native categories).

### P1-6. Settings
- **IDs:** V2-94, V2-94b, V2-95, V2-96, V2-97
- **Audit (2026-12-12): group P.** V2-94 P (settings shell/nav/detail are real and E2E-tested over encrypted preference persistence, but there is no `store.settings` registry, the nav has 12 entries with Transcription present and Instance extra, and sections use bespoke markup instead of shared settings components); V2-94b S (`setting-field` dispatcher is legacy and has zero consumers); V2-95 P (account/privacy/notifications work, Privacy now manages biometric unlock and the message-preview setting is actually enforced with a per-room override; passkeys, screen lock and push sound/vibration remain); V2-96 P (Chats has only enter-to-send, Media has transcode quality, global auto-download defaults that per-room overrides fall back to, a strip-metadata toggle with a privacy warning, and a storage-usage summary with a clear-cache action, Read Aloud only rate/voice; Transcription now exists in the nav with auto-transcribe and show-transcript toggles, a default mode and a language select, but no downloaded-modes list); V2-97 P (Calls, Appearance, Extensions and a plain sign-out row exist).

### P1-7. i18n
- **IDs:** V2-05
- **Audit (2026-12-12): P, near D.** The plugin provides en/fr catalogs, interpolation, fallback, `setLocale`, subscriptions, document `lang`/`dir`, Intl formatting and RTL-ready logical CSS, with the French catalog complete except the brand. The shared notification host/banner, recovery-modal copy labels, device-list status, admin console statuses and the join invite preview now go through the catalogs too; the remaining literals are language names, demo mocks and server-provided error text.

### P1-8. Foundational plugins
- **IDs:** V2-02, V2-03, V2-04, V2-08, V2-09, V2-11, V2-36, V2-36a, V2-36b
- **Audit (2026-12-12):** V2-02 P (per-user SQLite with migrations, repos and three drivers; the plugin now exposes the spec §2.10 interface (open, query, execute, meta, repos) bound to the current user and follows the auth session - open on login, close on logout, explicit remove on clear-data; a native-shell E2E of the lifecycle remains); V2-03 P (rooms/messages/cursor sync with room-order, read-state, preference and device-name apply, a full-resync refetch that reconciles deleted rooms, a transactional apply and an initial sync at boot from `startRealtime`; starred items and bot settings stay deferred to v1.1/v2); V2-04 P (encrypted local preferences with subscribers, server PATCH/DELETE mirroring, reload from sync deltas, a live `preference.updated` refetch, encrypted-size limit enforcement from the server capability, and async write promises; reads stay synchronous); V2-08 P (the global store is now Coralite's declared reactive store from `coralite.config.js` (user, composer edit/insert/reply, emoji/sticker selections, toast, local messages), backed by `lib/store/actions.js` for named mutations, `lib/store/selectors.js` for shared reads and a tested opt-in persistence helper; the legacy `storeActions` plugin is a thin adapter, components still call it instead of actions directly, and no production key needs persistence because each subsystem already persists its own state); V2-09 D (room and theme context identifiers with typedefs; providers and consumers belong to the tasks that need them); V2-11 P (floating controller with tiers/focus/dismissal/autoUpdate, toggle for the same reference, shared configuration (offset, padding, per-type placements, extra middleware) and arrow middleware with per-surface overrides, real consumers and tests); V2-36 P (capabilities fetch/cache/has/version tested, the shell halts on an incompatible major version, and a failed fetch falls back to off-by-default capabilities without caching them; the fetch is still lazy elsewhere); V2-36a P (a `createReconnectTracker` state machine with `state()` and `onReconnect`, wired into the Sockudo client and exposed as `socket.state()`; no separate signal handling by design); V2-36b P (socket auth, backoff, subscribe/trigger/dispatch tested, the socket connects at boot and pauses/resumes with lifecycle, and event names are centralised in `SOCKET_EVENTS`; it is hand-rolled rather than pusher-js).

### P1-9. Calls and sessions
- **IDs:** V2-62, V2-63, V2-64, V2-65, V2-66, V2-67, V2-68, V2-70, V2-71, V2-72
- **Audit (2026-12-12): 1 D · 7 P · 0 S · 2 M.** V2-64 pre-call/incoming UI is D. P: V2-62 (mesh WebRTC, call-key exchange, sealed signals and the live `call.started`/`call.ended` feed; no `CallTransport` abstraction or key signatures/rotation), V2-63 (getUserMedia only; no permissions module and no native mic/camera permission declarations), V2-65 (a group-voice grid variant with avatar tiles exists and the speaker toggle now routes media output through `setSinkId` among enumerated audio outputs where the platform supports it; earpiece/Bluetooth routing stays with the native audio session, CallKit V2-70), V2-66 (tested layout and focus-order helpers, `call-participant`/`call-self-view`/`call-focus-view` components, audio-only tiles, tested speaking detection that rings the active tile, and a focus view whose main tile follows the active speaker unless pinned, with a filmstrip), V2-67 (a global banner that is draggable with corner snapping and resizable from a top-left handle; no native PiP), V2-68 (in-memory history plus the room's server history merged into the calls view; no global cross-room server history), V2-72 (sessions with heartbeat, KT-verified signaling and disclosure, room-channel `session.created`/`updated`/`deleted` handling that refreshes the list and tears down a deleted joined session, and an edit flow that PATCHes the encrypted metadata; background heartbeat pause remains and some session UI components are unused). M: V2-70 CallKit, V2-71 ConnectionService.

### P1-10. Native boundary
- **IDs:** V2-02c, V2-02d-native, V2-02e-native, V2-51-native, V2-54-native, V2-133, V2-134
- **Audit (2026-12-12): 0 D · 4 P · 3 S.** P: V2-02c (driver dispatch exists, but Capacitor opens unencrypted SQLite, PRAGMAs are incomplete and there is no native-shell E2E), V2-02d-native (custom-scheme deep links queue/dedupe; no Universal Links/App Links or native E2E), V2-02e-native (lifecycle is real: the socket pauses on background and resumes on foreground, and session heartbeats pause while backgrounded with resume detecting a dropped participant; there is no Android back handling), V2-133 (server relay, new-device page, approving UI and two-context web E2E; no QR or native shell). S: V2-51-native (Tauri biometrics is a stored PIN, no Capacitor/mobile plugin; only web WebAuthn works), V2-54-native (no native camera/contact picker and no app consumer), V2-134 (account-state page only; no global 401 interceptor, revoked/disabled/deleted listeners or return-route preservation).

### P1-11. Primitives
- **IDs:** V2-15a, V2-15b, V2-15c, V2-15d
- **Audit (2026-12-12): all four partial (P), 26 of 27 spec'd primitives present.** Form primitives exist but only `ui-input` has an app consumer; `ui-profile` now exists (member rows and the account row); `ui-skeleton` now exists with app consumers (link-preview and device-list placeholders); `ui-sheet` now exists and presents the message actions and the emoji picker as bottom sheets on phones (`ui-context-menu` is realized by the generic `ui-menu`), while `ui-toast` is now a presentational toast with real consumers (message and link copy confirmations) rather than a global manager; `ui-spinner` now exists with real app consumers (join invite preview, member-list status). No JSON schemas, no primitive-level axe tests, most primitives are only used by the design gallery (app consumers: `ui-input`, `ui-icon`, `ui-progress`, `ui-profile`, `ui-skeleton`, `ui-spinner`), and `ui-icon` uses inline `style=""` contrary to the authoring rules.
- **Follow-up:** the primitive vocabulary JSON comes from `pnpm --filter @atoll/app extensions:vocab --json` (the authoring schema), primitive-level axe tests now cover the newest primitives, and the spec's `ui-context-menu` is documented as realized by `ui-menu`. The primitive-vs-component decision rule is in `AGENTS.md`.

---

## P2 - Completeness

### Chat core and rooms
- **IDs:** V2-12, V2-13, V2-14, V2-16, V2-20, V2-44, V2-45, V2-46, V2-47a, V2-47b, V2-47c,
  V2-47d, V2-47e, V2-47f, V2-48a, V2-48b, V2-48c, V2-49, V2-124, V2-125
- **Audit (2026-12-14): 2 D · 18 P · 0 S · 0 M.** V2-48b register is D (real OPAQUE registration, recovery-code gate, E2E and axe). V2-117 Markdown is D (sanitized `chat-message-body` with snarkdown + DOMPurify, thread integration, links routed through a platform bridge that hands http(s) URLs to the system browser on native shells, and a large-message render budget test). V2-16 pagination is P: `list-page-control` (sr-only, visible on focus) windows the thread to the newest 50 messages and loads older pages on activation with scroll preservation; server-side page fetching is not used because sync brings the full history. V2-47e room avatar is P: the avatar is a downscaled data URL stored in the encrypted metadata (synced to members) and shown in the room list and settings, not a full attachment-backed avatar in every surface. V2-14 core commands is now P: `/theme [mode]` cycles and persists the appearance theme (applied to the document), `/leave` leaves the current room (ownership or HTTP failures explained, local-only leave allowed), `/status` reports live connection/sync/outbox/server state and `/whoami` the session identity plus token prefix; the help/commands, status and whoami results now render as cards (commands grouped by source; status/whoami as label/value rows) with the card data persisted on local messages, while the spec's dedicated card components and screenshots remain. V2-125 nicknames is P: the modal edits per-member aliases stored in the `nicknames` table and the thread shows them as sender labels (member list comes from the API with a message-sender fallback); the mentions popover is alias-aware too, while other member lists elsewhere remain. V2-47b member management is P: the paginated member list is role-grouped with chips, a tested `canDo` matrix gates kick/promote/demote and owner-only settings, kicking and role changes hit the server, and self-removal hides the room while keeping local history (boot reconciliation marks server rooms missing from the authoritative list as left). Peer display names are now learned from the encrypted message envelope (the sender includes their display name, cached locally per peer), so the chain is nickname → learned name → `@<last6>`; the server-side encrypted display remains undecryptable by others; a 1:1 room is now presented as a conversation with block/unblock instead of members/invites (Phase L), and an MLS remove commit for `pending_mls_removes` remains. All other IDs are P. Notable gaps: the command registry now rejects duplicate names and keeps a bounded history browsable with ArrowUp/Down in the composer; slash palette now supports arrow navigation with a live active row, Enter/Tab insertion, `//` escape and `aria-activedescendant`, but lacks Ctrl/Cmd+K and drilling into subcommands; thread now has day separators, 5-minute sender runs with avatars/names, timestamps, in-place tombstones and a jump-to-latest FAB with an unseen count; composer now has per-room drafts (with reply target and a room-list preview), auto-grow to six lines and an empty-state mic/send toggle, but drafts keep plain text only (mention spans are recomputed on send); room creation now adds members by username with chips, derives the default name (1:1 peer name, two names, then a count) and nudges big groups, and room settings shows a profile block whose default avatar is a local member-initials composite (custom avatars win); the create modal also has an invite-via-link shortcut that opens the invite overlay; invites now list real server rows (codes only when created this session), regenerate (create-then-revoke) and revoke per invite with confirmation, and now scans a QR code with the camera through the platform BarcodeDetector (no decoder dependency; unsupported devices are told to paste instead), while invite metadata preview remains; room settings now has per-room privacy, media/storage (per-room auto-download for photos/videos/documents, usage summary, room-scoped cache clearing), owner retention (preview + apply) and an owner moderation-mode override, and opens as a right-anchored drawer on desktop (centered modal below 1024px); its media, retention and moderation sections collapse and remember that per room (they default to collapsed rather than the spec's profile/customize-open split); transfer/leave/delete are wired with confirmation (type-to-confirm for delete) and a kept local history on leave, and `room.deleted` is published by the server and drops the room locally on other clients; `/app` now shows a session-expired gate with a sign-in action in place when the session is rejected (401/403), while an unreachable server keeps the shell usable offline and a missing token stays on the shell; room ordering is now synced (the client PATCHes the server order, applies it from boot sync and live `room_order.sync` events); recovery's two-context session revocation is now verified by a live E2E (a second device's session returns 401 after recovery).

### Curation
- **IDs:** V2-205, V2-206, V2-207, V2-208
- **Audit (2026-12-12): all four partial (P).** Views now read the SQLite curation store, filter by route `roomId`, and detail views reject out-of-room items. The document detail previews cached bytes (image/video/audio/PDF/text), hints when the file has not been opened in chat, and links back to its room; the link detail shows host/path, the OG image and site name from the stored preview, copy-link feedback and a view-in-chat action. The media viewer adds a room-scoped thumbnail strip, prev/next (buttons, arrow keys, swipe), 1×–5× zoom, download and open-in-chat. The media grid now groups attachments by day with sticky headers and previews a tile on hover/focus (image when its decrypted bytes are cached, name otherwise), and filters by kind (all/photos/videos/audio/documents) with a no-results state whose action clears the filter. Remaining §7.6 gaps are date/size filtering. The `curation-*` design mocks remain unused demo components.

### Cross-cutting UI
- **IDs:** V2-137, V2-138
- **Audit (2026-12-12): both partial (P).** V2-137: `util-empty-state` now has a `variant` API (`empty`/`no-results`/`error`, each with a default icon and an error tone) and a declarative `action-label` that emits an `action` event (used by the calls idle state; the action slot remains), and the thread's bespoke empty state now uses the shared base; it is used on ~13 surfaces (the blocked-users modal now uses it, and the admin console uses the error variant with a retry action), but the full spec variant set is not wired. V2-138: axe now covers shell/auth/chat/settings/curation (including the media viewer and document detail), calls/overlays (including the safety-number modal), the reactions picker and session bar/full view, the live admin console and the empty-state/spinner/skeleton primitives in their real loading states, but not every batch; reduced-motion support is sparse and there is no recorded manual keyboard/screen-reader pass.

---

## P3 - Build, release and documentation

- **V2-60** web deploy: `deploy-web.yml` builds and deploys, but it is manual-only while CI is
  paused (the push trigger is commented out).
- **V2-57 / V2-58** iOS/Android: unsigned simulator check and debug APK only; no signing,
  Fastlane, store upload, or version injection.
- **V2-59** desktop: unsigned bundles; no notarization/Authenticode; versions fixed at `0.0.0`.
- **V2-61** release orchestrator: done - `release.yml` validates a tag against every manifest and
  builds web + native into a draft GitHub Release.
- **V2-203** release playbook: done - `docs/release-playbook.md` plus `release-checklist.md`.
- **V2-43** extension authoring guide: done - `packages/app/docs/extensions.md`.
- macOS desktop and iOS jobs are intentionally manual now (`macos` input); Windows code-signing
  certificate remains the long-lead blocker.

---

## Cross-cutting debt

1. **Test depth.** Axe audits now cover the shell, auth, chat, settings, media, documents, links,
   calls, room/settings overlays, join and the live admin console, and the `test-batches.js`
   manifest plus `pnpm test:batch` exist. There is still no screenshot coverage, and several
   surfaces rely on existence-only assertions. Add screenshots and behavioral tests per work item.
2. **Shared-component consolidation.** The production `room-transfer` and `chat-edit-history`
   routes now use real app components instead of `@atoll/ui` design mocks. The chat UI is still
   duplicated between `packages/ui` and `packages/app`; consolidate it in the shared layer.
3. **Architectural deviations to ratify or rework** (record in an amendments round): hand-rolled
   Sockudo client instead of pusher-js, 35 plugins instead of 34 (`lists`), and `--color-*` token
   names vs the spec's `--*` names. SQLite-WASM and CoreCrypto now match the intended stack;
   `ts-mls` remains only for engine-parity tests.
4. **Documentation drift.** `packages/design/INVENTORY.md` documents 107 components vs 109 present
   (`ui-input` and `ui-progress` are missing); `client00-phase-index.md` and spec §11.3 still mark
   Phases K/M/O/P complete despite the gaps tracked above.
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
