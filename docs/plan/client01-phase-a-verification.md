# Phase A — Verification

**File:** `spec/phases/01-phase-a-verification.md`
**Tasks:** 14
**Purpose:** Establish what Coralite v1, the cross-platform webviews, the native test infrastructure, and the extension SDK actually do. Every fact this phase produces is canonical for the rest of the build.
**Dependencies:** None. Nothing else in the plan starts until Phase A completes.

---

## 1. Phase outcome

When Phase A is done, every load-bearing assumption the plan makes about Coralite, cross-platform webview parity, native test automation, and extension SDK capability has been replaced by a verified fact or a documented failure. The team enters Phase B knowing what builds on what, and knowing which tasks will need to be scoped differently if any assumption turns out wrong.

If Phase A is skipped or partially completed, every downstream task runs the risk of authoring against a behavior that turns out to be different. The retrofit cost of that discovery is 5–10x the cost of the verification task that would have caught it.

---

## 2. Prerequisites

- Monorepo skeleton exists at `<repo>/` with `pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`, `.nvmrc`
- `packages/app/` exists (empty)
- `packages/bot/` exists (owned by bot team, do not touch)
- Coralite v1 is installed as a dependency in the workspace root
- Access to the Coralite documentation at `coralite.dev` (for the URLs in each task)
- For V2-V-15 and V2-V-16: access to a Mac (for iOS/macOS testing) and a Windows machine or CI runner (for Windows testing)

---

## 3. Task bodies

Each task is a standalone verification. All 14 run in parallel. Each produces a report at `client-verification/<slug>/report.md` and updates `client-verification.md`.

The common structure per task: **Question** (what we want to know), **Method** (how to test), **Evidence** (what to record), **Answer** (what the fact is), **Recommendation** (what the plan does with the answer), **Implications** (what changes if the answer is different).

---

### V2-V-01 — Lists window mode and anchor behavior

**Spec reference:** Coralite guide §9 (Lists), Client Spec §11.6 (Scroll behavior)

**Question:** Does `lists.bind` with `virtual: 'window'` and `anchorTo: 'end'` correctly pin to bottom on append when within `scrollEndThreshold`? Does it correctly refuse to jump when the user is scrolled up? Does `scrollToKey` converge?

**Sub-questions:**

1. With `anchorTo: 'end'` and `followOnAppend: true`, does `store.append(item)` scroll the container to the new item when the user is within `scrollEndThreshold` of the bottom?
2. When the user is scrolled beyond `scrollEndThreshold`, does `store.append(item)` leave the viewport where it is?
3. Does `store.prependMany(items)` preserve the anchor when the user is anywhere in the list?
4. Does `handle.scrollToKey(id, { align: 'center' })` land the item at the vertical center of the container?
5. For an item that has not yet been measured (`size: 'measure'`), does `scrollToKey` converge within 1–2 iterations?
6. Does `scrollToKey` on a removed key throw, warn, or no-op?
7. Does `followOnAppend: 'smooth'` respect `prefers-reduced-motion: reduce` and jump instead of animate?

**Method:** Scratch directory `scratch/v2-v-01/` with a minimal Coralite app. A `list-test` component that binds a store with 100 seeded items, then exposes buttons that: append 1, prepend 5, scrollToKey(item42, 'center'), clear. Use Playwright to drive the buttons and assert scroll positions.

**Evidence to record:**
- Screenshot of pinned-at-bottom state after append
- Screenshot of scrolled-up state after append (viewport unchanged)
- Scroll position deltas for the prepend case
- `scrollToKey` convergence iteration count

**Answer format:** Per sub-question, a fact and a confidence note (`verified` / `verified with caveat` / `unverified`).

**Recommendation:** If `scrollToKey` requires more than 2 iterations, or if `followOnAppend` behaves differently from the spec, note it for V2-45's authoring. If `prefers-reduced-motion` is not honored, add an explicit override in `followOnAppend`.

