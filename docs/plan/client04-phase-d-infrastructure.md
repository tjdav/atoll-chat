# Phase D — Infrastructure

**File:** `spec/phases/04-phase-d-infrastructure.md`
**Tasks:** 11
**Purpose:** Build the rendering infrastructure every UI phase depends on. Floating controller, router, deep linking, app lifecycle, 27 UI primitives, capabilities consumption, socket connection.
**Dependencies:** Phase C merged. All twelve plugins functional. Store, contexts, and chat plugin available.

---

## 1. Phase outcome

When Phase D is done, the app has:

- A unified floating type system (popovers, dropdowns, sheets, modals, tooltips, context menus, pickers) driven by `@floating-ui/dom` through one controller.
- In-page routing via query params with deep-link inputs.
- Deep-link reception from universal links (iOS), app links (Android), custom schemes (Tauri), and URL params (web).
- App lifecycle awareness (foreground/background/memory warnings).
- Twenty-seven UI primitives with JSON schemas, a11y contracts, and mobile-ready behavior.
- Full server capability consumption including socket URL and auth endpoint.
- A WebSocket connection that authenticates via `POST /sockudo/auth`, subscribes to the user and room channels, dispatches events, reconnects with backoff, and pauses/resumes with app lifecycle.

The phase ends with a chat message sent from one simulated client arriving at another via the socket. That's the smoke test: two Playwright contexts, each authenticated, both subscribed, one sends, the other receives. No message rendering yet — the test just confirms the socket delivered the event to the right subscriber.

If Phase D is done wrong, every UI phase inherits the bugs. The floating controller is used by every surface. The router is used by every navigation. The primitives are used by every component. The socket is used by every real-time feature.

---

## 2. Prerequisites

From Phase A:

- **V2-V-08** — floating controller behavior (informs V2-11's design)
- **V2-V-11** — socket reconnect timing (informs V2-36a and V2-36b)

From Phase C:

- All plugins registered in order: `auth`, `storage`, `sync`, `preferences`, `i18n`, `icons`, `platform`, `secure-storage`, `chat`
- Store functional with actions
- Contexts declared (`roomContext`, `themeContext`)

From external:

- Server's `/capabilities` endpoint returns `sockudo_url`, `sockudo_app_key`, `sockudo_auth_endpoint`
- Server's `/sockudo/auth` endpoint is functional
- Sockudo is running and accepting WebSocket connections

---

## 3. Wave structure

**Wave 1** — Independent infrastructure (4 tasks, parallel):

- V2-11 Floating plugin
- V2-07 Router plugin
- V2-02d Deep linking plugin
- V2-02e App lifecycle plugin

**Wave 2** — Primitives (4 tasks, parallel, depend on V2-11):

- V2-15a Form input primitives (8)
- V2-15b Display primitives (8)
- V2-15c Interactive overlay primitives (5)
- V2-15d Media and status primitives (6)

**Wave 3** — Capabilities and socket (3 tasks, sequential):

- V2-36 Capabilities consumption
- V2-36a Socket reconnect listener
- V2-36b Socket plugin

---

## 4. Wave 1 — Independent infrastructure

---

### V2-11 Floating plugin

**Size:** L
**Spec reference:** Client Spec §2.4 (Floating UI), §5.3 (Z-index tiers), Coralite guide §13 (Plugins), Continuation Guide §7.7 (C-INFRA-27/28 floating facts)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── floating/
│   │       ├── types.js                 (type registry defaults)
│   │       ├── controller.js            (open/close/toggle controller)
│   │       ├── focus.js                 (focus modes)
│   │       ├── dismiss.js               (dismiss handlers)
│   │       ├── motion.js                (enter/exit animation)
│   │       ├── backdrop.js              (backdrop element management)
│   │       ├── z-index.js               (tier lookup)
│   │       └── virtual-element.js       (cursor/caret anchored element)
│   └── plugins/
│       └── floating-plugin.js
├── src/styles/
│   └── floating.css                     (motion keyframes, base surface, backdrop)
```

**Requirements:**

1. **`types.js`** — declares nine built-in types. Each type has: placement, offset, padding, motion (enter/exit/duration/easing), dismiss rules, backdrop, arrow, focus mode, role, aria attributes, z-index tier.

   ```js
   export const types = {
     tooltip: {
       placement: 'top', offset: 6, padding: 4,
       motion: { enter: 'fade-in', exit: 'fade-out', duration: 80 },
       dismiss: ['escape', 'pointer-leave', 'blur'],
       delay: { show: 400, hide: 100 },
       backdrop: 'none', arrow: true,
       focus: 'preserve', role: 'tooltip', zIndex: 'tooltip'
     },
     dropdown: {
       placement: 'bottom-start', offset: 4, padding: 4,
       motion: { enter: 'slide-down', exit: 'slide-up', duration: 120 },
       dismiss: ['escape', 'click-outside', 'blur', 'select'],
       backdrop: 'none', arrow: false,
       focus: 'roving', role: 'menu', zIndex: 'dropdown'
     },
     popover: {
       placement: 'bottom-start', offset: 8, padding: 8,
       motion: { enter: 'fade-scale-in', exit: 'fade-scale-out', duration: 120 },
       dismiss: ['escape', 'click-outside', 'blur'],
       backdrop: 'none', arrow: true,
       focus: 'trap', role: 'dialog', zIndex: 'popover'
     },
     autocomplete: {
       placement: 'bottom-start', offset: 6, padding: 4,
       motion: { enter: 'fade-in', exit: 'fade-out', duration: 90 },
       dismiss: ['escape', 'blur', 'select', 'empty'],
       backdrop: 'none', arrow: false,
       focus: 'preserve', role: 'listbox', zIndex: 'autocomplete'
     },
     contextmenu: {
       placement: 'cursor', offset: 0, padding: 4,
       motion: { enter: 'fade-scale-in', exit: 'fade-scale-out', duration: 100 },
       dismiss: ['escape', 'click-outside', 'blur', 'select'],
       backdrop: 'none', arrow: false,
       focus: 'roving', role: 'menu', zIndex: 'contextmenu'
     },
     picker: {
       placement: 'bottom-start', offset: 8, padding: 8,
       motion: { enter: 'slide-up', exit: 'slide-down', duration: 140 },
       dismiss: ['escape', 'click-outside'],
       backdrop: 'none', arrow: false,
       focus: 'preserve', role: 'dialog', zIndex: 'picker'
     },
     sheet: {
       placement: 'bottom', offset: 0, padding: 0,
       motion: { enter: 'slide-up', exit: 'slide-down', duration: 220 },
       dismiss: ['escape', 'backdrop-click', 'drag-down'],
       backdrop: 'dim', arrow: false,
       focus: 'trap', role: 'dialog', zIndex: 'sheet', modal: true
     },
     modal: {
       placement: 'center', offset: 0, padding: 0,
       motion: { enter: 'fade-scale-in', exit: 'fade-scale-out', duration: 160 },
       dismiss: ['escape', 'backdrop-click'],
       backdrop: 'dim', arrow: false,
       focus: 'trap', role: 'dialog', zIndex: 'modal', modal: true
     },
     drawer: {
       placement: 'right', offset: 0, padding: 0,
       motion: { enter: 'slide-left', exit: 'slide-right', duration: 200 },
       dismiss: ['escape', 'click-outside'],
       backdrop: 'none', arrow: false,
       focus: 'trap', role: 'dialog', zIndex: 'drawer'
     }
   }

   export function resolveType(name, overrides) {
     const base = types[name]
     if (!base) throw new Error(`Unknown floating type: ${name}`)
     return overrides ? { ...base, ...overrides } : base
   }
   ```

2. **`controller.js`** — the runtime. Exposes:
   ```js
   floating.open(typeName, { reference, content, overrides, signal, onClose })
   floating.close(id)
   floating.closeAll({ type })
   floating.toggle(typeName, opts)
   floating.isOpen(typeName, reference)
   floating.config(typeName)
   floating.register(name, config)
   ```

   Internally:
   - One `computePosition` call per surface (via `@floating-ui/dom`)
   - `autoUpdate` started on open, torn down on close (via `signal`)
   - Middleware: `flip`, `shift`, `arrow` (from `@floating-ui/dom`)
   - Focus management per `focus` mode
   - Dismiss handlers per `dismiss` array
   - Backdrop element per `backdrop` value
   - z-index from `z-index.js` tier

3. **`focus.js`** — four modes:
   - `preserve` — leave focus where it was (autocomplete, picker, tooltip)
   - `trap` — focus trap: first/last element cycling, escape reverts to reference (modal, sheet, popover, drawer)
   - `roving` — arrow-key navigation between items, Home/End (dropdown, contextmenu)
   - `none` — no focus management

   Return focus to the reference element on close when the type has `focus: trap` or `focus: roving`.

4. **`dismiss.js`** — handlers:
   - `escape` — keydown Escape closes
   - `click-outside` — click outside the surface and reference closes
   - `blur` — focus leaves the surface and reference closes
   - `select` — clicking an item with `[data-dismiss]` closes
   - `empty` — fires when the surface has no items (autocomplete with no matches)
   - `drag-down` — touch drag down past threshold (mobile sheets)
   - `backdrop-click` — click on the backdrop closes
   - `pointer-leave` — pointer leaves the reference and surface (tooltip)

5. **`motion.js`** — adds `data-floating-motion="<enter-name>"` on open, swaps to exit on close, removes the element after animation ends. Checks `prefers-reduced-motion: reduce` and removes instantly.

6. **`backdrop.js`** — manages the backdrop element (one per surface, appended to a host container in the plugin). `dim` uses `rgba(0,0,0,0.4)`. `blur` uses `backdrop-filter: blur(4px)`.

7. **`z-index.js`** — a tiered scale. Reads from CSS variables `--z-tooltip`, `--z-dropdown`, etc. (defined in V2-00c tokens).

8. **`virtual-element.js`** — `virtualElementFromPoint(x, y)` returns a plain object with `getBoundingClientRect()` that returns a zero-size rect at `(x, y)`. Used for context menus and caret-anchored autocomplete.

9. **`floating.css`** — all motion keyframes and base styles under `@layer floating`:
   ```css
   @layer floating {
     [data-floating-surface] {
       position: absolute;
       background: var(--surface-2);
       border-radius: var(--radius-md);
       box-shadow: var(--shadow-2);
       border: 1px solid var(--border-1);
       outline: none;
     }

     [data-floating-motion="fade-in"] { animation: fade-in var(--motion-duration-normal) var(--motion-ease-out) }
     [data-floating-motion="fade-out"] { animation: fade-out var(--motion-duration-normal) var(--motion-ease-in-out) }
     [data-floating-motion="fade-scale-in"] { animation: fade-scale-in var(--motion-duration-normal) var(--motion-ease-out) }
     [data-floating-motion="fade-scale-out"] { animation: fade-scale-out var(--motion-duration-normal) var(--motion-ease-in-out) }
     [data-floating-motion="slide-up"] { animation: slide-up var(--motion-duration-normal) var(--motion-ease-out) }
     [data-floating-motion="slide-down"] { animation: slide-down var(--motion-duration-normal) var(--motion-ease-in-out) }
     [data-floating-motion="slide-left"] { animation: slide-left var(--motion-duration-normal) var(--motion-ease-out) }
     [data-floating-motion="slide-right"] { animation: slide-right var(--motion-duration-normal) var(--motion-ease-in-out) }

     @keyframes fade-in { from { opacity: 0 } to { opacity: 1 } }
     @keyframes fade-out { from { opacity: 1 } to { opacity: 0 } }
     @keyframes fade-scale-in { from { opacity: 0; transform: scale(0.96) } to { opacity: 1; transform: scale(1) } }
     @keyframes fade-scale-out { from { opacity: 1; transform: scale(1) } to { opacity: 0; transform: scale(0.96) } }
     @keyframes slide-up { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: translateY(0) } }
     @keyframes slide-down { from { opacity: 1; transform: translateY(0) } to { opacity: 0; transform: translateY(8px) } }
     @keyframes slide-left { from { opacity: 0; transform: translateX(-16px) } to { opacity: 1; transform: translateX(0) } }
     @keyframes slide-right { from { opacity: 1; transform: translateX(0) } to { opacity: 0; transform: translateX(-16px) } }

     [data-floating-backdrop] { position: fixed; inset: 0; z-index: var(--z-modal); background: rgba(0, 0, 0, 0.4) }
     [data-floating-arrow] { position: absolute; width: 8px; height: 8px; background: inherit; border: inherit; border-right: 0; border-bottom: 0; transform: rotate(45deg) }
   }
   ```

10. **`floating-plugin.js`** — plugin. `client.init` registers the default types. `client.context` exposes the controller. State is held in the plugin closure (`pluginContext.__floating_state__`).

11. **Register in `coralite.config.js`** after `router`.

**Constraints:**

- Do not migrate existing callers (there are none — this is the first floating plugin).
- Do not add a top-level API like `positionFloating`. The old API is dead.
- Do not add animation configuration per component. Motion is part of the type.
- Do not add per-component positioning CSS.
- Do not add a `prefers-reduced-motion` check in every consumer — the controller handles it.

**Acceptance criteria:**

1. `floating.open('tooltip', { reference, content })` shows a tooltip 6px above the reference.
2. `floating.open('modal', { content })` shows a centered modal with a dim backdrop.
3. `Escape` closes tooltips, dropdowns, popovers, modals, sheets, drawers, context menus.
4. `click-outside` closes everything except tooltips (which use pointer-leave).
5. Focus returns to the reference on close for trap/roving types.
6. Motion plays on open; `prefers-reduced-motion: reduce` skips it.
7. Multiple surfaces stack: a dropdown inside a modal renders above the modal.
8. `signal.abort()` closes the surface.
9. `floating.register('custom', config)` from a scratch plugin enables `floating.open('custom', ...)`.
10. `click-outside` on a nested dropdown doesn't close the parent modal.

**Verification steps:**

```bash
pnpm test:batch infrastructure --grep "floating"
# Test each type: open, dismiss, focus, motion
# Test nesting
# Test signal abort
```

**Out of scope:**

- The five overlay primitives (V2-15c — they wrap the controller).
- Any consumer of the controller (all future phases).
- Custom surface types from extensions (added by extension tasks).
- The floating API from the old spec (`positionFloating`) — explicitly dead.

**Notes for future readers:**

The type registry is the load-bearing abstraction. Every floating surface in the app is one of nine types, plus whatever extensions register. Consumers write `floating.open('dropdown', { reference, content })` and get consistent positioning, motion, dismissal, focus, and z-index without writing any of it.

The type is resolved at open time, not at registration time. This means an extension can register `atoll:color-picker` with `{ ...types.popover, role: 'dialog', motion: { enter: 'fade-in' } }` and get a customized popover. The override is shallow-merged over the base type.

The controller is stateful. Every open surface gets an ID. `close(id)` targets a specific surface. `closeAll({ type })` closes all of a type. This lets a nested context menu be dismissed without closing the parent modal.

`prefers-reduced-motion` is checked once per open. If reduced, motion is skipped (element appears/disappears instantly). This is the only way to make the check reliable — checking on every frame would be slow, and checking at CSS level would require duplicating the media query in every keyframe.

---

### V2-07 Router plugin

**Size:** M
**Spec reference:** Coralite guide §4 (Pages and Routing), Client Spec §4.1 (Pages), §4.2 (In-Page Routing)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── router/
│   │       ├── parse.js                (query param parsing)
│   │       ├── history.js              (pushState/back wrapping)
│   │       └── deep-link.js            (deep-link input handling)
│   └── plugins/
│       └── router-plugin.js
```