**Implications:**
- If `scrollToKey` fails entirely: V2-45 needs a manual convergence loop; V2-16 (list-page-control) needs a different focus-move mechanism
- If `followOnAppend` fails: V2-45 falls back to manual scroll handling; cost +1 size
- If `anchorTo: 'end'` fails on prepend: message thread pagination is broken; escalate to framework team

**Report location:** `client-verification/v2-v-01-lists-window/report.md`

---

### V2-V-02 — onReachStart anchor preservation with sticky groups

**Spec reference:** Coralite guide §9 (Lists), §8 (Groups), Client Spec §11.4 (Date separators)

**Question:** Does `lists.bind` `onReachStart` preserve the anchor on prepend? Does `groupBy` + `createHeader` + `stickyGroups: true` work inside a `position: relative` container with an absolutely positioned header overlay on top?

**Sub-questions:**

1. When `onReachStart` returns items and they are prepended, does the currently visible item stay at the same viewport position?
2. With `groupBy: (item) => item.day` and `createHeader`, are headers inserted between day groups correctly?
3. With `stickyGroups: true`, does the topmost group's header pin to the top of the scroll container?
4. When a sticky group's content ends and the next group's header reaches the top, does the previous header get pushed out (not overlap)?
5. Does the sticky header z-index correctly layer below an absolutely positioned header overlay that sits outside the scroll container (e.g., chat header with `position: absolute`)?
6. Do `onReachStart` and `onReachEnd` fire reliably at their respective edges?

**Method:** Scratch directory with a 200-item store, `groupBy` day (10 groups of 20). Add a fixed absolute header at the top of the parent container. Trigger `onReachStart` by scrolling to the top. Screenshot the transition.

**Evidence to record:**
- Screenshots at: initial position, scrolled-to-top prepend, sticky header pinned, sticky header being pushed by next group
- Scroll position before/after prepend

**Answer format:** Per sub-question, a fact with screenshot references.

**Recommendation:** If sticky header z-index conflicts with the absolute chat header, the fix is either (a) place the sticky header inside the scroll container with a higher z-index than the overlay, or (b) place the chat header outside the container with a solid background. Note which for V2-45.

**Implications:**
- If `onReachStart` does not preserve the anchor: `scrollToKey` must be called manually before each prepend; +1 sub-task to V2-45
- If sticky groups fail: date separators render as static items; visual degradation; may require custom CSS overlay

**Report location:** `client-verification/v2-v-02-reachstart-sticky/report.md`

---

### V2-V-03 — Store reactivity

**Spec reference:** Coralite guide §10 (Global State), Client Spec §4.5 (State Management)

**Question:** Does `store` allow writes from `client()` that trigger getter recomputation in the same component and in unrelated components? Does `store.subscribe(key, cb, { signal })` exist and honor the signal? Is `store` available in getters in the same shape as in `client()`?

**Sub-questions:**

1. Given a component with `getters: { currentRoom: ({ store }) => store.rooms[store.selectedRoomId] }`, does `store.selectedRoomId = 'r2'` in `client()` cause the getter to recompute and the template to re-render?
2. Does the same write trigger a re-render in a different component that reads the same `store` key?
3. Does `store.subscribe('selectedRoomId', cb)` fire on write?
4. Does `store.subscribe('selectedRoomId', cb, { signal })` stop firing after `signal.abort()`?
5. Does `store.subscribe(['a', 'b'], cb)` fire when either `a` or `b` changes?
6. Is `store` present in the getter context in the exact same shape (Proxy vs plain object) as in `client()`?
7. Does `store.user = { name: 'Alice' }` (whole-key replace) trigger subscribers on `user`?
8. Does `store.user.name = 'Bob'` (nested write) trigger subscribers on `user`? On `user.name`?
9. Is `store` read-only on the server (`isServer: true`)? Does writing throw?

**Method:** Scratch app with two components, A and B, both reading `store.counter`. A has a button that increments. B has a getter that reads `store.counter`. Verify both update. Repeat with subscribe.

**Evidence to record:**
- Two-component reactivity test: does B re-render when A writes?
- Subscriber call counts under write conditions
- Server-side write behavior

**Answer format:** Per sub-question, a fact.

**Recommendation:** Document the exact reactivity shape (per-key, not per-object; top-level only for subscribe) for the store task (V2-08) and every task that reads the store.

**Implications:**
- If store reactivity is broken: V2-08 is the wrong shape; every consumer needs rewriting
- If subscribe doesn't honor signal: every subscription needs manual unsubscribe before abort
- If server writes don't throw: the "read-only on server" guarantee is broken; find another mechanism

**Report location:** `client-verification/v2-v-03-store-reactivity/report.md`

---

### V2-V-04 — provide/consume propagation

**Spec reference:** Coralite guide §6 (Context), Client Spec §2.3 (Plugin vs tree-scoped)

**Question:** Does `provide`/`consume` with `createContext` propagate to 3+ level nested children? Does reactivity flow when the provider's state changes? What does a consumer see when no provider exists?

**Sub-questions:**

1. Given `<provider>` at depth 0 with `<mid>` at depth 1 with `<consumer>` at depth 2, does `<consumer>` receive `state.room` from `consume: { room: roomContext }`?
2. Does `provide: { [roomContext]: ({ state }) => ({ name: state.name }) }` re-evaluate when `state.name` changes in the provider?
3. Does the consumer's getter re-run when the provided value changes?
4. If no ancestor provides `roomContext`, is `state.room` `undefined` in the consumer?
5. Can two providers exist in the same tree with different values? Does each subtree get its own value?
6. Can a provider *and* a consumer exist in the same component (self-consumption)?

**Method:** Four-component chain in a scratch app. Log the provided value in the consumer's `client()` and confirm it fires with the correct value at depth 2.

**Evidence to record:**
- Depth propagation log
- Reactivity log (before/after provider state change)
- Missing-provider behavior (undefined vs throw)

**Answer format:** Per sub-question.

**Recommendation:** If propagation works through 3 levels but reactivity doesn't flow, note the caveat for `roomContext` consumers — they may need to read `store` or a mirrored state key instead.

**Implications:**
- If reactivity doesn't flow through provide/consume: `roomContext` becomes a static snapshot on mount, not a live value. Every consumer must re-read from `store` on each render. This changes the shape of ~6 tasks.
- If propagation breaks at depth 3+: composition needs flattening; adds complexity to message thread

**Report location:** `client-verification/v2-v-04-provide-consume/report.md`

---

### V2-V-05 — updateComplete timing

**Spec reference:** Coralite guide §3 (`updateComplete`), Client Spec §4.9

**Question:** Does `updateComplete` resolve after a `lists.bind` patch? Does it work when the mutation comes from a `store` write, or only from a component state write?

**Sub-questions:**

1. After `state.items = [...]` and `await updateComplete`, is the DOM updated?
2. After `store.selectedRoomId = 'r2'` and `await updateComplete`, is the DOM updated for a getter that depends on `store.selectedRoomId`?
3. After `msgStore.append(item)` on a bound list and `await updateComplete`, are the new item's DOM nodes present?
4. Does `updateComplete` wait for pending async getters? (Expected: no.)
5. If two state writes happen in the same microtask, does one `updateComplete` cover both?

**Method:** Scratch component that changes state, awaits `updateComplete`, then reads `refs('target').textContent`. Log whether the text matches the new state.

**Evidence to record:**
- Whether `updateComplete` resolves before or after DOM patch
- Whether store-triggered updates are covered
- Whether list-appended items are visible

**Answer format:** Boolean per sub-question.

**Recommendation:** If `updateComplete` covers state changes but not store changes, V2-45's jump-to-message logic needs `requestAnimationFrame` fallback after `scrollToKey`.

**Implications:**
- If store-triggered updates are not awaited: places that rely on `updateComplete` after a store write need an alternate flush
- If list bindings aren't covered: every post-append measurement requires `requestAnimationFrame` — costs +1 size to V2-45

**Report location:** `client-verification/v2-v-05-updatecomplete/report.md`

---

### V2-V-06 — Dynamic element creation and hydration