**Requirements:**

1. **URL scheme** — in-page routing via query params:
   ```
   /app.html?rail=<extensionId>&detail=<route>&id=<selectionId>
   ```
   All params optional. Rail derived from detail when absent.

2. **`parse.js`** — parses `window.location.search` into `{ rail, detail, id, ...extra }`. The `extra` object captures additional params (`messageId`, `sentenceIndex`, etc.) used by individual extensions.

3. **`history.js`** — wraps `history.pushState` and `history.back` with an internal stack tracker. Fires a `routechange` callback on `popstate` and `pushState`.

4. **`deep-link.js`** — accepts deep-link inputs:
   - Web: `window.location.search` on initial load and on `popstate`
   - Capacitor: `App.addListener('appUrlOpen', ...)` (registered by lifecycle plugin — see V2-02e)
   - Tauri: `deepLink.onOpenUrl(...)` (registered by lifecycle plugin)
   
   Deep-link parser normalizes the incoming URL to the same `{ rail, detail, id, ...extra }` shape. The router doesn't know about deep-link URLs specifically — it just receives `{ rail, detail, id }` and navigates.

5. **`router-plugin.js`** exposes:
   ```js
   {
     router: {
       navigate: (route, params = {}) => void,   // pushes new state
       back: () => void,                          // history.back
       replace: (route, params = {}) => void,     // replaceState
       getCurrentRoute: () => { rail, detail, id, ...extra },
       getActiveRail: () => string | null,
       subscribe: (cb, { signal }) => unsubscribe
     }
   }
   ```

6. **Route ownership** — every route is owned by exactly one extension. The router resolves ownership via `extensions.ownerOfRoute(detail)`. Duplicate routes are a build error (caught in V2-37 extension registration).

7. **Boot behavior** — on init, the router:
   - Parses the current URL.
   - If no `rail`/`detail`, defaults to `{ rail: 'chat' }`.
   - Writes `store.ui.activeRail` via `actions.setActiveRail`.
   - Fires one `subscribe` callback.
   
   On `popstate`:
   - Re-parses the URL.
   - Updates `store.ui.activeRail` if changed.
   - Fires the subscriber callback.