**Spec reference:** Coralite guide §3 (Components), Client Spec §7.3 (Containers)

**Question:** Does `client()` support dynamic custom element creation via `document.createElement('tag-name')` and appending to a `refs` container, with the created element hydrating as a Coralite component? Does it work when attributes are set before append?

**Sub-questions:**

1. Create a Coralite component `<test-item>`. In a parent `client()`, `document.createElement('test-item')`, set attributes, append to `refs('container')`. Does `<test-item>` hydrate?
2. Are attributes set *before* append reflected in the created component's state?
3. Are attributes set *after* append reflected?
4. Does the created component's `client()` run?
5. Can the created component emit events that bubble to the parent?
6. Does removing the parent's subtree trigger `signal.abort()` in the created child's `client()`?

**Method:** Two-component scratch app. Parent creates 10 children dynamically, each with a distinct attribute. Verify each child's `client()` runs with the correct attribute value.

**Evidence to record:**
- Hydration log per child
- Attribute state on mount
- Event bubbling from dynamic child to parent
- Abort signal behavior on remove

**Answer format:** Boolean per sub-question.

**Recommendation:** If hydration works but attributes must be set before append, codify that pattern in the authoring guide. If attributes can only be set after append, every dynamic creation follows a two-step pattern.

**Implications:**
- If dynamic hydration fails: `lists.bind`'s `create()` callback (used in every list) doesn't work as documented; huge problem, escalate to framework team
- If attribute setting order matters: enforce the pattern in every list task

**Report location:** `client-verification/v2-v-06-dynamic-hydration/report.md`

---

### V2-V-07 — Plugin context sharing

**Spec reference:** Coralite guide §13 (Plugins), Client Spec §1.3

**Question:** Can plugins read each other's `pluginContext` values? Is the `pluginContext` shared across all component instances? Does `client.init` run before any `client.context` resolver?

**Sub-questions:**

1. Plugin A's `client.init` writes `pluginContext.__A_active__ = true`. Plugin B's `client.init` reads it. Is the value present?
2. Plugin B's `client.context` reads `pluginContext.__A_active__` in Phase 1. Is it present (meaning Plugin A's init ran first)?
3. Two component instances both call `pluginA.getToken()`. Do they get the same token?
4. Is the `pluginContext` a singleton per app-load, or per component mount?
5. Does `client.init` run exactly once per app-load, or once per component?
6. Does `client.context` Phase 1 resolver run exactly once, or once per component mount?

**Method:** Two test plugins: A exposes `setFlag()` / `getFlag()`. B reads A's flag in `init` and `context`. Log order and value.

**Evidence to record:**
- Init order
- Context resolver invocation counts (per app-load vs per mount)
- Cross-plugin value visibility

**Answer format:** Per sub-question.

**Recommendation:** Codify the exact init order in the plugin authoring guide. Auth plugin's token availability to preferences/bot plugins depends on this.

**Implications:**
- If `client.init` runs per component: every plugin needs a guard against duplicate setup (contradicts the "no singleton guards" rule; would need to change the rule)
- If `client.context` Phase 1 runs per mount: dynamic imports run repeatedly; performance hit; different pattern

**Report location:** `client-verification/v2-v-07-plugin-context/report.md`

---

### V2-V-08 — Floating controller behavior

**Spec reference:** Coralite guide §7 (`:host-context` note), Client Spec §2.4, floating plugin spec (C-INFRA-27/28)

**Question:** Does the floating controller's `open` return a close handle? Does `signal` in the open options abort and close the surface? Does polymorphic type registration work when extensions call `floating.register`? Does motion CSS keyed off `data-floating-motion` apply in Light DOM with `@layer`?

**Sub-questions:**

1. `floating.open('dropdown', { reference, content, signal })` returns a close handle whose `.close()` closes the surface?
2. If `signal.abort()` fires, does the surface close and clean up listeners?
3. Calling `floating.register('custom', config)` from an extension's `client.init` — does that custom type then work in `floating.open('custom', ...)`?
4. `data-floating-motion="fade-in"` on the surface element — does `styles/floating.css` `[data-floating-motion="fade-in"] { animation: ... }` apply?
5. `@layer floating` — does it apply on top of Light DOM? Does the surface render on top of the `@layer components` styles used elsewhere?
6. Does `prefers-reduced-motion: reduce` skip the animation?