8. **Writing the store** — every `navigate` and `back` updates `store.ui.activeRail`. This is how the rail highlight stays in sync with the URL.

9. **`navigate` guards** — an extension can register a `beforeNavigate` callback that returns `false` to cancel or a string to redirect. Used for unsaved-changes warnings.

10. **Register in `coralite.config.js`** after `store`, before `floating`.

**Constraints:**

- Do not implement file-based routing here. That's for `pages/` files served by Coralite, not for in-page routing inside `app.html`.
- Do not add a `Route` component or `navigate() => element` pattern. The router is state, not rendering. Extensions listen and update their own UI.
- Do not synchronize the URL via `store.ui.activeRail` — the URL is the source of truth, the store mirrors it.
- Do not add guards beyond `beforeNavigate`. Complex navigation logic belongs in extensions.

**Acceptance criteria:**

1. `router.navigate('chat', { id: 'r_1' })` pushes `?rail=chat&detail=chat&id=r_1` and fires subscribers.
2. `router.back()` pops the history and fires subscribers with the previous route.
3. `router.getActiveRail()` returns the current rail from the URL.
4. `router.getCurrentRoute()` returns `{ rail, detail, id, ...extra }`.
5. Writing to `store.ui.activeRail` directly does NOT change the URL — URL is authoritative.
6. A deep-link URL `atoll://app/chat/r_1` parsed by `deep-link.js` produces `{ rail: 'chat', detail: 'chat', id: 'r_1' }` and navigates.
7. Calling `beforeNavigate` returns `false` cancels the navigation.
8. Initial boot parses the URL and sets `store.ui.activeRail`.

**Verification steps:**

```bash
pnpm test:batch infrastructure --grep "router"
# Test each navigation action
# Test popstate handling
# Test deep-link parsing
# Test guards
```

**Out of scope:**