**Method:** Scratch app with the floating plugin installed. One surface opened with an explicit signal that gets aborted. One surface opened with a custom type. CSS inspected via devtools.

**Evidence to record:**
- Close handle behavior
- Signal abort → close
- Custom type works
- Animation applies, respects reduced-motion
- Layer ordering in devtools

**Answer format:** Boolean per sub-question.

**Recommendation:** If polymorphic registration doesn't work: extensions declare their types at build time instead of runtime; scope change to V2-37 and V2-38.

**Implications:**
- If custom type registration fails: extension authoring guide changes; extensions ship their floating types as build-time config
- If motion CSS doesn't apply: motion moves into the controller's inline style; less editable; bigger task

**Report location:** `client-verification/v2-v-08-floating-controller/report.md`

---

### V2-V-09 — Store nested writes

**Spec reference:** Coralite guide §10 (Global State), Client Spec §1.6

**Question:** Does `store` allow writes to nested keys, or must the top-level key be replaced? Does `store.subscribe('ui.activeRail', cb)` work, or only top-level?

**Sub-questions:**

1. `store.ui.activeRail = 'chat'` — does the template re-render?
2. Does `store.subscribe('ui.activeRail', cb)` fire?
3. Does `store.subscribe('ui', cb)` fire?
4. Are subscribers to `ui` notified when `ui.activeRail` changes?
5. Does `store.ui = { ...store.ui, activeRail: 'chat' }` (whole-key replace) trigger the same subscribers?
6. Does writing to an undefined nested path throw, or silently succeed?

**Method:** Scratch component with getter reading `store.ui.activeRail`. Buttons toggle between nested write and whole-key replace. Log subscriber fires.

**Evidence to record:**
- Which writes trigger which subscribers
- Which writes trigger re-renders

**Answer format:** Per sub-question.

**Recommendation:** Codify the required pattern. If only whole-key replace works, every store task uses `store.ui = { ...store.ui, x: y }` and no nested writes are allowed.

**Implications:**
- If nested writes don't work: all store writes use spread pattern; add a helper `updateStore('ui', patch)` to V2-08
- If nested writes work but don't notify: dangerous silent bug; forbid nested writes by authoring rule

**Report location:** `client-verification/v2-v-09-store-nested/report.md`

---

### V2-V-10 — SQLite migration with composite PK and partial index

**Spec reference:** Coralite guide §15 (SSG, incremental), storage plugin spec (C-V-G, C-INFRA-9)

**Question:** Does the SQLite WASM backend accept a migration adding a table with a composite primary key plus a partial index atomically with existing migrations?

**Sub-questions:**

1. Migration `0001_init.sql` creates `read_state` with `PRIMARY KEY (user_id, room_id)` — does the migration succeed?
2. A second migration creates `starred_items` (no longer needed, but a similar table with composite PK + partial index like `CREATE INDEX idx_x ON t(a) WHERE b IS NOT NULL`) — does it succeed?
3. Do migrations run atomically (all-or-nothing)?
4. Does `PRAGMA foreign_keys = ON` persist across migrations?
5. Can a migration add a column to an existing table without dropping the table?
6. Does OPFS persistence survive across page reloads in Chromium, Firefox, and Safari (where OPFS is available)?

**Method:** Scratch app with two migrations. Run once. Verify tables exist. Reload. Verify tables persist.

**Evidence to record:**
- Migration success/failure
- Table schemas via `PRAGMA table_info`
- Index existence via `PRAGMA index_list`
- OPFS persistence across reload in each browser

**Answer format:** Per sub-question.

**Recommendation:** If OPFS doesn't persist in one browser, that browser gets a warning banner "storage will not persist across sessions" or falls back to in-memory with a notice.

**Implications:**
- If migrations fail: schema is redesigned; every storage-dependent task shifts
- If OPFS is unreliable: consider IndexedDB-only fallback

**Report location:** `client-verification/v2-v-10-sqlite-migration/report.md`

---

### V2-V-11 — Socket reconnect listener

**Spec reference:** Coralite guide §13 (Plugins), Client Spec §4.2 (deep linking), operator console reconciliation pattern

**Question:** Does `socket.onReconnect(cb)` fire after subscription re-establishment completes? Is the callback invoked on every transition from disconnected to connected?

**Sub-questions:**

1. Boot → socket connects → `onReconnect` fires on the *initial* connection, or only on reconnects? (Expected: only reconnects, not initial.)
2. Kill the network → socket disconnects → restore network → socket reconnects → `onReconnect` fires *after* subscriptions are re-established?
3. During a fast disconnect-reconnect (< 100ms), does `onReconnect` still fire, or is it missed?
4. Multiple listeners: do all registered `onReconnect` callbacks fire, or just the last registered one?
5. Does `onReconnect` return an unsubscribe function?
6. Does `signal.abort()` unsubscribe?

**Method:** Scratch app with a socket plugin pointed at a local echo server. Simulate disconnect via `devtools → offline` and via closing the server. Log `onReconnect` fires.

**Evidence to record:**
- Fire counts per scenario
- Timing (before or after subscription restore)
- Multiple-listener behavior

**Answer format:** Per sub-question.

**Recommendation:** If `onReconnect` fires only after subscriptions are restored, the reconciliation pattern for the operator console and every bot refresh works as designed. If it fires before, add a `socket.waitForSubscriptions()` step.

**Implications:**
- If it fires before subscription restore: reconciliation refetches may race with subscription-based events. Add a delay or a `socket.ready` promise.
- If it misses fast reconnects: use polling as a fallback in reconciliation

**Report location:** `client-verification/v2-v-11-socket-reconnect/report.md`

---

### V2-V-15 — Cross-platform webview parity

**Spec reference:** Client Spec §19 (Cross-Platform), §3 (Accessibility)

**Question:** Do Coralite components, WASM modules (CoreCrypto, SQLite), `@floating-ui/dom`, and Service Worker APIs work identically across WKWebView (iOS), Android WebView (Chrome kernel), WebView2 (Windows), WKWebView (macOS), WebKitGTK (Linux), and Chrome/Firefox/Safari on the web?

**Sub-questions:**

1. Does `content-visibility: auto` (used by `lists.bind` in `'auto'` mode; not used in `'window'` mode but worth knowing) work in all target webviews? If not, does `'window'` mode behave identically across all?
2. Does `crypto.subtle` (used for OPRF, AES-GCM, HKDF) produce identical outputs across all target webviews?
3. Does `WebAssembly.instantiate` for CoreCrypto succeed in all target webviews? What's the cold-start time per platform?
4. Does `WebAssembly.instantiate` for SQLite succeed in all target webviews?
5. Does `@floating-ui/dom`'s `autoUpdate` produce identical placement results across all target webviews?
6. Do Service Workers work in WKWebView (iOS, macOS)? What are the restrictions?
7. Does `AbortSignal` work identically across all target webviews? Does `signal.aborted` reflect state correctly?
8. Does `crypto.getRandomValues` work in all target webviews? Does it work in the background (when the app is backgrounded)?
9. Does `Intl.DateTimeFormat`, `Intl.RelativeTimeFormat`, `Intl.NumberFormat` produce consistent output across all target webviews? (Locale data may differ per OS version.)

**Method:** Deploy a test page to each target platform via Capacitor/Tauri wrappers (mocked in Phase A). Run an automated suite that exercises each sub-question. Collect results per platform.

**Evidence to record:**
- Matrix of pass/fail per sub-question per platform
- Performance numbers (WASM cold-start, `crypto.subtle` op time)
- Any platform-specific quirks

**Answer format:** Per sub-question per platform.

**Recommendation:** If any target platform fails a critical capability (crypto, WASM), the target is excluded from v1 or the failing capability is disabled for that target.