- File-based routing for `pages/` (Coralite's job)
- Route ownership resolution (extension plugin's job — V2-37)
- UI rendering of rails and detail panels (Phase F)
- Actual deep-link listener registration (V2-02e — lifecycle plugin wires these)

**Notes for future readers:**

The router doesn't render anything. It's state. Components read `router.getCurrentRoute()` in `client()` to know where they are, and subscribe to changes. This is different from file-based routing (which Coralite handles), where each route maps to a page file.

The reason to keep URL and store in sync (with URL as the source of truth) is browser history. If the store could override the URL, back button would be broken. The rule is: URL changes → store updates. Store changes → URL doesn't (extensions call `router.navigate` to change the URL, which then updates the store).

Deep-link parsing is separated because deep-link URLs have different formats per platform (universal links, custom schemes, query params) but normalize to the same internal shape. The router doesn't need to know where the URL came from — just that it received `{ rail, detail, id }`.

---

### V2-02d Deep linking plugin

**Size:** S
**Spec reference:** Coralite guide §13 (Plugins), Client Spec §19.5 (Deep Linking)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── deep-link/
│   │       ├── parse-universal.js       (universal link / app link parsing)
│   │       ├── parse-scheme.js          (custom scheme parsing)
│   │       └── normalize.js             (canonical shape)
│   └── plugins/
│       └── deep-link-plugin.js
```

**Requirements:**

1. **Incoming deep-link shapes:**
   - **Web:** `?rail=chat&detail=chat&id=r_1&messageId=m_x` (query params on `app.html`)
   - **iOS Universal Link:** `https://chat.atoll.example/app?rail=chat&detail=chat&id=r_1` (parsed by Capacitor's `App.addListener('appUrlOpen')` — listener registered by V2-02e)
   - **Android App Link:** same as iOS
   - **Tauri Custom Scheme:** `atoll://app/chat/r_1?messageId=m_x` (parsed by `tauri-plugin-deep-link` — listener registered by V2-02e)
   - **Push notification:** `{ deepLink: '?rail=chat&detail=chat&id=r_1' }` in payload

2. **`parse-universal.js`** — extracts path and query params from a URL:
   ```js
   export function parseUniversal(urlString) {
     const url = new URL(urlString)
     const path = url.pathname  // '/app'
     const params = Object.fromEntries(url.searchParams)
     return { path, params }
   }
   ```

3. **`parse-scheme.js`** — extracts path and query params from a custom scheme URL:
   ```js
   export function parseScheme(urlString) {
     const match = urlString.match(/^atoll:\/\/([^?]*)(?:\?(.*))?$/)
     if (!match) return null
     const [, path, query] = match
     const params = Object.fromEntries(new URLSearchParams(query ?? ''))
     return { path, params }
   }
   ```

4. **`normalize.js`** — converts both shapes to the canonical form the router expects:
   ```js
   export function normalize({ path, params }) {
     // Path can be '/app/chat/r_1' or 'app/chat/r_1' or '/app'
     // Canonical form: rail/detail/id from path OR query params
     const pathParts = path.replace(/^\/?(app\/)?/, '').split('/').filter(Boolean)
     return {
       rail: params.rail ?? pathParts[0] ?? null,
       detail: params.detail ?? pathParts[1] ?? null,
       id: params.id ?? pathParts[2] ?? null,
       ...params
     }
   }
   ```

5. **`deep-link-plugin.js`** exposes:
   ```js
   {
     deepLink: {
       // Called by the lifecycle plugin when a URL arrives
       receive: (urlString, source) => Promise<void>,
       // Called by the push plugin when a notification is tapped
       receivePush: (deepLinkString) => Promise<void>
     }
   }
   ```

   `receive` normalizes and calls `router.navigate`. It also deduplicates: if the same URL arrives twice within 1 second, ignore the second.

6. **Boot behavior** — on `client.init`, parse `window.location.search` and pass to `router.navigate` (or let the router handle it — the router already parses `window.location.search` on boot; deep linking is only for external URLs that arrive after boot).

7. **Auth flow edge case** — if the deep link arrives before the user is authenticated, queue it in sessionStorage. After successful auth, replay it.

8. **Register in `coralite.config.js`** after `router`.

**Constraints:**

- Do not register the actual platform listeners here. The lifecycle plugin (V2-02e) receives platform events and calls `deepLink.receive(url, source)`.
- Do not parse URLs that don't match the expected scheme/domain. Universal links must start with the configured domain. Custom schemes must start with `atoll://`.
- Do not navigate if the URL is malformed. Log a warning and ignore.

**Acceptance criteria:**

1. `deepLink.receive('https://chat.atoll.example/app?rail=chat&detail=chat&id=r_1')` navigates to the chat.
2. `deepLink.receive('atoll://app/chat/r_1?messageId=m_x')` navigates to the chat with `messageId` in extra params.
3. `deepLink.receive('garbage')` logs a warning and does nothing.
4. Two identical URLs within 1 second produce one navigation.
5. A deep link arriving before auth is queued and replayed after login.
6. `deepLink.receivePush('?rail=chat&detail=chat&id=r_1')` navigates.

**Verification steps:**

```bash
pnpm test:batch infrastructure --grep "deep link"
# Test each URL shape
# Test dedup
# Test auth queue
```

**Out of scope:**

- Registering platform URL listeners (V2-02e)
- Push notification integration (V2-132)
- Universal link file configuration (`apple-app-site-association`, `assetlinks.json`) — done by V2-55 for platform builds
- Custom scheme registration in OS config — done by V2-55/V2-56

**Notes for future readers:**

The deep-link plugin is deliberately thin. It receives a URL string from an external source (lifecycle plugin, push plugin), parses it, and hands the normalized params to the router. It doesn't know how the URL arrived.

The auth-queue behavior handles a common mobile scenario: user taps a notification before the app has completed login. The deep link arrives, gets queued, and after login the app is already at the right room. Without this, the user taps a notification and lands on the auth gate, then has to find the room manually.

The dedup window of 1 second handles iOS/Android's tendency to fire the same deep link multiple times (once from the OS, once from the app lifecycle, once from the notification). Without dedup, the user would see the navigation happen twice.

---

### V2-02e App lifecycle plugin

**Size:** S
**Spec reference:** Coralite guide §13 (Plugins), Client Spec §19 (Cross-Platform), §19.4 (Privacy Screen)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── lifecycle/
│   │       ├── web.js                   (visibilitychange, pagehide, pageshow)
│   │       ├── capacitor.js             (App.addListener wrappers)
│   │       └── tauri.js                 (tauri-plugin-window wrappers)
│   └── plugins/
│       └── lifecycle-plugin.js
```

**Requirements:**

1. **Interface** (per Client Spec §2.6):
   ```js
   {
     lifecycle: {
       onForeground: (cb) => unsubscribe,
       onBackground: (cb) => unsubscribe,
       onMemoryWarning: (cb) => unsubscribe,
       isForeground: () => boolean,
       currentState: 'foreground' | 'background' | 'unknown'
     }
   }
   ```

2. **`web.js`** — web implementation:
   - `onForeground` → `document.addEventListener('visibilitychange', ...)` when `document.visibilityState === 'visible'`
   - `onBackground` → same listener when `'hidden'`
   - `onMemoryWarning` → no-op (web has no such signal)
   - `isForeground` → `document.visibilityState === 'visible'`

3. **`capacitor.js`** — Capacitor implementation:
   - `onForeground` → `App.addListener('resume', cb)`
   - `onBackground` → `App.addListener('pause', cb)`
   - `onMemoryWarning` → `App.addListener('appStateChange', ...)` — Capacitor doesn't expose memory warnings directly; treat `pause` on iOS as a memory hint
   - `isForeground` → tracked state from the last `resume`/`pause` event, initialised to `true` on mount
   - **Also registers:** `App.addListener('appUrlOpen', ...)` → calls `deepLink.receive(url, 'capacitor')`

4. **`tauri.js`** — Tauri implementation:
   - `onForeground` → `getCurrentWindow().onFocusChanged(({ payload }) => payload && cb())`
   - `onBackground` → same, when `payload` is `false`
   - `onMemoryWarning` → no-op
   - `isForeground` → `await getCurrentWindow().isFocused()`
   - **Also registers:** `onOpenUrl(cb)` → calls `deepLink.receive(url, 'tauri')`

5. **`lifecycle-plugin.js`** — picks the implementation based on `runtime`:
   ```js
   const runtime = platform.runtime  // 'web' | 'capacitor' | 'tauri'
   const impl = runtime === 'capacitor' ? await import('../lib/lifecycle/capacitor.js')
     : runtime === 'tauri' ? await import('../lib/lifecycle/tauri.js')
     : await import('../lib/lifecycle/web.js')
   ```

6. **Boot behavior** — plugin sets `state.currentState` and registers default listeners on init. `isForeground` reads the current state.

7. **Socket coordination** — the socket plugin (V2-36b) subscribes to `lifecycle.onBackground` and `lifecycle.onForeground` to pause/resume the WebSocket. This task does not implement that; it just provides the lifecycle events.

8. **Register in `coralite.config.js`** after `platform`.

**Constraints:**

- Do not implement pause/resume logic for the socket here — that's V2-36b's job.
- Do not add a "privacy screen on background" behavior here — that's V2-53.
- Do not add periodic polling of `document.visibilityState` — use the event.

**Acceptance criteria:**

1. `onForeground(cb)` fires when the tab regains focus (web).
2. `onBackground(cb)` fires when the tab loses focus (web).
3. `isForeground()` reflects the current state.
4. `currentState` returns `'foreground'` or `'background'`.
5. On Capacitor, the same behaviors work via `App.addListener`.
6. On Tauri, the same behaviors work via `getCurrentWindow().onFocusChanged`.
7. Abort signal cleanly unsubscribes.

**Verification steps:**

```bash
pnpm test:batch infrastructure --grep "lifecycle"
# Test each event fires
# Test state tracking
# Test signal abort
```

**Out of scope:**

- Socket pause/resume (V2-36b)
- Privacy screen on background (V2-53)
- Native deep-link listener registration on iOS/Android/Tauri — done by V2-02d-native in Phase P. In this task, only the plugin shell exists; the native listeners are no-ops on web.

**Notes for future readers:**

The lifecycle plugin is a small abstraction over three different platform APIs. On web, it's `visibilitychange`. On Capacitor, it's `pause`/`resume` events. On Tauri, it's `onFocusChanged`. The plugin normalizes them to `onForeground`/`onBackground`/`onMemoryWarning`.

The socket plugin uses `onBackground` to close the WebSocket gracefully (freeing the connection slot on the server) and `onForeground` to reconnect. Without this, the app would keep the WebSocket open while backgrounded — wasting server resources and draining battery on mobile.

On iOS specifically, `pause` fires when the app goes to background, but the OS may kill the app shortly after. The socket plugin's reconnect logic (V2-36b) handles this via `onReconnect` firing on the initial reconnection after cold boot.

---

## 5. Wave 2 — Primitives

All four primitive tasks follow the same pattern: one component file per primitive, one JSON schema per primitive, one a11y contract per primitive. The schemas are used by the Bobtail Engine for capsule generation (v2) and by the extension system for validation.

---

### V2-15a Form input primitives

**Size:** L
**Spec reference:** Client Spec §7.1 (Primitives), §12 (Composer)

**Deliverables (8 primitives + 8 schemas):**

```
packages/app/
├── src/
│   ├── components/
│   │   └── primitives/
│   │       ├── ui-button.html
│   │       ├── ui-input.html
│   │       ├── ui-textarea.html
│   │       ├── ui-checkbox.html
│   │       ├── ui-switch.html
│   │       ├── ui-radio.html
│   │       ├── ui-select.html
│   │       └── ui-slider.html
│   └── ...
├── schemas/
│   ├── ui-button.json
│   ├── ui-input.json
│   ├── ui-textarea.json
│   ├── ui-checkbox.json
│   ├── ui-switch.json
│   ├── ui-radio.json
│   ├── ui-select.json
│   └── ui-slider.json
```

**Requirements:**

Each primitive ships with:
- A `.html` component file
- A JSON schema at `schemas/ui-<name>.json`
- An a11y contract (documented in the component file's JSDoc)
- Mobile-ready behavior (44×44 tap target minimum, appropriate `inputmode` for text inputs)

**Per-primitive specification:**

**`<ui-button>`**
- Attributes: `label` (string, required), `variant` ('primary' | 'secondary' | 'danger', default 'primary'), `disabled` (boolean, default false), `type` ('button' | 'submit', default 'button'), `loading` (boolean, default false)
- Events: `click` (native button click)
- A11y: proper `role`, `disabled` reflected as `aria-disabled`, `loading` shows spinner and sets `aria-busy`
- Touch target: 44px min height

**`<ui-input>`**
- Attributes: `label`, `type` ('text' | 'email' | 'password' | 'number' | 'tel' | 'search'), `value`, `placeholder`, `disabled`, `required`, `error`, `autocomplete`, `inputmode`
- Events: `input` (native), `change` (native)
- A11y: label associated via `for`/`id`, `error` linked via `aria-describedby`, `aria-invalid` set when error present
- Touch target: 44px min height

**`<ui-textarea>`**
- Attributes: `label`, `value`, `placeholder`, `rows` (default 3), `maxlength`, `disabled`, `required`, `error`
- Events: `input`, `change`
- Auto-resize based on content
- A11y: same as input

**`<ui-checkbox>`**
- Attributes: `label`, `checked`, `disabled`, `indeterminate`, `value`
- Events: `change` with `{ checked }` detail
- A11y: proper `role="checkbox"`, `aria-checked`, keyboard toggle (Space)
- Touch target: 44px

**`<ui-switch>`**
- Attributes: `label`, `checked`, `disabled`
- Events: `change` with `{ checked }` detail
- A11y: `role="switch"`, `aria-checked`, keyboard toggle
- Touch target: 44px

**`<ui-radio>`**
- Attributes: `label`, `name`, `value`, `checked`, `disabled`
- Events: `change` with `{ value }` detail
- A11y: `role="radio"`, `aria-checked`, arrow-key navigation within a group
- Group coordination: radios with the same `name` de-select each other

**`<ui-select>`**
- Attributes: `label`, `options` (array of `{ value, label }`), `value`, `disabled`, `placeholder`
- Events: `change` with `{ value }` detail
- Opens a dropdown via `floating.open('dropdown', ...)`
- A11y: `role="combobox"`, `aria-expanded`, arrow keys, Enter/Space, typeahead
- Touch: native select on mobile if possible (via `<select>` fallback when `runtime === 'capacitor'` or `runtime === 'tauri'`)

**`<ui-slider>`**
- Attributes: `label`, `min` (default 0), `max` (default 100), `step` (default 1), `value`, `disabled`
- Events: `input`, `change` with `{ value }` detail
- A11y: `role="slider"`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`, keyboard arrows
- Touch: native feel on mobile (large thumb, drag support)

**JSON schema per primitive** (example for `ui-button`):
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://atoll.chat/schemas/ui-button.json",
  "title": "ui-button",
  "type": "object",
  "properties": {
    "label": { "type": "string" },
    "variant": { "type": "string", "enum": ["primary", "secondary", "danger"], "default": "primary" },
    "disabled": { "type": "boolean", "default": false },
    "type": { "type": "string", "enum": ["button", "submit"], "default": "button" },
    "loading": { "type": "boolean", "default": false }
  },
  "required": ["label"]
}
```

**Constraints (all primitives):**

- Every primitive uses `formAssociated: true` where it participates in forms (input, textarea, checkbox, switch, radio, select, slider).
- Every primitive supports dark mode via tokens (no hardcoded colors).
- Every primitive respects `prefers-reduced-motion` for any transition.
- Every primitive is keyboard accessible.
- Every primitive emits `focus`, `blur`, `change` (where applicable) via standard DOM events.
- No inline styles. All styling in scoped `<style>` block.
- Every primitive is mobile-ready — touch targets ≥ 44×44, appropriate `inputmode`, long-press alternatives where needed.

**Acceptance criteria:**

1. Each primitive renders correctly on web, iOS (Capacitor), Android (Capacitor), macOS/Windows/Linux (Tauri).
2. Each primitive passes `@axe-core/playwright` on its own.
3. Each primitive accepts and emits its documented events.
4. Each primitive's JSON schema validates a well-formed example.
5. `<ui-button>` fires `click` when activated by keyboard (Enter/Space) and pointer.
6. `<ui-select>` opens a floating dropdown, allows keyboard selection, closes on selection.
7. `<ui-switch>`, `<ui-checkbox>`, `<ui-radio>` all work with keyboard.
8. `<ui-input>` with `type="number"` uses `inputmode="numeric"` on mobile.
9. Touch targets are ≥ 44×44 (verifiable via computed styles).
10. All primitives render correctly in dark mode (`data-theme="dark"` on `<html>`).

**Verification steps:**

```bash
pnpm test:batch primitives --grep "form inputs"
# Playwright test per primitive: render, interact, assert emitted events
# @axe-core test per primitive
# Screenshots per primitive in both themes
```

**Out of scope:**

- The `setting-field` dispatcher (V2-24, uses these primitives)
- The bot settings UI (V2-24)
- The auth form (V2-48a — uses these primitives)
- Any other consumer

**Notes for future readers:**

The primitives are the app's design system. Every button in the app is `<ui-button>`. Every input is `<ui-input>`. This means a change to the button's variant colors is a one-line change in the component, and every button in the app updates.

The JSON schemas are used by two consumers:
1. **The Bobtail Engine (v2)** — validates AI-generated `<ui-*>` usage.
2. **Extension build-time validation (V2-37, V2-38)** — validates extension settings field types.

Neither consumer ships in v1, but the schemas ship now so they're ready when those consumers land.

The mobile-readiness work is not a separate task — it's part of each primitive's contract. A button that only responds to `:hover` fails mobile. A select that only responds to `click` fails touch. A slider that only responds to arrow keys fails touch. Each primitive's acceptance criteria explicitly includes mobile behavior.

---

### V2-15b Display primitives

**Size:** L
**Spec reference:** Client Spec §7.1 (Primitives)

**Deliverables (8 primitives + 8 schemas):**

`ui-text`, `ui-divider`, `ui-card`, `ui-stack`, `ui-badge`, `ui-chip`, `ui-timestamp`, `ui-skeleton`.

**Requirements:**

**`<ui-text>`**
- Attributes: `size` ('xs' | 'sm' | 'base' | 'lg' | 'xl' | '2xl', default 'base'), `weight` ('normal' | 'medium' | 'semibold' | 'bold', default 'normal'), `color` ('primary' | 'muted' | 'accent' | 'danger', default 'primary'), `align` ('left' | 'center' | 'right'), `as` ('span' | 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', default 'span'), `truncate` (boolean)
- Slots: default (text content)
- Supports `{{ token }}` binding via a `value` attribute when used inside a template
- A11y: proper semantic element via `as`

**`<ui-divider>`**
- Attributes: `orientation` ('horizontal' | 'vertical', default 'horizontal'), `color` (token name, default '--divider')
- A11y: `role="separator"`

**`<ui-card>`**
- Attributes: `elevation` ('0' | '1' | '2' | '3', default '1'), `padding` ('none' | 'sm' | 'md' | 'lg', default 'md'), `radius` ('sm' | 'md' | 'lg', default 'md')
- Slots: `header`, default, `footer`
- A11y: no specific role (presentational container)

**`<ui-stack>`**
- Attributes: `direction` ('row' | 'column', default 'column'), `gap` ('0' | '1' | '2' | '3' | '4' | '6' | '8'), `align` ('start' | 'center' | 'end' | 'stretch'), `justify` ('start' | 'center' | 'end' | 'space-between' | 'space-around'), `wrap` (boolean)
- Slots: default
- A11y: no role

**`<ui-badge>`**
- Attributes: `label` (string), `variant` ('success' | 'warning' | 'danger' | 'info' | 'neutral', default 'neutral'), `dot` (boolean — render a dot instead of text)
- A11y: `role="status"` when dynamic, `aria-label` for dot-only

**`<ui-chip>`**
- Attributes: `label`, `selected` (boolean), `removable` (boolean), `icon` (icon name), `variant` ('default' | 'accent')
- Events: `click`, `remove` (when `removable` and user removes)
- A11y: `role="button"` when clickable, `aria-pressed` when `selected`

**`<ui-timestamp>`**
- Attributes: `datetime` (ISO 8601), `format` ('time' | 'date' | 'relative' | 'full', default 'time'), `size` ('xs' | 'sm' | 'base')
- A11y: `<time datetime="...">` with visible text
- Relative format updates on a 60-second tick

**`<ui-skeleton>`**
- Attributes: `variant` ('text' | 'circle' | 'rectangle', default 'text'), `width`, `height`, `lines` (for text, default 1)
- A11y: `aria-hidden="true"` (decorative)
- Animation respects `prefers-reduced-motion`

**JSON schemas** follow the same shape as `ui-button` (attributes, types, defaults, required).

**Constraints (all primitives):**

- All use design tokens (no hardcoded values).
- Dark mode support.
- No inline styles.
- Mobile-ready (no hover-only behaviors that break touch).

**Acceptance criteria:**

1. Each primitive renders correctly across themes and platforms.
2. Each passes `@axe-core/playwright`.
3. `<ui-text>` renders proper semantic element per `as` attribute.
4. `<ui-card>` renders slots correctly (header, default, footer).
5. `<ui-stack>` respects direction, gap, align, justify.
6. `<ui-badge>` renders dot variant without text.
7. `<ui-chip>` removable fires `remove` event on the remove button.
8. `<ui-timestamp>` updates relative format every minute.
9. `<ui-skeleton>` has `aria-hidden="true"`.
10. All primitives accept `{{ token }}` binding via attributes.

**Verification steps:**

```bash
pnpm test:batch primitives --grep "display"
# Screenshots per primitive in both themes
# @axe-core test per primitive
```

**Out of scope:**

- `<ui-icon>` (part of V2-15d)
- Consumers of these primitives (all future phases)

**Notes for future readers:**

`<ui-text>` is the most complex because it must support the `{{ token }}` binding. When used as `<ui-text>{{ messageCount }} messages</ui-text>`, Coralite renders the text token before the component mounts. When used as `<ui-text value="{{ messageCount }}">`, the component reads the `value` attribute. Both forms work.

The `as` attribute for `<ui-text>` is what makes it a semantic typography component rather than a styling one. `<ui-text as="h1" size="2xl">Welcome</ui-text>` renders an `<h1>` styled with the 2xl size token. This matters for a11y — screen readers use heading levels to navigate.

`<ui-timestamp>` updating relative time matters for chat UX. "2m ago" needs to become "3m ago" without the user reloading. The 60-second tick is a small timer in the component's `client()`, cleared on disconnect.

---

### V2-15c Interactive overlay primitives

**Size:** M
**Spec reference:** Client Spec §7.1 (Primitives), §2.4 (Floating UI)

**Deliverables (5 primitives + 5 schemas):**

`ui-tooltip`, `ui-disclosure`, `ui-sheet`, `ui-toast`, `ui-context-menu`.

**Requirements:**

These primitives wrap the floating controller (V2-11). Each one is a thin Coralite component that owns a trigger element and a floating surface.

**`<ui-tooltip>`**
- Attributes: `content` (string), `placement` ('top' | 'bottom' | 'left' | 'right', default 'top'), `delay` (number, ms)
- Slots: default (the trigger element)
- Behavior: on hover/focus of trigger, opens `floating.open('tooltip', ...)`. On leave/blur, closes.
- A11y: `role="tooltip"` on the surface, `aria-describedby` on the trigger

**`<ui-disclosure>`**
- Attributes: `open` (boolean), `summary` (string)
- Slots: `summary` (optional override), default (content)
- Uses native `<details>`/`<summary>` under the hood
- A11y: native `<details>` semantics
- Not a floating surface — it's a native disclosure

**`<ui-sheet>`**
- Attributes: `open` (boolean), `title` (string), `dismissible` (boolean, default true)
- Slots: `header`, default, `footer`
- Behavior: opens `floating.open('sheet', ...)` when `open` is true. Closes when user dismisses.
- On desktop, uses `modal` type instead (adapts via `platform.viewport`)
- A11y: `role="dialog"`, `aria-labelledby` pointing to title

**`<ui-toast>`**
- Not a standalone element. This is an emitter/manager.
- Exposes `toast.show({ message, variant, duration })` via a global singleton pattern
- Actually — since toasts need to be triggered from anywhere, this is implemented as a small manager that renders a toast container at the app root. The plugin manages the queue.
- A11y: `role="status"`, `aria-live="polite"`

**`<ui-context-menu>`**
- Attributes: none directly
- Slots: default (menu items)
- Used imperatively: `contextMenu.open({ x, y, items })` where items are `[{ id, label, icon?, onSelect }]`
- Opens `floating.open('contextmenu', { reference: virtualElementFromPoint(x, y), ... })`
- A11y: `role="menu"`, roving focus, arrow keys, Enter/Space activates item

**JSON schemas** as before.

**Constraints:**

- All use the floating controller — no custom positioning.
- Mobile-ready: context menu opens on long-press (mobile) or right-click (desktop).
- Toast queue is bounded (max 3 visible, oldest dismissed).
- Sheet adapts to mobile/desktop via `platform.viewport`.

**Acceptance criteria:**

1. `<ui-tooltip>` opens on hover after the delay, closes on leave.
2. `<ui-disclosure>` toggles using native `<details>` behavior.
3. `<ui-sheet>` opens a floating sheet, dismisses on escape/backdrop-click.
4. `toast.show({ message: 'test' })` renders a toast that auto-dismisses after duration.
5. Toast queue holds max 3 simultaneously.
6. `<ui-context-menu>` opens at cursor position on right-click (desktop) and long-press (mobile).
7. All pass `@axe-core/playwright` when open.
8. All respect dark mode.

**Verification steps:**

```bash
pnpm test:batch primitives --grep "overlay"
# Playwright test per primitive, including dismissal
```

**Out of scope:**

- The floating controller itself (V2-11)
- Any consumer

**Notes for future readers:**

`<ui-tooltip>` is the only overlay primitive that wraps a trigger element. All the others are directly controlled via attribute or imperative API. This is because tooltips attach to their trigger — you can't have a tooltip without something to point at.

`<ui-disclosure>` uses native `<details>`/`<summary>`. This is deliberate — the native element handles keyboard, screen reader announcement, and open/close state without any JavaScript. A custom disclosure would need to replicate all of that.

The toast manager is a singleton. Toasts are ephemeral and global. They render at a fixed position at the top of the screen (below safe area on mobile). `toast.show()` is the API; `toast.dismiss(id)` is rarely used but available.

---

### V2-15d Media and status primitives

**Size:** M
**Spec reference:** Client Spec §7.1 (Primitives), §5.4 (Icons)

**Deliverables (6 primitives + 6 schemas):**

`ui-profile`, `ui-profile-group`, `ui-image`, `ui-progress`, `ui-icon`, `ui-spinner`.

**Requirements:**

**`<ui-profile>`**
- Attributes: `user-id`, `src` (image URL, optional), `initial` (fallback initial, optional), `color` (fallback background color, optional), `size` ('xs' | 'sm' | 'md' | 'lg' | 'xl', default 'md'), `shape` ('circle' | 'square', default 'circle'), `status` ('online' | 'offline' | 'away' | null)
- Behavior: renders the image if `src` is present; otherwise renders a colored circle with the initial
- A11y: `role="img"`, `aria-label` derived from user context

**`<ui-profile-group>`**
- Attributes: `users` (JSON array of `{ id, src?, initial?, color? }`), `max` (default 3), `size` (default 'md')
- Renders up to `max` profiles overlapping; if more, shows `+N` badge
- A11y: `role="group"`, `aria-label="N users"`

**`<ui-image>`**
- Attributes: `src`, `alt`, `fit` ('cover' | 'contain' | 'fill', default 'cover'), `aspect` (e.g. '1/1', '16/9'), `loading` ('eager' | 'lazy', default 'lazy'), `radius`
- Behavior: lazy loads via native `loading="lazy"`. Shows a low-quality placeholder if the source is a `blob:` from an encrypted attachment (populated in the attachment tasks).
- A11y: `alt` required unless `role="presentation"`

**`<ui-progress>`**
- Attributes: `value` (0-max), `max` (default 100), `variant` ('default' | 'success' | 'warning' | 'danger'), `size` ('sm' | 'md', default 'md')
- A11y: `role="progressbar"`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`
- Respects `prefers-reduced-motion` for the fill animation

**`<ui-icon>`**
- Attributes: `name` (icon name from registry), `state` ('outline' | 'filled', default 'outline'), `size` ('xs' | 'sm' | 'md' | 'lg' | 'xl', default 'md'), `color` (token name)
- Behavior: calls `icons.get(name, state)` and renders the SVG
- A11y: `aria-hidden="true"` by default; `role="img"` with `aria-label` when `label` attribute is set

**`<ui-spinner>`**
- Attributes: `size` ('sm' | 'md' | 'lg', default 'md'), `color` (token name, default '--accent-500')
- A11y: `role="status"`, `aria-label="Loading"`
- Respects `prefers-reduced-motion` (static spinner or no animation)

**JSON schemas** as before.

**Constraints:**

- `<ui-image>` must handle `blob:` URLs (from attachment decryption) transparently.
- `<ui-icon>` must fall back gracefully if the icon name isn't registered (log warning, render nothing).
- All primitives are mobile-ready.

**Acceptance criteria:**

1. `<ui-profile>` renders an image when `src` present, colored initial otherwise.
2. `<ui-profile-group>` renders overlapping profiles with +N badge when exceeding max.
3. `<ui-image>` lazy loads, respects aspect ratio, handles `blob:` URLs.
4. `<ui-progress>` updates `aria-valuenow` on `value` change.
5. `<ui-icon>` renders correct SVG per `name` and `state`.
6. `<ui-spinner>` respects reduced-motion.
7. All pass `@axe-core/playwright`.
8. All render correctly in dark mode.

**Verification steps:**

```bash
pnpm test:batch primitives --grep "media status"
# Screenshots per primitive in both themes
```

**Out of scope:**

- The icon registry implementation (V2-06)
- Attachment URL resolution (later phase)
- Any consumer

**Notes for future readers:**

`<ui-profile>` is the avatar primitive used throughout the app. It's deliberately independent of the chat plugin — it accepts `src`, `initial`, and `color` as attributes rather than a `user-id` that requires lookup. This means any parent can render a profile without needing to resolve display names. The chat plugin's `getAvatar()` returns `{ fileId, color, initial }` which the caller passes to `<ui-profile>`.

`<ui-image>` handling `blob:` URLs is critical for attachments. When the attachment decrypt task produces a `blob:` URL, that URL is passed to `<ui-image src="blob:...">`. The browser natively handles `blob:` URLs in `<img>` tags — no special handling needed on the component. But the component must not attempt to prefetch or cache-decrypt blob URLs (they're already decrypted).

`<ui-icon>` is the only primitive that reads from a plugin context (`icons`). This is acceptable — the icons plugin is loaded at boot and available everywhere. No bridging through state.

---

## 6. Wave 3 — Capabilities and socket

---

### V2-36 Capabilities consumption

**Size:** S
**Spec reference:** Server Spec §8.1 (GET /capabilities), Client Spec §4.7 (boot sequence)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── capabilities/
│   │       ├── fetch.js               (GET /capabilities)
│   │       └── validate.js            (shape validation)
│   └── plugins/
│       └── capabilities-plugin.js
```

**Requirements:**

1. **Fetch on boot** — `GET /capabilities` (unauthenticated). Parse the response. Store in `store.capabilities` via `actions.setCapabilities`.

2. **Validate** — ensure the response has the expected shape. If the version is incompatible (major version mismatch), show a "Server incompatible" error and halt boot. If the response is missing required fields, log a warning and use defaults.

3. **Expose** — the plugin exposes:
   ```js
   {
     capabilities: {
       get: () => Capabilities,
       has: (feature) => boolean    // checks a boolean capability flag
     }
   }
   ```

4. **Boot ordering** — this plugin's `client.init` must run before the socket plugin (V2-36b), which reads `capabilities.get().sockudo_url`. The plugin registers before socket in `coralite.config.js`.

5. **Register in `coralite.config.js`** after `preferences`.

**Constraints:**

- Do not authenticate the capabilities request. It's public.
- Do not cache capabilities across sessions. Re-fetch on every boot (it's a small payload and the server may have changed).
- Do not block the entire boot sequence on capabilities failure — if the fetch fails, log and use minimal defaults so the user can still see the auth gate.

**Acceptance criteria:**

1. On boot, `GET /capabilities` fires and populates `store.capabilities`.
2. `capabilities.get()` returns the parsed object.
3. `capabilities.has('calling')` returns `true`/`false` per the capability value.
4. Server version mismatch triggers an error and halts boot with a clear message.
5. Network failure logs a warning and continues with minimal defaults.

**Verification steps:**

```bash
pnpm test:batch infrastructure --grep "capabilities"
# Mock server responses: valid, invalid, network failure
```

**Out of scope:**

- Actually using capabilities (V2-36b uses `sockudo_url`; other tasks read specific capabilities)
- Version negotiation logic beyond major-version check

**Notes for future readers:**

Capabilities is fetched without authentication. This is by design — it's a public endpoint that lets the client know what features the server supports before it has any credentials. The socket plugin, for example, needs `sockudo_url` before any user is logged in.

The boot sequence (Phase C, V2-35) fetches capabilities early. This task's plugin does the actual fetch and exposes the result. Future features that depend on capabilities read from `store.capabilities` (which the plugin populates) or call `capabilities.get()` for a live read.

---

### V2-36a Socket reconnect listener

**Size:** S
**Spec reference:** Coralite guide §13 (Plugins), Continuation Guide §7.7 (socket facts)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── socket/
│           └── reconnect.js           (state machine + listener API)
```

**Requirements:**

1. **Purpose** — a small module that tracks WebSocket connection state transitions and exposes a `onReconnect(cb)` subscription. Used by the socket plugin (V2-36b) and by any extension that needs to reconcile state after a reconnect.

2. **State machine** — states: `disconnected`, `connecting`, `connected`, `reconnecting`. Transitions:
   - `disconnected` → `connecting` when `connect()` is called
   - `connecting` → `connected` when the WebSocket `open` event fires
   - `connecting` → `disconnected` when `error`/`close` before open
   - `connected` → `reconnecting` when `close` fires
   - `reconnecting` → `connected` when a reconnect attempt succeeds
   - `reconnecting` → `disconnected` after max attempts

3. **`onReconnect(cb)`** — registers a callback. Fires on `reconnecting → connected`. **Does not fire on the initial `connecting → connected`.** The initial connection is a different event (handled internally by the socket plugin). `onReconnect` is exclusively for "we were connected, lost it, and got it back."

4. **Timing** — the callback fires **after** the socket has been re-established and subscriptions have been restored. The socket plugin is responsible for restoring subscriptions before notifying reconnect listeners. This means the socket plugin owns the ordering.

5. **API:**
   ```js
   createReconnectTracker({ maxAttempts, onStateChange }) → {
     state: () => 'disconnected' | 'connecting' | 'connected' | 'reconnecting',
     markConnecting: () => void,
     markConnected: (isInitial: boolean) => void,
     markDisconnected: () => void,
     onReconnect: (cb) => unsubscribe
   }
   ```

6. **Multiple listeners** — every registered callback fires. Returns an unsubscribe function.

7. **Signal abort** — no signal handling here (this module doesn't own subscriptions). Callers wire the unsubscribe to their own signal.

**Constraints:**

- This is a pure state machine module. No WebSocket code. The socket plugin (V2-36b) owns the actual socket.
- Do not expose the tracker outside the socket plugin's context. The tracker is internal to the socket plugin; extensions call `socket.onReconnect(cb)` which proxies to the tracker.

**Acceptance criteria:**

1. Initial `markConnecting` → `markConnected(true)` does not fire `onReconnect` listeners.
2. `markConnected(true)` → `markDisconnected` → `markConnecting` → `markConnected(false)` fires `onReconnect` once.
3. Multiple listeners all fire.
4. Unsubscribe removes the listener.
5. `state()` reflects the current state.
6. `maxAttempts` is respected — after max reconnects, state goes to `disconnected`.

**Verification steps:**

```bash
pnpm test:batch infrastructure --grep "reconnect tracker"
# Test state transitions in sequence
# Test multiple listeners
# Test unsubscribe
```

**Out of scope:**

- The actual WebSocket (V2-36b)
- The socket plugin's `onReconnect` proxy (V2-36b)
- Any extension consumer

**Notes for future readers:**

`onReconnect` being a distinct event from "connected" matters. The initial connection happens once at boot. Everything the app does on initial connect (fetch data, populate state) should not repeat on every reconnect. `onReconnect` is for "I might have missed events while offline, refetch state now." That's a different behavior.

The tracker is small (probably 60 lines) but it prevents a class of bug: code that runs on initial connect but should not run on reconnect, or vice versa. Having a clear state machine and a dedicated `onReconnect` event means the two behaviors stay separated.

The `maxAttempts` cap prevents runaway reconnection. The socket plugin supplies this value based on the capabilities (`socket.max_reconnect_attempts`, if the server exposes it) or a hardcoded default (say 10). After max attempts, the socket stays disconnected and the app shows a "reconnect" button.

---

### V2-36b Socket plugin

**Size:** L
**Spec reference:** Client Spec §4.2 (Boot, Socket), §6 (Sockudo integration), Server Spec §5.19 (Sockudo config), §8.1.6 (POST /sockudo/auth)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── socket/
│   │       ├── connection.js          (WebSocket lifecycle)
│   │       ├── auth.js                (POST /sockudo/auth)
│   │       ├── subscriptions.js       (channel subscription manager)
│   │       ├── dispatch.js            (event routing)
│   │       └── reconnect.js           (from V2-36a)
│   └── plugins/
│       └── socket-plugin.js
```

**Requirements:**

1. **WebSocket connection** — connect to `capabilities.sockudo_url` with app key `capabilities.sockudo_app_key`. Use `pusher-js` (Sockudo is Pusher-protocol compatible) or a hand-rolled WebSocket client.

   **Recommendation:** use `pusher-js`. It handles the Pusher v7 protocol, including the auth handshake, reconnect logic, and channel management. Re-implementing that is 500+ lines of protocol code that has edge cases.

   Install `pusher-js@8.4.0` (or the current version compatible with Sockudo).

2. **Auth** — every subscription needs a channel auth signature. Flow:
   - `pusher.channel(name)` creates a channel.
   - Pusher client sends `{ socket_id, channel_name }` to the configured auth endpoint.
   - Auth endpoint (`POST /sockudo/auth`) returns `{ auth: '<app_key>:<hmac>' }`.
   - Pusher client attaches the auth to the subscription request.

   The auth endpoint needs the user's session token (sent as `Authorization: Bearer <token>`). Configure `pusher-js`'s `channelAuthorization.headers` to include this.

3. **Auth endpoint override** — `pusher-js` normally POSTs to `/pusher/auth` on the same origin. Override via `channelAuthorization: { endpoint: capabilities.sockudo_auth_endpoint }`.

4. **Subscription management:**
   - On connection, subscribe to `private-user-{userId}`.
   - For each room the user is in (from `store.rooms`), subscribe to `private-room-{roomId}`.
   - On `room.member_added` or user joining a new room, subscribe to the new channel.
   - On user leaving a room, unsubscribe from that channel.
   - On reconnect, re-subscribe to all channels (Pusher handles this if you use `pusher.subscribe` consistently — it re-subscribes on reconnect automatically).

5. **Event dispatch** — the plugin exposes `socket.on(event, handler)` for a specific event name. Internally it subscribes to all channels and dispatches events by name to all handlers registered for that event.
   ```js
   socket.on('message.new', (payload) => {
     // Fires for both private-user-* and private-room-* channels
   })
   ```

6. **Channel-specific dispatch** — some events only arrive on one channel type (e.g., `read.sync` only on user channel; `message.new` on room channel). The plugin doesn't enforce this — it just dispatches by event name. Consumers know which events to expect.

7. **Reconnect integration** — use the tracker from V2-36a. On state transition to `connected` (initial or reconnect), fire appropriate callbacks. On `disconnected`, close the WebSocket and stop retrying.

8. **Lifecycle integration** — subscribe to `lifecycle.onBackground` (close the WebSocket gracefully) and `lifecycle.onForeground` (reconnect). This frees the server slot while backgrounded.

9. **The plugin exposes:**
   ```js
   {
     socket: {
       on: (event, handler) => unsubscribe,
       onReconnect: (cb) => unsubscribe,
       connected: () => boolean,
       subscribe: (channel) => void,
       unsubscribeChannel: (channel) => void,
       reconnect: () => void     // manual reconnect after failure
     }
   }
   ```

10. **Event type constants** — `src/lib/socket/events.js` defines the event names as constants:
    ```js
    export const ROOM_EVENTS = {
      MESSAGE_NEW: 'message.new',
      MESSAGE_EDITED: 'message.edited',
      MESSAGE_DELETED: 'message.deleted',
      REACTION_ADDED: 'reaction.added',
      REACTION_REMOVED: 'reaction.removed',
      ROOM_UPDATED: 'room.updated',
      ROOM_MEMBER_ADDED: 'room.member_added',
      ROOM_MEMBER_REMOVED: 'room.member_removed',
      EPOCH_UPDATED: 'epoch.updated',
      MLS_ADD_PENDING: 'mls.add_pending',
      MLS_REMOVE_STALE: 'mls.remove_stale',
      MLS_REMOVE_CONFIRMED: 'mls.remove_confirmed',
      CALL_STARTED: 'call.started',
      CALL_ENDED: 'call.ended',
      SESSION_CREATED: 'session.created',
      SESSION_UPDATED: 'session.updated',
      SESSION_DELETED: 'session.deleted',
      SESSION_OCCUPANCY: 'session.occupancy',
      READ_COUNT: 'read.count'
    }

    export const USER_EVENTS = {
      READ_SYNC: 'read.sync',
      ROOM_ORDER_SYNC: 'room_order.sync',
      DEVICE_ADDED: 'device.added',
      DEVICE_REVOKED: 'device.revoked',
      DEVICE_NAME_UPDATED: 'device.name_updated',
      SESSION_REVOKED: 'session.revoked',
      USER_UPDATED: 'user.updated',
      CALL_SIGNAL: 'call.signal',
      SESSION_SIGNAL: 'session.signal',
      MLS_WELCOME_READY: 'mls.welcome_ready',
      KT_SNAPSHOT: 'kt.snapshot',
      ACCOUNT_DISABLED: 'account.disabled',
      ACCOUNT_DELETED: 'account.deleted',
      ROOM_TRANSFER_INITIATED: 'room.transfer_initiated',
      ROOM_TRANSFER_ACCEPTED: 'room.transfer_accepted',
      ROOM_TRANSFER_CANCELLED: 'room.transfer_cancelled',
      PREFERENCE_UPDATED: 'preference.updated'
    }
    ```

11. **Boot integration** — the plugin's `client.init`:
    - Waits for `auth.isAuthenticated()` (if not authenticated, don't connect).
    - Reads `capabilities.sockudo_url`, `sockudo_app_key`, `sockudo_auth_endpoint`.
    - Creates the `pusher-js` instance.
    - Subscribes to the user channel.
    - Subscribes to all room channels from `store.rooms`.
    - Registers lifecycle handlers.

12. **Logout handling** — subscribe to `auth.onLogout` (a callback the auth plugin exposes). On logout, disconnect the socket, unsubscribe everything.

13. **Register in `coralite.config.js`** after `capabilities` and `lifecycle`.

**Constraints:**

- Do not connect before authentication. `auth.isAuthenticated()` must be true.
- Do not subscribe to channels the user doesn't belong to. Subscriptions are derived from `store.rooms`.
- Do not use the raw `pusher-js` API outside the plugin. All interactions go through the plugin context.
- Do not log the auth token, the app secret, or the raw Pusher auth response.
- Do not add presence channel support. Presence is refused per spec.

**Acceptance criteria:**

1. After auth completes, the WebSocket connects to `capabilities.sockudo_url`.
2. `POST /sockudo/auth` fires once per subscription with `{ socket_id, channel_name }`.
3. The user channel `private-user-{userId}` is subscribed.
4. Each room channel `private-room-{roomId}` for rooms in `store.rooms` is subscribed.
5. Events dispatched via `socket.on('message.new', handler)` fire when the server sends them.
6. On network disconnect, the socket reconnects with exponential backoff.
7. On reconnect, `socket.onReconnect(cb)` fires after subscriptions are restored.
8. On background, the socket closes gracefully.
9. On foreground, the socket reconnects.
10. On logout, the socket disconnects and all handlers are unsubscribed.
11. `socket.connected()` reflects the current state.
12. New room joins (from `store.rooms` update) subscribe the socket to the new channel.

**Verification steps:**

```bash
pnpm test:batch infrastructure --grep "socket plugin"
# Two Playwright contexts: both authenticated, both connected
# One sends a message, the other receives the event
# Simulate network disconnect, verify reconnect
# Simulate background/foreground, verify pause/resume
```

**Out of scope:**

- Message rendering (Phase I)
- Session signal handling (Phase K)
- Call signal handling (Phase K)
- Any consumer of socket events

**Notes for future readers:**

`pusher-js` is the pragmatic choice. It's a mature library that implements the Pusher v7 protocol, which is what Sockudo speaks. The alternative — hand-rolling the WebSocket protocol — is 500+ lines of state-machine code that has to handle reconnection, auth, subscription state, error handling, and edge cases (like subscribing before the connection is established, which pusher queues and processes on connect).

The `auth.js` wrapper around the Pusher auth flow is thin. It sets up the `channelAuthorization` config with the correct endpoint and headers. Pusher handles the actual subscription flow internally.

The connection is deliberately not established until auth is complete. This prevents a class of race conditions where the socket connects before the user is logged in and then attempts to subscribe to channels that require a user token.

The `onReconnect` semantics — fires only on reconnect, not initial connection — is important. Initial connection means "first time, load data." Reconnect means "I missed events while offline, refetch what changed." Different behaviors.

The lifecycle integration (pause/resume) is what makes the socket battery-friendly on mobile. Without it, the WebSocket stays open while the app is backgrounded, keeping the CPU awake and the radio active. On iOS especially, backgrounded apps get killed by the OS if they maintain long-lived connections. Pausing on background prevents that.

---

## 7. Phase acceptance criteria

The phase is complete when:

1. All eleven tasks have merged and passed their individual acceptance criteria.
2. `client-verification.md` has a Phase D section documenting:
   - The nine built-in floating types and their configuration
   - The 27 primitives and their schemas
   - The socket event constants (both room and user channels)
   - The lifecycle event names per platform
3. A two-client integration test passes:
   - Playwright opens two browser contexts
   - Both authenticate as different users
   - Both connect to the socket
   - Context A sends a message via `POST /rooms/:id/messages`
   - Context B receives `message.new` on the room channel within 2 seconds
4. `pnpm test:batch infrastructure` and `pnpm test:batch primitives` pass.
5. `pnpm --filter @atoll/app build` succeeds for all six platforms.
6. The hello-world page from Phase B still renders.
7. All primitives pass `@axe-core/playwright`.

---

## 8. What this unlocks

- **Phase E (Auth gate)** can begin. The auth gate uses `ui-input`, `ui-button`, `ui-text`, `ui-form-field` (which doesn't exist yet but is composed from these), floating surfaces for OPRF error toasts. All in place.
- **Phase F (Chat core)** can begin. The shell, conversation list, and message thread use `ui-*` primitives, `floating` for context menus, and `router` for navigation.
- **Phase G (Wrapper projects)** can begin — V2-55 and V2-56 need the capability detection and lifecycle plugins (both from this phase) but not the primitives.
- **Phase H (MLS)** can begin — crypto plugin needs the store, contexts, and lifecycle. All in place.
- **Phase I (Messaging features)** can begin — every messaging feature uses `ui-*` primitives and floating surfaces.
- **Phase K (Comms)** can begin — calls and sessions use floating for overlays, socket for signaling.
- **Phase M (Notifications)** can begin — in-app banner uses `ui-toast` and `floating`.

---

## 9. Deferred from this phase

- **`<ui-form-field>`** — a composed wrapper around label + input + error + hint. Not a primitive; it's composed from `ui-input`, `ui-text`, and layout. Added in Phase E (auth gate) as needed.
- **`<ui-list-row>`** — a composed row primitive. Added in Phase F (chat list) as needed.
- **`<ui-action-menu>`** — a composed context menu wrapper. Added in Phase I (message context menu) as needed.
- **Native deep-link listener registration** — V2-02d-native in Phase P. The deep-link parsing and routing is here; the native URL listeners are wired by the wrapper projects.
- **Native push notification token registration** — V2-50b and V2-50c in Phase P.
- **Socket event handlers** — the socket plugin dispatches events; the handlers are written per feature (message rendering in Phase I, session signaling in Phase K, etc.).
- **The `room-provider` and `theme-provider` components** — they use `provide` and are built by Phase F's shell task.
- **CSP configuration** — enabled in a later phase once we know all script/style/connect sources.

---

**End of Phase D.**

---

## Ready for Phase E?

Say "yes" and I'll write `05-phase-e-auth-gate.md` (V2-48a, V2-48b, V2-48c: login view, register view, recovery view). Phase E is small — three tasks, all sequential, all consuming the primitives and plugins already built. After Phase E, the app can actually authenticate a user end-to-end for the first time.

## User

Yes.

## DeepSeek

---

## Amendment note — plugin order and TURN (2026-11-28)

V2-69 (TURN credentials) moves from Phase K into this phase; it depends only on auth, platform,
and capabilities and unblocks Phase J P2P work. Biometrics (V2-51) and pickers (V2-54) join Level 1.
The canonical 34-plugin order is defined in V2-00b and enforced by the new V2-00g regression test.

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-69 moved here; V2-51, V2-54 added; V2-24 deleted; V2-10 migrations.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- Level 1 plugins at canonical positions 6–14 are implemented in `packages/app/src/plugins/`:
  auth, storeActions, router, floating, lifecycle, deepLink, turn, biometrics, pickers.
- **V2-69** is delivered as `turn-plugin.js` with `credentials()` returning
  `{ urls: string[], username, credential, ttl }`, shared by calls and P2P.
- **V2-51** is delivered as `biometrics-plugin.js` with `available`, `enrol`, `verify`,
  `failureCount`, `resetFailures` and `wipePIN`; web uses WebAuthn availability detection.
- **V2-54** is delivered as `pickers-plugin.js` with `file`, `image`, `camera`, `contact`; returns
  blobs, never paths.
- Auth derives the identity key from the OPAQUE `exportKey` using HKDF info `identity-ed25519-v1`.
- V2-00g now asserts config positions 0–14. Eight unit tests cover order and the new plugin APIs.
- Full OPAQUE flow, capability parsing and the read-state endpoint remain Phase E work.