**Implications:**
- If WKWebView fails a critical WASM op: iOS is delayed
- If WebKitGTK fails: Linux is delayed
- If Service Workers don't work in WKWebView: offline-first features are weaker on iOS; note in the app

**Report location:** `client-verification/v2-v-15-webview-parity/report.md`

---

### V2-V-16 — Native test infrastructure

**Spec reference:** Client Spec §22 (Plugin Inventory), Execution standards §10.10

**Question:** What native test automation setup is viable across iOS, Android, macOS, Windows, and Linux? What are the CI runner requirements, costs, and setup times?

**Sub-questions:**

1. **iOS:** Does Appium + WebdriverIO successfully automate a Capacitor-wrapped webview app on an iOS Simulator? On a physical iOS device?
2. **Android:** Does Appium + WebdriverIO successfully automate a Capacitor-wrapped webview app on an Android Emulator? On a physical device?
3. **macOS:** Does `tauri-driver` + WebDriver automate a Tauri app? What are the driver requirements?
4. **Windows:** Does `tauri-driver` + WebDriver automate a Tauri app on WebView2?
5. **Linux:** Does `tauri-driver` + WebDriver automate a Tauri app on WebKitGTK?
6. **CI runners:** Are GitHub-hosted runners sufficient, or are self-hosted runners required for iOS and/or macOS?
7. **Cost:** What's the estimated monthly cost for running each platform's test suite once per day?
8. **Setup time:** How long does it take to provision each platform's test harness?

**Method:** Provision a minimal Capacitor and Tauri project. Attempt to run the tooling for each platform. Document what works, what fails, and what it costs.

**Evidence to record:**
- Setup steps per platform
- CI runner config per platform
- Monthly cost estimates
- Any platform where automation is not viable

**Answer format:** Per sub-question.

**Recommendation:** V2-00e is scoped by this report. If iOS automation requires a self-hosted Mac mini, that's a procurement task. If Linux automation is unreliable, Linux tests run manually before release.

**Implications:**
- If iOS/Android automation is not viable: native platforms ship with manual QA only; V2-00e simplifies
- If CI costs exceed budget: nightly tests only, not per-PR

**Report location:** `client-verification/v2-v-16-native-testing/report.md`

---

### V2-V-17 — Extension SDK current state

**Spec reference:** Client Spec §26 (Extension System), Continuation Guide §6

**Question:** What does `@atoll/extend` (or its current form) currently export? What does it provide? What's missing for the plan to build against it?

**Sub-questions:**

1. What does `@atoll/extend` (or the current extension SDK) export? List every named export.
2. Does it provide `defineExtension`, `defineCommand`, `defineSetting`, `defineTrigger`, `validate`?
3. Does it provide the `ExtensionCtx` interface described in Client Spec §26.4? Which fields are present? Which are missing?
4. Does it validate build-time? Client Spec §26.13 describes 9 validation checks (route uniqueness, slot resolution, listener/emitter match, event schema match, circular slot mounts, rail order, scope key consistency, duplicate action icons, component tag resolution). Which are implemented?
5. Does it provide lifecycle hooks `onRegister`, `onActivate`, `onDeactivate`?
6. Does it provide slots (§26.6)?
7. Does it provide public events with schema validation (§26.7)?
8. Does it provide session types (§26.8)?
9. Does it provide preferences with `ext:` prefixing (§26.9)?
10. Does it provide storage (§26.10)?
11. Does it provide fetch with `transport: 'proxy' | 'direct' | 'auto'` (§26.11)?
12. Does it provide the vocabulary command (§26.15)?
13. What's the current version and `hostApi` range it exposes?
14. What's the extension registration plugin's API? How does it integrate with Coralite's plugin system?
15. Are there working example extensions in the repo we can reference?

**Method:** Read the `@atoll/extend` source. Inventory its exports. Attempt to build a minimal "hello world" extension against it. Note every failure.

**Evidence to record:**
- Complete export list
- Missing capability list
- Version and host API range
- Working example extensions
- Time to build a hello-world extension

**Answer format:** Per sub-question, plus a summary "SDK readiness" verdict: **complete**, **usable with gaps**, or **skeleton only**.

**Recommendation:** If the SDK is complete or usable with gaps: V2-37 and V2-38 are scoped as-is. If skeleton only: add 3–5 SDK-completion tasks to the plan before the extension phase.

**Implications:**
- If the SDK is skeleton-only: the extension phase adds 3–5 tasks, the plan's critical path extends by ~3–5 sessions
- If the SDK has structural issues: the client plan for extensions is redesigned; cost is a full re-scope of Phase N
- If the SDK is complete: Phase N can start earlier than planned

**Report location:** `client-verification/v2-v-17-extension-sdk/report.md`

---

## 4. Phase acceptance criteria

The phase is complete when:

1. All 14 verification tasks have a report at their expected path.
2. `client-verification.md` has been updated with one "canonical fact" section per task, summarizing the answer to each question.
3. Any task that revealed a framework bug, missing feature, or contract violation has a corresponding entry in `client-coralite-feedback.md` (for Coralite issues) or a bug report to the appropriate team (server team for endpoint issues, bot team for `packages/bot` issues, SDK team for `@atoll/extend` issues).
4. The critical-path questions (V2-V-01, V2-V-02, V2-V-03, V2-V-15, V2-V-17) all have definitive answers.
5. No downstream phase begins until all 14 reports are merged and the "Implications" section of each is reviewed.

---

## 5. What this unlocks

- **Phase B (Setup)** begins immediately after Phase A merges.
- **Phase C (Foundation)** begins after Phase B.
- **The critical-path tasks in Phases C–I** each cite one or more of these 14 facts as their "Verified Context" block. If a fact is missing, the task cannot be authored.
- **Phases P and Q (Platform capabilities + build pipelines)** depend on V2-V-15 and V2-V-16 to know what's actually buildable and testable.

---

## 6. Deferred from this phase

- **V2-V-12, V2-V-13, V2-V-14** (capsule prerequisites: dynamic mounting, Shadow DOM CSP, bot command encryption) — deferred to v2 with capsules.
- **Coralite ML/LLM behavior** — not applicable, no ML in v1.
- **Performance benchmarking** — deferred; not gating.
- **Load testing** — deferred; not gating for a self-hosted single-deployment app.

---

**End of Phase A.**

---

## Ready for Phase B?

Say "yes" and I'll write `02-phase-b-setup.md` (V2-00b, V2-00c, V2-00d, V2-00e), or tell me what to adjust in Phase A first.

## User

Yes.

## DeepSeek

---

## Amendment note — Coralite 1.5.0 verification (2026-11-28)

The framework was upgraded from 1.3.1 to **1.5.0** and `coralite-scripts` was removed.
Phase 0.1 (`packages/ui` + `packages/design`) already satisfies part of this phase against real code:

- `defineComponent`, static components, slots, `style`/CSS scoping, `coralite check`, `mode:'testing'`,
  and `data-testid` behaviour are exercised by the first primitives and the login screen.
- Confirmed 1.5.0 findings, now recorded in `docs/plan/authoring-rules.md`:
  - getters receive `({ state })`, not `state` (`CORALITE-E105`);
  - parent → child attribute changes do not re-render the child after hydration;
  - `[hidden] { display: none !important; }` is required;
  - production builds strip `data-testid` unless `CORALITE_PRESERVE_TESTID=true`.
- V2-V-01…17 must be marked satisfied only for the behaviours exercised by the design instance.
  Remaining verification items stay open until the real app exists.

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-V-01…17; V2-V-17 SDK peer check.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

Verification reports are at `client-verification/v2-v-*/report.md`; canonical facts are summarised in
`client-verification.md`. V2-V-17 is **PASS (usable with gaps)**. V2-V-08 and V2-V-05 are **PARTIAL**.
The remaining eleven tasks are **DEFERRED** — they require scratch apps, plugins, devices or CI
runners that are not available in this environment. Under the phase acceptance criteria Phase A is
not complete; starting Phase B is an explicit risk acceptance.
