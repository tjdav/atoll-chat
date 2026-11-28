# Phase F — Chat Core

**File:** `spec/phases/06-phase-f-chat-core.md`
**Tasks:** 18
**Purpose:** Build the messenger shell, the chat surface (conversation list, message thread, composer), the slash command system, local messages, room creation and management, room ordering, nicknames, and the generated username flow. This is the phase where the app becomes usable as a chat client.
**Dependencies:** Phase E merged. Auth gate functional. A user can log in and is redirected to `app.html`.

---

## 1. Phase outcome

When Phase F is done, a user can:

1. Log in and land on the app shell with a rail (Chat, Calls, Settings), a conversation list, and a detail panel.
2. See their rooms in the conversation list, ordered by join date or manual order, with unread badges, typing indicators, draft indicators, and message previews.
3. Open a room and see the message thread, with day grouping, sticky headers, and all message types (own, other, local, tombstone).
4. Type and send messages (locally, without MLS yet — MLS lands in Phase H).
5. Trigger the slash palette by typing `/`, navigate it with keyboard, and execute core commands (`/help`, `/status`, `/theme`, `/leave`, `/whoami`).
6. See local messages (system voice, command output) rendered in the thread.
7. Create a room, add members (via invite link or username lookup), upload a room avatar, configure settings, reorder rooms, set nicknames, leave, delete, or transfer ownership.
8. Register with a generated username (4-word + 4-digit name) with a mandatory save screen.

This phase does not include MLS encryption (Phase H), attachments (Phase J), editing, reactions, replies, mentions, or disappearing messages (Phase I). A message sent in Phase F is a plaintext placeholder that Phase H will replace with MLS-encrypted content. The composer sends a "pending" message that renders optimistically in the thread, but the network send is deferred to Phase H when MLS exists.

This is deliberate — the chat shell needs to exist before MLS can be integrated into it. Building MLS first would mean building encryption for a UI that doesn't exist yet.

---

## 2. Prerequisites

From Phase D:

- All 27 primitives
- Floating controller
- Router
- Socket plugin (but not connected yet — connection happens when Phase H integrates MLS into the message send path)
- Lifecycle plugin
- Capabilities

From Phase E:

- Auth gate functional
- User can log in and is redirected to `/app.html`
- Session token in secureStorage

From Phase C:

- `chat` plugin (display name resolution)
- `sync` plugin
- `store` with actions
- `roomContext`, `themeContext`

From external:

- Server's `/rooms`, `/rooms/:id`, `/rooms/:id/members` endpoints functional
- Room-related endpoints for creation, invite links, room avatar, room settings, room ordering, nicknames
- (If MLS is not yet server-side, message endpoints can accept placeholder ciphertext)

---

## 3. Wave structure

**Wave 1** — Messenger shell (1 task, sequential, gates everything):

- V2-49 Messenger shell layout

**Wave 2** — Parallel foundational (4 tasks):

- V2-44 Conversation list
- V2-12 Command registry plugin
- V2-15 Local message library + rendering
- V2-16 `list-page-control`

**Wave 3** — Command UI (2 tasks, depend on V2-12):

- V2-13 Slash palette components
- V2-14 Core commands

**Wave 4** — Message thread (1 task, depends on Wave 2, 3):

- V2-45 Message thread

**Wave 5** — Composer (1 task, depends on Wave 3 and V2-45):

- V2-46 Composer

**Wave 6** — Room management (6 tasks, parallel where possible):

- V2-47a Room creation
- V2-47b Member management + display name resolution
- V2-47c Invite links + QR
- V2-47d Room settings drawer
- V2-47e Room avatar
- V2-47f Leave/delete/transfer

**Wave 7** — Personalization (3 tasks, parallel):

- V2-124 Room ordering
- V2-125 Nicknames
- V2-20 Username generation mode

---

## 4. Wave 1 — Messenger shell

---

### V2-49 Messenger shell layout

**Size:** M
**Spec reference:** Client Spec §6 (Layout), §7.4 (Shell), §6.7 (Header consolidation)

**Deliverables:**

```
packages/app/
├── src/
│   ├── pages/
│   │   └── app.html                      (messenger shell page)
│   ├── components/
│   │   ├── shell/
│   │   │   ├── messenger-shell.html      (root layout)
│   │   │   ├── rail-host.html            (registry-driven rail)
│   │   │   ├── list-host.html            (Panel 2 content area)
│   │   │   ├── detail-host.html          (Panel 3 content area)
│   │   │   ├── bottom-nav.html           (mobile-only nav)
│   │   │   ├── app-header.html           (top header, contextual)
│   │   │   ├── floating-overlay-host.html (renders floating surfaces)
│   │   │   ├── toast-host.html           (renders toasts)
│   │   │   └── error-boundary.html       (per-surface error fallback)
│   │   └── providers/
│   │       ├── theme-provider.html       (provides themeContext)
│   │       └── app-root.html             (boot orchestration)
│   └── plugins/
│       └── shell-plugin.js               (shell-specific boot)
```

**Requirements:**

1. **`app.html`** — the messenger page. Loads the full plugin set (all of Phase C plus Phase D's socket, lifecycle, floating, router, primitives). Structure:
   ```html
   <!DOCTYPE html>
   <html lang="en">
   <head>
     <meta charset="UTF-8">
     <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
     <title>{{ title }}</title>
   </head>
   <body>
     <app-root></app-root>
   </body>
   </html>
   ```

2. **`app-root.html`** — boot orchestration. In `client()`:
   - Call `auth.boot()`. If not authenticated, redirect to `/index.html`.
   - Call `sync.runUserScopedSync()`.
   - Fetch `GET /rooms` → populate `store.rooms` via `actions.setRooms`.
   - Fetch `GET /users/me/room-order` → populate `store.roomOrder`.
   - Fetch `GET /users/me` → populate `store.currentUser`.
   - Open socket connection (`socket.connect()`).
   - Set `state.booted = true`.

   Renders `<messenger-shell>` when `booted` is true; shows a full-screen loading spinner when false.

3. **`messenger-shell.html`** — the root layout. Structure:
   ```html
   <template id="messenger-shell">
     <div class="shell" data-viewport="{{ viewportClass }}">
       <rail-host></rail-host>
       <list-host></list-host>
       <detail-host></detail-host>
       <bottom-nav></bottom-nav>
       <floating-overlay-host></floating-overlay-host>
       <toast-host></toast-host>
       <error-boundary></error-boundary>
     </div>
   </template>
   ```

   Layout by viewport:
   - **Desktop (≥1024px):** three columns (64px rail, 320–400px list, flexible detail).
   - **Tablet (768–1023px):** rail collapses to bottom nav; list + detail side by side.
   - **Mobile (<768px):** single column; list or detail depending on route.

   The `data-viewport` attribute drives CSS layout via `[data-viewport="mobile"]` etc.

4. **`rail-host.html`** — the leftmost icon strip (desktop) or the "more" section (mobile/tablet). Renders registry entries:
   - `core.chat` (Chat)
   - `core.calls` (Calls)
   - `core.settings` (Settings)
   - Any extension with a `rail` declaration

   Each rail entry is a `<ui-button>` with an icon, label, and optional badge. Clicking navigates via `router.navigate(ext.id)`.

   Rail entry list is derived from the extension registry (V2-37 adds full extension system; for Phase F, three hardcoded core extensions: chat, calls, settings).

5. **`list-host.html`** — Panel 2. Renders the current extension's list surface (e.g., conversation list for `core.chat`). Empty when the current route has no list (e.g., a detail-only view).

6. **`detail-host.html`** — Panel 3. Renders the current extension's detail surface (e.g., message thread for `core.chat`). Empty when the current route has no detail.

7. **`bottom-nav.html`** — mobile-only bottom navigation. Replaces the rail on mobile. Shows up to 5 entries (Chat, Calls, Settings, and up to 2 more if extensions provide mobile rail placements). Uses safe-area bottom inset.

8. **`app-header.html`** — contextual header at the top of the detail panel. Shows:
   - Room name (title)
   - Room actions (phone, headphones, gear) for `core.chat` detail
   - Back arrow on mobile when in a detail view
   - Settings title when in settings

   Header is 56px + safe-area-top. Uses glass chrome (backdrop-filter blur) when content scrolls underneath.

9. **`floating-overlay-host.html`** — container where the floating controller appends surfaces. Managed by `floating` plugin; this host just provides the DOM anchor.

10. **`toast-host.html`** — top or bottom fixed container for toasts. Renders `store.ui.toasts` array. Each toast auto-dismisses after its duration.

11. **`error-boundary.html`** — wraps the detail panel. If the current detail surface throws, shows a fallback ("Something went wrong. Reload.") with a reload button. Does not crash the rest of the shell.

12. **`theme-provider.html`** — provides `themeContext`. Reads `store.settings.theme` (`'light' | 'dark' | 'auto'`) and sets `data-theme` on the root. Detects system preference for `'auto'`.

13. **`shell-plugin.js`** — orchestrates the boot. In `client.init`:
    - Performs the boot sequence described in §2 above.
    - Registers the three core rail entries (chat, calls, settings).
    - Registers `beforeNavigate` for unsaved-changes warnings (basic stub; extended in later phases).

14. **Layout CSS** — using CSS Grid or Flexbox. Critical responsive behavior:
    - Desktop: `grid-template-columns: 64px minmax(320px, 400px) 1fr`.
    - Tablet: `grid-template-columns: 0 minmax(320px, 400px) 1fr` (rail hidden, bottom nav shown).
    - Mobile: single column, show list or detail based on `router.getCurrentRoute().detail` being set.

15. **Safe areas:**
    - `messenger-shell` has `padding-top: var(--safe-area-inset-top)` on the header.
    - `bottom-nav` has `padding-bottom: var(--safe-area-inset-bottom)`.
    - The message thread (in Phase F's V2-45) scrolls under the header and above the composer with proper insets.

16. **Header glass effect:**
    - `.app-header { backdrop-filter: blur(20px) saturate(180%); background: rgba(255,255,255,0.72); }`
    - `.app-header[data-scrolled="true"] { border-bottom: 1px solid var(--border-1); }`
    - Fallback for `@supports not (backdrop-filter: blur(20px))` → solid `var(--surface-0)` background.
    - Dark mode adjusts saturation and background alpha.

17. **Boot failure handling** — if any boot step fails:
    - `auth.boot` 401 → redirect to `/index.html`.
    - `sync.runUserScopedSync` fails → show retry banner, continue with cached data.
    - `GET /rooms` fails → show empty state with retry.
    - Socket fails → show offline banner, continue in offline mode.
    - Do not crash the shell.

18. **Register `app.html`** as a page in `coralite.config.js`. It loads the full plugin set.

**Constraints:**

- Do not implement the conversation list, message thread, or composer here. Those are Wave 2 and beyond.
- Do not hard-code rail entries. Use a registry pattern so extensions can contribute later (V2-37 extends this).
- Do not add transition animations between views yet.
- Do not implement per-room theme here — the `theme-provider` provides the global theme.
- Do not implement privacy screen or biometric unlock. Those are Phase P.

**Acceptance criteria:**

1. Navigating to `/app.html` after login renders the messenger shell.
2. Desktop viewport shows three panels with rail on the left.
3. Tablet viewport shows two panels (list + detail) with bottom nav.
4. Mobile viewport shows single column, list by default.
5. Rail entries (Chat, Calls, Settings) render and navigate.
6. Bottom nav on mobile shows same three entries.
7. App header shows on detail views with correct title.
8. Header has glass effect when content scrolls under; solid border when not.
9. Safe areas are respected on iOS (testable via Playwright viewport with `env(safe-area-inset-*)` simulated — or actual device).
10. Boot sequence completes: auth → sync → rooms → user → socket.
11. Redirect to `/index.html` if not authenticated.
12. Offline mode shows a banner but doesn't crash.
13. Passes `@axe-core/playwright` on the empty shell.
14. Screenshots at mobile, tablet, desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "shell"
# Playwright:
#   - load /app.html (unauthenticated) → assert redirect to /index.html
#   - login → assert /app.html renders shell
#   - assert rail, list panel, detail panel
#   - resize viewport → assert layout change
```

**Out of scope:**

- Conversation list content (V2-44)
- Message thread (V2-45)
- Composer (V2-46)
- Extension registration system (V2-37 — Phase N)
- Per-room theming (V2-126, deferred to v1.1 for UI, infra exists)
- Privacy screen (V2-53, Phase P)
- Native integrations (Phase P)

**Notes for future readers:**

The shell is deliberately minimal. It's the frame — three panels, rail, bottom nav, header, hosts for floating surfaces and toasts. The actual content is populated by extension list/detail surfaces in later tasks.

The boot sequence in `app-root.html` runs in a specific order. Auth first, because nothing works without it. Then sync, because the store needs to be populated before any UI reads it. Then rooms, because the conversation list needs room data. Then socket, because real-time events go into the store.

The redirect-to-auth behavior is important. `auth.boot()` checks the session. If it's invalid, the shell redirects to `/index.html` — where the login form lives. This means a user with an expired session never sees a broken shell; they see the login form.

The glass effect on the header requires `backdrop-filter`, which is supported in Chrome, Firefox, Safari, and all modern webviews. The `@supports` fallback provides a solid background for older browsers. On low-end devices, glass effect can be expensive — the fallback is also used when a "low-end device" flag is set (detectable later).

The layout uses CSS Grid on desktop, not Flexbox, because Grid makes the fixed rail / flexible list / flexible detail pattern cleaner. On mobile, a single column with conditional display based on route. The `data-viewport` attribute is the single source of truth — components read it via CSS attribute selectors rather than JavaScript checks.

---

## 5. Wave 2 — Parallel foundational

---

### V2-44 Conversation list

**Size:** L
**Spec reference:** Client Spec §13.9 (Conversation row content), §14 (Rooms)

**Deliverables:**

```
packages/app/
├── src/
│   ├── components/
│   │   ├── chat/
│   │   │   ├── conversation-list.html
│   │   │   └── conversation-row.html
│   │   └── providers/
│   │       └── room-provider.html        (provides roomContext)
│   └── extensions/
│       └── core.chat/
│           └── list.html                 (the list surface)
```

**Requirements:**

1. **`conversation-list.html`** — the list container. Uses `lists.bind` with `virtual: 'window'`, `anchorTo: 'start'`, `followOnAppend: false`.

   ```html
   <template id="conversation-list">
     <div class="conv-list" ref="container"></div>
   </template>
   ```

   In `client()`:
   - Create a list store from `store.rooms` ordered by `store.roomOrder`.
   - Bind to `refs('container')`.
   - Subscribe to `store.rooms`, `store.roomOrder`, `store.unreadCounts` changes; call `store.set(newRooms)` on the list store to rebind.
   - Each `create()` call returns a `<conversation-row>` element with primitives set from the room data.

2. **`conversation-row.html`** — one row in the list. Renders:
   - Left: `<ui-profile>` (composite via `<ui-profile-group>` if group with >2 members, or individual if 1:1).
   - Top line: room name (bold if unread).
   - Optional inline indicators (session icon + count, mute icon).
   - Bottom line: last message preview OR typing indicator OR draft.
   - Top right: timestamp (relative, e.g. "14:32" for today, "Mon" for this week, "12/03" for older).
   - Bottom right: unread badge or mute icon.

   ```html
   <template id="conversation-row">
     <button class="row" ref="row" data-selected="{{ selected }}">
       <div class="row-avatar">
         <ui-profile-group
           hidden="{{ notGroup }}"
           users="{{ memberProfiles }}"
           max="2"
           size="md"
         ></ui-profile-group>
         <ui-profile
           hidden="{{ isGroup }}"
           user-id="{{ userId }}"
           src="{{ avatarSrc }}"
           initial="{{ initial }}"
           color="{{ color }}"
           size="md"
         ></ui-profile>
       </div>
       <div class="row-content">
         <div class="row-top">
           <span class="row-name" data-unread="{{ hasUnread }}">{{ roomName }}</span>
           <span class="row-indicators">
             <ui-icon
               hidden="{{ noSession }}"
               name="headphones"
               size="xs"
             ></ui-icon>
             <span class="session-count" hidden="{{ noSession }}">{{ sessionCount }}</span>
             <ui-icon
               hidden="{{ notMuted }}"
               name="bell-off"
               size="xs"
             ></ui-icon>
           </span>
         </div>
         <div class="row-bottom">
           <span class="row-preview" data-typing="{{ isTyping }}">{{ previewText }}</span>
         </div>
       </div>
       <div class="row-meta">
         <span class="row-time">{{ timeLabel }}</span>
         <span class="row-badge" hidden="{{ noBadge }}" data-variant="{{ badgeVariant }}">
           {{ badgeText }}
         </span>
       </div>
     </button>
   </template>
   ```

   Indicator priority (when multiple apply, show highest):
   1. Red `@` pill — unread mentions in muted room
   2. Green pill with count — unread messages
   3. Green dot — manually marked unread
   4. Grey pill with count — unread in muted room
   5. Bell-slash — muted, no unread
   6. Pencil — draft exists

3. **Message preview rules** (per spec §13.9):
   - Text → sender: message
   - Image → sender: 📷 Photo
   - Video → sender: 📹 Video
   - Voice → sender: 🎤 0:15
   - Document → sender: 📎 filename.pdf
   - Sticker → sender: [Sticker]
   - Tombstone → falls back to previous non-tombstoned message
   - System message → falls back to previous message

   Preview text is computed in `getters.previewText` from `state.lastMessage`.

4. **Typing indicator** — replaces the preview when `state.typingUsers.length > 0`. Text: "Alex is typing…" for one user, "Alex and Jordan are typing…" for two, "Several people are typing…" for 3+.

5. **Row tap** — clicking a row calls `router.navigate('chat', { id: roomId })`. Selected state is derived from `router.getCurrentRoute().id === roomId`.

6. **Long-press / right-click** — opens a context menu via `floating.open('contextmenu', ...)` with options: Mark as read/unread, Mute, Leave room, More settings.

7. **Empty state** — when `store.rooms` is empty, show `<ui-text>` with "No chats yet" and a button "Create room" that triggers room creation (V2-47a).

8. **Room-provider** — wraps the list so any child component can consume `roomContext`. Actually the room context is provided by the message thread's provider, not the list. The list rows don't need roomContext — they receive room data as attributes.

9. **`extensions/core.chat/list.html`** — the extension's list surface. Wraps `<conversation-list>`:
   ```html
   <template id="chat-list">
     <conversation-list></conversation-list>
   </template>
   ```

10. **Extension registration** — register `core.chat` with:
    ```js
    {
      id: 'core.chat',
      label: 'Chat',
      rail: { icon: { name: 'chat-round' }, order: 10 },
      list: {
        route: 'chats',
        title: 'Chats',
        component: 'chat-list',
        actions: [
          { id: 'new', icon: 'add-circle', label: 'New chat', onSelect: () => openCreateRoom() }
        ]
      },
      detail: {
        route: 'chat',
        title: (ctx) => ctx.room?.name ?? 'Chat',
        component: 'chat-thread',   // from V2-45
        surfaces: ['panel'],
        defaultSurface: 'panel'
      }
    }
    ```

    Register in `coralite.config.js` via the extension plugin (V2-37 in Phase N will formalize this; for Phase F, use a minimal registration).

**Constraints:**

- Do not implement unread count logic here. The store's `unreadCounts` is populated by socket events in Phase I.
- Do not implement typing indicator input. The typing state is populated by socket events in Phase I.
- Do not implement message preview from real decrypted content. Phase F uses placeholder previews; Phase H will populate real last-message data.
- Do not implement filter chips or search. Those are deferred (filter v1.1, search v1.1).
- Do not implement drag-to-reorder here. That's V2-124.
- Do not implement session indicator logic. Show the icon if `state.sessionCount > 0`, but the count comes from socket events in Phase K.

**Acceptance criteria:**

1. Conversation list renders all rooms from `store.rooms` in `store.roomOrder`.
2. Rooms not in `roomOrder` appear at the end (edge case: newly joined room before ordering sync completes).
3. Clicking a row navigates to `?rail=chat&detail=chat&id=<roomId>`.
4. Selected row has highlighted styling.
5. Unread badge shows when `store.unreadCounts[roomId] > 0`.
6. Mute icon shows when room is muted.
7. Empty state renders when no rooms.
8. Message preview shows correct emoji/type indicators.
9. Typing indicator replaces preview when typingUsers present.
10. Screenshots at mobile, tablet, desktop, both themes.
11. Passes `@axe-core/playwright`.
12. Long-press (mobile) or right-click (desktop) opens context menu.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "conversation list"
# Playwright:
#   - seed rooms via API
#   - login, load /app.html
#   - assert list renders
#   - click row → assert navigation
#   - empty state test with no rooms
```

**Out of scope:**

- Message thread (V2-45)
- Composer (V2-46)
- Room creation (V2-47a) — the "New chat" action calls a stub in Phase F, wired to V2-47a's create flow
- Reorder (V2-124)
- Typing indicator input (Phase I)

**Notes for future readers:**

The conversation list is the first real UI in the app. Every row uses `<ui-profile>` and `<ui-profile-group>` from Phase D, and every interaction goes through `router.navigate`. The whole component is less than 200 lines because most of the complexity lives in the primitives.

The indicator priority order matters because a room could technically have both unread mentions and be muted. The priority ensures the red `@` pill wins over everything else — mentions are the highest signal.

The preview rules are hard-coded for Phase F (text placeholder). Phase H will populate `state.lastMessage` from real decrypted messages, and the preview logic is already in place to render them.

The `conversation-row` component uses `data-unread` and `data-typing` attributes for CSS state rather than internal state classes. This lets the CSS use `[data-unread="true"]` selectors and keeps state changes as simple attribute updates on the host element.

---

### V2-12 Command registry plugin

**Size:** M
**Spec reference:** Client Spec §12.10 (Core commands), §28 (Commands and Settings)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── commands/
│   │       ├── registry.js               (registration + lookup)
│   │       ├── history.js                (per-room command history)
│   │       └── types.js                  (CommandDef typedef)
│   └── plugins/
│       └── command-plugin.js
```

**Requirements:**

1. **Command shape:**
   ```js
   {
     name: string,               // 'help', 'status', etc. (no leading slash)
     description: string,        // shown in palette
     source: 'core' | 'ext' | 'bot' | 'session',
     args: ArgDecl[],            // optional positional args
     handler: (ctx, args) => Promise<CommandResult>,
     hidden: boolean             // hidden from /help but still callable
   }
   ```

2. **`registry.js`** — registration and lookup:
   - `register(source, decl)` — adds a command. Throws if the name collides with an existing command.
   - `unregister(name)` — removes a command (for extension unload).
   - `list({ source, filter })` — returns matching commands.
   - `resolve(name)` — returns the command or `null`.
   - `subscribe(cb)` — fires when the registry changes.

3. **`history.js`** — per-room command history. Capped at 50 entries per room. Stored in SQLite (`command_history` table — wait, this table doesn't exist in the migration; add it in Phase I, or use `_meta` for Phase F). For Phase F, use `_meta` with keys `command_history:<roomId>`.

   Methods: `record(roomId, command)`, `list(roomId)`, `clear(roomId)`.

4. **`command-plugin.js`** exposes:
   ```js
   {
     commands: {
       register: (source, decl) => void,
       unregister: (name) => void,
       list: (filter) => CommandDef[],
       resolve: (name) => CommandDef | null,
       subscribe: (cb, { signal }) => unsubscribe,
       execute: (name, ctx, args) => Promise<CommandResult>,
       history: {
         record: (roomId, command) => Promise<void>,
         list: (roomId) => Promise<string[]>,
         clear: (roomId) => Promise<void>
       }
     }
   }
   ```

5. **`execute`** — resolves the command, calls `handler(ctx, args)`, returns the result. If the command doesn't exist, returns `{ type: 'local_message', content: 'Unknown command: /' + name }`.

6. **`client.init`** — registers no commands; commands are registered by their owning modules. Core commands registered by V2-14.

7. **Register in `coralite.config.js`** after `store`.

**Constraints:**

- No commands registered in this task. Only the registry mechanism.
- No palette UI (that's V2-13).
- No command execution UI (only the execution API).
- Do not enforce argument validation in the registry — that's the handler's job (or a later refinement).

**Acceptance criteria:**

1. `commands.register('core', { name: 'test', handler: () => ({ type: 'none' }) })` succeeds.
2. Registering a duplicate name throws.
3. `commands.resolve('test')` returns the command.
4. `commands.list({ source: 'core' })` returns only core commands.
5. `commands.execute('test', {}, [])` calls the handler.
6. `commands.history.record('r_1', '/test')` records.
7. `commands.history.list('r_1')` returns `['/test']`.
8. `commands.subscribe(cb)` fires on register.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "command registry"
# Unit test the registry API
```

**Out of scope:**

- Palette UI (V2-13)
- Core commands (V2-14)
- Extension command registration (V2-37)
- Bot commands (v2)
- Settings-derived commands (V2-38)

**Notes for future readers:**

The registry is a simple key-value store with duplicate detection. The complexity lives in the palette (V2-13) and the commands themselves (V2-14), not here.

The `source` field is critical for palette grouping. Commands from different sources render under different headers ("CORE", "THIS ROOM'S EXTENSIONS", "THIS ROOM'S BOTS", "SESSIONS"). In Phase F, only `core` is populated.

Command history is per-room. A user who types `/help` in room A doesn't see it in room B's history. This matches how bash stores history per session, and it's what users expect — commands are context-sensitive.

---

### V2-15 Local message library and rendering

**Size:** M
**Spec reference:** Client Spec §11.2 (Local message rendering), §29 (Kiko — reduced to speaker attribution)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── local-messages/
│   │       ├── store.js                  (SQLite-backed persistence)
│   │       └── types.js
│   ├── components/
│   │   ├── composed/
│   │   │   └── local-message.html
│   │   └── containers/
│   │       └── local-message-list.html
│   └── ...
```

**Requirements:**

1. **`store.js`** — SQLite-backed persistence for local messages:
   - Schema (added in V2-10 already): `local_messages` table.
   - Wait — the V2-10 migration list I wrote earlier doesn't have `local_messages`. I need to note that either:
     - A new migration `0012_local_messages.sql` is added in this task, OR
     - The V2-10 migrations include it.
     
     **Decision:** add a migration `0012_local_messages.sql` in this task. V2-10 was foundational; local messages are a specific feature.

   Migration:
   ```sql
   CREATE TABLE IF NOT EXISTS local_messages (
     id TEXT PRIMARY KEY,
     room_id TEXT NOT NULL,
     speaker TEXT NOT NULL,        -- 'system' | 'extension:<id>' | 'bot:<id>'
     content TEXT NOT NULL,
     content_type TEXT NOT NULL,   -- 'text' | 'markdown' | 'card'
     card_data TEXT,               -- JSON for structured cards
     created_at INTEGER NOT NULL,
     dismissed_at INTEGER,
     searchable INTEGER NOT NULL DEFAULT 1,
     FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
   );
   CREATE INDEX IF NOT EXISTS idx_local_messages_room ON local_messages(room_id, created_at);
   ```

   Store API:
   ```js
   {
     append(roomId, { speaker, content, contentType, cardData }) => Promise<LocalMessage>,
     dismiss(messageId) => Promise<void>,
     clear(roomId) => Promise<void>,
     listForRoom(roomId) => Promise<LocalMessage[]>,
     subscribe(roomId, cb, { signal }) => unsubscribe
   }
   ```

2. **`local-message.html`** — renders one local message. Structure:
   ```html
   <template id="local-message">
     <div class="local-msg" data-speaker="{{ speakerClass }}">
       <div class="local-msg-speaker" hidden="{{ noSpeaker }}">
         <span class="speaker-label">{{ speakerLabel }}</span>
       </div>
       <div class="local-msg-body">
         <span class="local-msg-badge">{{ badge }}</span>
         <div class="local-msg-content">{{ content }}</div>
       </div>
       <span class="local-msg-time">{{ timeLabel }}</span>
     </div>
   </template>
   ```

   Attributes: `message-id`, `speaker` ('system' | 'extension:<id>' | 'bot:<id>'), `content`, `content-type` ('text' | 'markdown' | 'card'), `card-data` (JSON), `timestamp`.

   Getters:
   - `noSpeaker` — true if speaker === 'system' (Kiko deferred; system messages have no avatar in Phase F).
   - `speakerClass` — for CSS targeting (`system` vs `extension` vs `bot`).
   - `speakerLabel` — display name for extension/bot speakers (from chat plugin or a declared name).
   - `badge` — "Only you can see this" (per spec).
   - `timeLabel` — relative time.

   For `content-type === 'markdown'`: in Phase F, render as plain text (markdown rendering is V2-117 in Phase I). For `content-type === 'card'`: render the card via a child `<command-card>` component (defined in V2-14).

   Styling: accent-tinted background, right-aligned, faded opacity (`0.85`), rounded corners.

3. **`local-message-list.html`** — renders all local messages for a room. Uses `lists.bind` with `virtual: 'window'`, `anchorTo: 'end'`, `followOnAppend: true`. Small lists (under 20) use the simpler DocumentFragment approach in `client()`.

   ```html
   <template id="local-message-list">
     <div class="local-list" ref="container"></div>
   </template>
   ```

   In `client()`:
   - Load all local messages for `state.roomId`.
   - Create a store, bind to container.
   - Subscribe to `localMessages.subscribe(roomId, ...)` — appends/updates the store on new messages.

4. **Integration with message thread** — V2-45 (message thread) will incorporate local messages. But local messages are rendered by their own list, not by `lists.bind` of the message store. Two options:

   **Option A:** The thread's `lists.bind` includes local messages in the same store with a distinguishing key (`type: 'local'` vs `type: 'message'`). The `create()` callback branches on type.

   **Option B:** The thread has a separate overlay layer that renders local messages absolutely positioned above the message list.

   **Decision:** Option A. It's simpler — one list, one source of truth for scroll position. The `create()` callback in V2-45 will branch to `<local-message>` for local items and `<message-bubble>` for regular messages.

   This means V2-15 ships `<local-message>` and `<local-message-list>` but the actual integration happens in V2-45.

5. **Dismissal** — swipe-left (mobile), hover-action (desktop), long-press (both) dismisses a local message. Phase F implements the mechanism; V2-39 (Phase N) adds the full gesture handling. For Phase F, a "dismiss" button appears on hover.

6. **Bulk clear** — "Clear local messages in this room" in the room menu (added by V2-47d).

7. **Persistence** — local messages survive reloads. On boot, `listForRoom` reads from SQLite.

**Constraints:**

- Do not render Kiko avatars. Kiko is deferred to v2. The `speaker` attribute exists but only `system` and `extension` are used in Phase F. Bot speaker values will be added in v2.
- Do not implement markdown rendering here. Markdown is V2-117 in Phase I. Content renders as plain text in Phase F.
- Do not implement the card renderer here. Card content uses a `command-card` component provided by V2-14.
- Do not auto-dismiss. Local messages persist until the user dismisses them.

**Acceptance criteria:**

1. `localMessages.append(roomId, { speaker: 'system', content: 'Test' })` stores a message.
2. On reload, the message is still there.
3. `<local-message>` renders the content with the "Only you can see this" badge.
4. Speaker attribute affects styling (`system` = neutral, `extension` = branded).
5. Dismiss via button removes the message and updates the list.
6. `localMessages.clear(roomId)` removes all local messages for a room.
7. `<local-message-list>` renders all messages in chronological order.
8. Passes `@axe-core/playwright`.
9. Screenshots in both themes.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "local messages"
# Unit test the store
# Component test for rendering
# Playwright for integration with message thread (in V2-45)
```

**Out of scope:**

- Integration into the message thread (V2-45)
- Dismissal gestures (V2-39)
- Bulk clear UI (V2-47d)
- Markdown rendering (V2-117)
- Card rendering (V2-14)

**Notes for future readers:**

Local messages are the app's way of showing "system" output — command responses, bot results (v2), operator console notifications (v2). They're visually distinct from regular messages: right-aligned, accent-tinted, faded, with a badge.

The persistence choice (SQLite) is deliberate. If local messages were memory-only, they'd disappear on reload. A user running `/status` should still see the output after refreshing the page. Per-room persistence means `/help` in room A doesn't clutter room B.

The "Only you can see this" badge is important. It tells the user that this message isn't visible to other room members. This prevents confusion when a user gets a command result and wonders why nobody else reacted to it.

For Phase F, the badge is a static string. In v2, when Kiko lands, the badge styling adapts to Kiko mode (Kiko avatar + framing line in `kiko` mode, plain in `plain` mode).

---

### V2-16 `list-page-control`

**Size:** S
**Spec reference:** Client Spec §2.3 (Accessibility for window mode)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── composed/
│           └── list-page-control.html
```

**Requirements:**

1. **Purpose** — an sr-only (screen-reader-only) button that exposes pagination to users navigating by screen reader or keyboard. Window-mode lists render only visible items in the DOM, so free screen-reader navigation can't reach unreachable items. This button provides an accessible path.

2. **`<list-page-control>`** — structure:
   ```html
   <template id="list-page-control">
     <button
       ref="button"
       class="page-control sr-only"
       hidden="{{ noMore }}"
       aria-label="{{ ariaLabel }}"
     >{{ label }}</button>
   </template>
   ```

   Attributes: `label` (default 'Load more'), `aria-label` (default same as label), `disabled`.

   Events: `load-more` (fires on click).

3. **Styling** — `.sr-only` class (visually hidden but focusable):
   ```css
   .sr-only {
     position: absolute;
     width: 1px;
     height: 1px;
     padding: 0;
     margin: -1px;
     overflow: hidden;
     clip: rect(0, 0, 0, 0);
     white-space: nowrap;
     border: 0;
   }
   .sr-only:focus {
     /* When focused, become visible for sighted keyboard users */
     position: static;
     width: auto;
     height: auto;
     padding: var(--space-2) var(--space-4);
     margin: 0;
     overflow: visible;
     clip: auto;
     white-space: normal;
     background: var(--surface-2);
     border-radius: var(--radius-md);
   }
   ```

   When focused, the button becomes visible. This is important for sighted keyboard users — they can see the button when they Tab to it.

4. **Usage pattern** — placed at the top of a list (for `onReachStart` pagination) or bottom (for `onReachEnd`):
   ```html
   <div class="thread-shell">
     <list-page-control
       ref="loadOlder"
       label="{{ loadOlderLabel }}"
       hidden="{{ noOlderMessages }}"
       @load-more="{{ handleLoadOlder }}"
     ></list-page-control>
     <div ref="list" class="thread-scroll"></div>
   </div>
   ```

   Or the button can be wired imperatively:
   ```js
   refs('loadOlder').addEventListener('load-more', handleLoadOlder, { signal })
   ```

5. **Focus-move on pagination** — after loading more items, the caller (the message thread) should move focus to the first newly-loaded item:
   ```js
   async function handleLoadOlder() {
     const older = await fetchOlderMessages()
     msgStore.prependMany(older)
     state.hasMoreOlder = older.length > 0
     handle.scrollToKey(older[0].id, { align: 'start' })
   }
   ```

   `scrollToKey` moves the viewport. Whether focus moves depends on the component's implementation — the message thread should focus the newly-visible item.

6. **Cross-platform** — the button is screen-reader accessible on all platforms. On mobile, screen readers (VoiceOver, TalkBack) can reach it via swipe navigation. On desktop, keyboard users Tab to it and it becomes visible.

**Constraints:**

- Do not make this button always visible. It's sr-only by default; visible only when focused.
- Do not fire `load-more` on mount or automatically. User must activate.
- Do not hide it when the list is empty — hide it only when there are no more items to load (`noMore` is true).

**Acceptance criteria:**

1. `<list-page-control>` renders an sr-only button.
2. On focus, the button becomes visible.
3. Clicking fires `load-more`.
4. When `hidden` is true, the button doesn't render.
5. Passes `@axe-core/playwright` — screen reader announces "Load more, button".
6. Keyboard users can Tab to the button and activate it with Enter/Space.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "list-page-control"
# Playwright:
#   - render component
#   - Tab to button → assert visible
#   - Enter → assert load-more fires
#   - @axe-core check
```

**Out of scope:**

- The list that uses it (V2-45, V2-44, etc.)
- The focus-move logic (each list's responsibility)

**Notes for future readers:**

This component exists because window-mode virtualized lists break screen-reader navigation. A screen reader using arrow keys or swipes can only reach rendered items. When the user reaches the top of the rendered window and there are older items, they're stuck — unless there's an explicit pagination button.

The sr-only pattern is the standard solution. The button is in the DOM and in the accessibility tree, but visually hidden. Keyboard users can Tab to it. Screen reader users navigate to it. Sighted mouse users never see it unless they Tab.

When focused, the button becomes visible so sighted keyboard users can see what they're interacting with. This is the WCAG-compliant approach — hidden controls must become visible on focus.

The `load-more` event is separate from a standard `click` event because the caller might want to distinguish programmatic activation from real clicks. `click` fires whenever the button is activated (including via `element.click()`). `load-more` fires only on real user activation.

---

## 6. Wave 3 — Command UI

---

### V2-13 Slash palette components

**Size:** L
**Spec reference:** Client Spec §12.8 (Slash trigger), §12.9 (Slash palette)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── composed/
│           ├── slash-palette-host.html        (attaches to composer, manages state)
│           ├── slash-command-palette.html     (the palette surface)
│           ├── slash-command-row.html         (one row)
│           └── slash-command-group-header.html (sticky group header)
```

**Requirements:**

1. **Trigger detection** — handled by the composer (V2-46). The palette is shown when:
   - `/` is typed at position 0 in the composer
   - The identifier matches `^[a-z][a-z0-9-]*`
   - No space has been typed yet after the `/`
   - `//` renders as ` /` (escape)

   The composer emits a `chat:palette-open` event with `{ query, reference }` where `reference` is the caret position (via `virtualElementFromPoint`).

2. **`slash-palette-host.html`** — attaches to the composer. Listens for `chat:palette-open` and `chat:palette-close` events. Opens/closes the palette via `floating.open('autocomplete', ...)`.

   On open, reads commands from `commands.list()` and builds rows. On filter change (query update), rebuilds filtered rows.

   Handles keyboard events from the composer:
   - ArrowUp/Down: move selection
   - ArrowRight/Enter: drill into subcommands or select
   - ArrowLeft/Backspace (when input is empty): back to parent
   - Escape: close
   - Tab: same as Enter

3. **`slash-command-palette.html`** — the palette surface.
   ```html
   <template id="slash-command-palette">
     <div class="palette" role="listbox" aria-activedescendant="{{ activeDescendant }}">
       <div class="palette-rows" ref="rows"></div>
       <div class="palette-empty" hidden="{{ notEmpty }}">
         {{ noMatchText }}
       </div>
     </div>
   </template>
   ```

   Rows are built via DocumentFragment in `client()` on filter change. Groups are sticky headers.

4. **Grouping order:**
   1. Core
   2. Extensions
   3. Bots (v2 — skipped in Phase F)
   4. Sessions

   Within groups: alphabetical by name.

5. **`slash-command-row.html`** — one row:
   ```html
   <template id="slash-command-row">
     <div
       class="row"
       role="option"
       aria-selected="{{ selected }}"
       data-active="{{ active }}"
       id="{{ rowId }}"
     >
       <span class="row-name">/{{ name }}</span>
       <span class="row-source">{{ sourceLabel }}</span>
       <span class="row-description" hidden="{{ noDescription }}">{{ description }}</span>
       <span class="row-arg-hint" hidden="{{ noArgHint }}">{{ argHint }}</span>
       <span class="row-children" hidden="{{ noChildren }}">›</span>
     </div>
   </template>
   ```

   Attributes: `name`, `source`, `description`, `arg-hint`, `has-children`, `selected`.

   Source labels: "core", "ext", "bot", "session".

6. **`slash-command-group-header.html`** — sticky header:
   ```html
   <template id="slash-command-group-header">
     <div class="group-header" role="presentation">{{ label }}</div>
   </template>
   ```

   Sticky positioning within the palette scroll container.

7. **Selection state** — the host component tracks:
   - `activeIndex` — currently selected row (0-based)
   - `filteredRows` — array of { type: 'header' | 'command', ... }
   - Navigation skips headers (arrow keys don't land on them)

8. **Filtering:**
   - Prefix match on name (highest priority)
   - Substring on name
   - Substring on description
   - Case-insensitive
   - No fuzzy matching
   - Empty query shows all commands

9. **Drilling** — commands with subcommands (from settings-derived commands in V2-38) show `›`. Drilling into them replaces rows with the subcommand list. Backspace on empty query returns to the parent.

   In Phase F, no commands have subcommands. The drilling mechanism is built but unused.

10. **Selection (Enter/Tab/click)** — inserts the command into the composer:
    - If the command has no arguments: insert `/name ` (with trailing space), close palette.
    - If it has required arguments: insert `/name ` (with trailing space), close palette, focus stays in composer for the user to type args.

11. **Escape** — closes the palette, keeps the typed text.

12. **Positioning** — opens as `floating.open('autocomplete', { reference: caretPosition, content: palette })`. On desktop, the palette appears above the composer (since the composer is at the bottom). On mobile, above the keyboard.

    The `virtualElementFromPoint` provides a zero-size reference at the caret position. The `autocomplete` type uses `placement: 'bottom-start'` which flips to `top-start` when there's no room below.

    **Wait** — the caret position at the bottom of the composer means the reference is at the bottom of the screen. The palette must open *above* the caret. The `autocomplete` type's flip middleware handles this — it flips to `top-start` if there's no room below. But we should force `placement: 'top-start'` for the palette to avoid a flip delay.

    **Decision:** override to `placement: 'top-start'` via the type override passed to `floating.open`.

13. **Click on row** — same as Enter.

14. **Scroll into view** — when arrow-navigating, the active row scrolls into view within the palette container.

15. **ARIA:**
    - Palette: `role="listbox"`, `aria-activedescendant` points to the active row's id
    - Row: `role="option"`, `aria-selected` per selection
    - Group header: `role="presentation"` (not a selectable option)

16. **`aria-activedescendant`** — every row has a stable id: `cmd-${name}`. The palette sets `aria-activedescendant="cmd-${activeName}"`.

17. **Keyboard shortcuts** — in addition to arrows and Enter:
    - `Ctrl/Cmd+K` — opens palette with empty query (help the user discover commands). This overrides the composer's normal behavior if the palette isn't open.

**Constraints:**

- Do not add subcommand support for extensions. Only for settings-derived commands (V2-38).
- Do not implement fuzzy matching. Prefix + substring only.
- Do not show the palette for `//` (escape).
- Do not show the palette if the `/` is not at position 0 (leading space disables).
- Do not implement history (arrow-up in empty composer). That's a separate feature (command history).

**Acceptance criteria:**

1. Typing `/` at position 0 in the composer opens the palette.
2. Typing `/h` filters to `/help` (prefix match).
3. Typing `/xyz` shows "No commands match".
4. Typing `//` closes the palette and renders `/` as plain text.
5. Typing ` /` (leading space) does not open the palette.
6. Arrow keys navigate rows, skipping headers.
7. Enter selects and inserts the command.
8. Escape closes, keeps text.
9. Click on row selects.
10. `Ctrl/Cmd+K` opens with empty query.
11. `aria-activedescendant` is set correctly.
12. Passes `@axe-core/playwright`.
13. Screenshots at mobile, tablet, desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "slash palette"
# Playwright:
#   - type / in composer → assert palette opens
#   - type /h → assert filter
#   - press Enter → assert command inserted
#   - press Escape → assert palette closes
#   - keyboard navigation
```

**Out of scope:**

- Composer integration (V2-46 — the actual trigger)
- Core commands (V2-14)
- Extension commands (V2-37)
- Command history (arrow-up)

**Notes for future readers:**

The palette is not a general autocomplete. It's specifically for slash commands. `@mention` autocomplete (V2-115, Phase I) is a separate popover triggered by `@`. Both use `floating.open('autocomplete', ...)` but they're distinct components.

The palette positioning is tricky. The composer is at the bottom of the screen. The palette opens above the composer, right side of the caret. Force `top-start` to avoid flip delay. If the caret is near the top of a tall composer (multiline input), the palette still opens above the caret's line, not the composer's top.

The `aria-activedescendant` pattern is the WCAG-compliant way to combine a focusable input with a list of options. The input keeps focus (so the user can keep typing), but the palette announces the active option via `aria-activedescendant`.

---

### V2-14 Core commands

**Size:** M
**Spec reference:** Client Spec §12.10 (Core commands), §12.11 (/status rendering), §12.12 (/whoami rendering), §12.13 (/leave), §12.14 (/theme)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── commands/
│   │       └── core/
│   │           ├── help.js
│   │           ├── status.js
│   │           ├── theme.js
│   │           ├── leave.js
│   │           └── whoami.js
│   └── components/
│       └── composed/
│           ├── command-help-card.html
│           ├── command-status-card.html
│           └── command-whoami-card.html
```

**Requirements:**

1. **`/help` and `/commands`** — alias. Handler returns a local message with a card showing all available commands, grouped by source.

   ```js
   async function helpHandler(ctx) {
     const commands = ctx.commands.list({ hidden: false })
     return {
       type: 'local_message',
       content: 'Available commands',
       contentType: 'card',
       cardData: { kind: 'help', commands }
     }
   }
   ```

   The card renders via `<command-help-card>`, which groups commands by source and lists name + description.

2. **`/status`** — snapshots connection, encryption, sync, outbox, storage, versions. Returns a local message with a card.

   ```js
   async function statusHandler(ctx) {
     return {
       type: 'local_message',
       content: 'Status',
       contentType: 'card',
       cardData: {
         kind: 'status',
         connection: ctx.socket.connected() ? 'Connected' : 'Disconnected',
         since: /* time since connection */,
         reconnects: /* count */,
         mlsEpoch: /* from MLS plugin — stub in Phase F */,
         pendingAdds: /* ... */,
         pendingRemoves: /* ... */,
         keyPackages: /* ... */,
         syncCursor: await ctx.storage.meta.get('user_seq'),
         lastSync: /* timestamp of last sync */,
         roomCursor: /* from socket */,
         outboxQueued: /* ... */,
         outboxFailed: /* ... */,
         sqliteSize: /* ... */,
         blobCacheSize: /* ... */,
         appVersion: '2.0.0',
         serverVersion: ctx.capabilities.get().version,
         coreCryptoVersion: '10.5.2'
       }
     }
   }
   ```

   In Phase F, some fields are stubs (MLS-related). Phase H populates them. The card renders each field with a label and value.

   Room-scoped fields (MLS epoch, pending adds, pending removes) show "—" if no room is selected.

3. **`/theme`** — cycles light → dark → auto → light. Updates `store.settings.theme` via `actions.updateSetting`. Returns a local message "Theme: <new mode>".

4. **`/leave`** — leaves the current room. Confirmation required (modal via `floating.open('modal', ...)`) if there are unsaved changes or if the user is the room owner (needs transfer). Returns success or error.

   In Phase F, `/leave` calls `POST /rooms/:id/leave`. If the server rejects (owner must transfer), the local message explains the error. The actual transfer flow is V2-47f.

5. **`/whoami`** — shows username, user ID, token prefix.

   ```js
   async function whoamiHandler(ctx) {
     const session = ctx.auth.getSession()
     const token = ctx.auth.getToken()
     return {
       type: 'local_message',
       content: 'Who am I',
       contentType: 'card',
       cardData: {
         kind: 'whoami',
         username: ctx.store.currentUser.username,
         userId: session.userId,
         tokenPrefix: token ? Array.from(token.slice(0, 4)).map(b => b.toString(16).padStart(2, '0')).join('') : ''
       }
     }
   }
   ```

   The card renders with the footnote about token prefix stability.

6. **Registration** — each command file exports a `CommandDef`. `command-plugin.js`'s `client.init` registers all five:

   ```js
   import help from '../lib/commands/core/help.js'
   import status from '../lib/commands/core/status.js'
   import theme from '../lib/commands/core/theme.js'
   import leave from '../lib/commands/core/leave.js'
   import whoami from '../lib/commands/core/whoami.js'

   commands.register('core', help)
   commands.register('core', { ...help, name: 'commands', hidden: true })  // alias
   commands.register('core', status)
   commands.register('core', theme)
   commands.register('core', leave)
   commands.register('core', whoami)
   ```

   `/commands` is an alias of `/help`, hidden from the palette (only reachable if explicitly typed). Wait — the spec says `/commands` is an alias. Better: register both with the same handler, only `/help` in the list output. Actually the spec says "alias" — both work, only one shown in palette.

   **Decision:** register `/help` normally, register `/commands` with `hidden: true` (not shown in palette but callable).

7. **Command cards** — three card components:
   - `<command-help-card>` — groups commands by source, renders name + description list
   - `<command-status-card>` — key-value sections with headers (CONNECTION, ENCRYPTION, SYNC, OUTBOX, STORAGE, VERSIONS)
   - `<command-whoami-card>` — three lines (username, user ID, token prefix) plus footnote

   All cards render inside `<local-message>` when `contentType === 'card'`.

8. **Output delivery** — commands return `CommandResult`. The `commands.execute` result is delivered to the local message store:

   ```js
   // In the composer, after executing a command
   const result = await commands.execute(name, ctx, args)
   if (result.type === 'local_message') {
     await localMessages.append(state.roomId, {
       speaker: 'system',
       content: result.content,
       contentType: result.contentType ?? 'text',
       cardData: result.cardData
     })
   }
   ```

9. **i18n keys:**
   - `command_help_title` — "Available commands"
   - `command_status_title` — "Status"
   - `command_status_no_room` — "—"
   - `command_whoami_title` — "Who am I"
   - `command_whoami_footnote` — "The token prefix is stable for your account and useful for support."
   - `command_theme_changed` — "Theme: {mode}"
   - `command_leave_confirm` — "Leave this room?"
   - `command_leave_success` — "Left the room"
   - `command_leave_error_owner` — "You must transfer ownership before leaving."
   - `command_unknown` — "Unknown command: /{name}"

10. **Command argument parsing** — in Phase F, all core commands take no arguments. The composer passes `args = []`. In Phase I, `/name set key value` patterns will need argument parsing. For now, `handler(ctx, args)` receives `[]` and ignores it.

**Constraints:**

- Do not implement `/name set` or `/name get` subcommands. Those come with V2-38 (settings-derived).
- Do not implement MLS fields in `/status` — stub as "—" until Phase H.
- Do not implement the leave transfer flow — that's V2-47f.
- Do not implement markdown rendering of the card content — cards are structured DOM, not markdown.

**Acceptance criteria:**

1. `/help` returns a help card with all core commands grouped.
2. `/commands` (hidden) returns the same.
3. `/status` returns a status card with all sections.
4. `/theme` cycles light → dark → auto → light, shows a local message.
5. `/leave` prompts for confirmation, leaves on confirm.
6. `/whoami` returns username, user ID, token prefix.
7. All cards render correctly in light and dark mode.
8. Passes `@axe-core/playwright`.
9. Screenshots of each card.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "core commands"
# Playwright:
#   - type /help in composer → assert card renders
#   - type /status → assert card
#   - type /whoami → assert card
#   - type /theme → assert theme changes
```

**Out of scope:**

- Extension commands (V2-37)
- Settings-derived commands (V2-38)
- Argument parsing (deferred to V2-38)
- `/leave` transfer flow (V2-47f)

**Notes for future readers:**

The commands are the app's self-documentation. `/help` is the discovery surface — a user who doesn't know what commands exist types `/help` and sees everything. This is why `/help` is the load-bearing command.

`/status` is a debugging tool. It shows the internal state of the app in a structured way. It's the fastest way to diagnose "why isn't my message sending?" — the user types `/status` and sees the outbox, sync cursor, and MLS state. In Phase F, most fields are stubs; Phase H and beyond populate them.

`/whoami` shows the user their own identity. The token prefix is stable per-account — useful for support cases where the user needs to share a snippet without exposing the full token.

`/theme` is a convenience for users who don't want to open settings. It cycles through the three modes.

`/leave` is the only destructive command. The confirmation step prevents accidental leaves. The transfer flow (owner must transfer before leaving) is handled in V2-47f, but `/leave` calls the same endpoint and surfaces the error if transfer is needed.

---

## 7. Wave 4 — Message thread

---

### V2-45 Message thread

**Size:** L
**Spec reference:** Client Spec §11 (Timeline), §6.7 (Header)

**Deliverables:**

```
packages/app/
├── src/
│   ├── components/
│   │   ├── chat/
│   │   │   ├── message-thread.html
│   │   │   ├── message-bubble.html
│   │   │   ├── message-attachment.html    (stub — Phase J completes)
│   │   │   ├── message-reaction.html      (stub — Phase I completes)
│   │   │   ├── message-meta.html
│   │   │   ├── message-tombstone.html
│   │   │   ├── date-separator.html
│   │   │   └── new-messages-divider.html
│   │   └── providers/
│   │       └── room-provider.html         (wraps thread with roomContext)
│   └── extensions/
│       └── core.chat/
│           └── detail.html                (the detail surface)
```

**Requirements:**

1. **`chat-thread` extension detail** — the detail surface for `core.chat`:
   ```html
   <template id="chat-thread">
     <room-provider room-id="{{ roomId }}">
       <app-header></app-header>
       <message-thread room-id="{{ roomId }}"></message-thread>
       <message-composer room-id="{{ roomId }}"></message-composer>
     </room-provider>
   </template>
   ```

   The `roomId` comes from `router.getCurrentRoute().id`.

2. **`room-provider.html`** — wraps the thread and composer with `roomContext`:
   ```js
   provide: {
     [roomContext]: ({ state, store }) => ({
       id: state.roomId,
       metadata: store.rooms[state.roomId]?.metadata ?? null,
       members: store.members[state.roomId] ?? [],
       publisherKey: null  // v2
     })
   }
   ```

3. **`message-thread.html`** — the scrollable list. Uses `lists.bind` with:
   - `virtual: 'window'`
   - `size: 'measure'`
   - `anchorTo: 'end'`
   - `followOnAppend: true`
   - `scrollEndThreshold: 80`
   - `groupBy: (m) => dayKey(m.createdAt)`
   - `stickyGroups: true`
   - `createHeader: (label) => document.createElement('date-separator')`
   - `emptyState: () => <empty-message>`
   - `loadingState: () => <thread-skeleton>`
   - `onReachStart: async () => fetch older messages`
   - `key: (m) => m.id`
   - `create: (m) => <message-bubble>` (or `<local-message>` for local, `<message-tombstone>` for tombstoned)

   ```html
   <template id="message-thread">
     <div class="thread-shell">
       <list-page-control
         ref="loadOlder"
         label="{{ loadOlderLabel }}"
         hidden="{{ noOlderMessages }}"
       ></list-page-control>
       <div class="thread-scroll" ref="list"></div>
       <button
         ref="scrollToBottom"
         class="scroll-fab"
         hidden="{{ notScrolledUp }}"
       >{{ scrollToBottomLabel }}</button>
     </div>
   </template>
   ```

4. **Message store** — created in `client()`:
   ```js
   const msgStore = lists.createStore({
     key: (m) => m.id,
     initial: []
   })
   ```

   Populated from:
   - Initial fetch: `GET /rooms/:id/messages?limit=50`
   - Local messages (merged with type tag)
   - Socket events (`message.new`, `message.edited`, `message.deleted`) — wired in Phase I, but the store handles the operations now.

5. **Mixed content model** — the store holds both regular messages and local messages:
   ```js
   { id, type: 'message', sender_id, ciphertext (Phase H), plaintext (Phase F), created_at, ... }
   { id, type: 'local', speaker, content, created_at, ... }
   ```

   The `create()` callback branches on `type`.

6. **Message rendering — `<message-bubble>`** — one regular message. Structure:
   ```html
   <template id="message-bubble">
     <div class="bubble-row" data-own="{{ isOwn }}" data-group-first="{{ groupFirst }}" data-group-last="{{ groupLast }}">
       <ui-profile
         hidden="{{ isOwn }}"
         user-id="{{ senderId }}"
         src="{{ avatarSrc }}"
         initial="{{ initial }}"
         color="{{ color }}"
         size="sm"
         class="sender-avatar"
       ></ui-profile>
       <div class="bubble-col">
         <span class="sender-name" hidden="{{ noSenderName }}">{{ senderName }}</span>
         <div class="bubble" data-send-state="{{ sendState }}" data-edited="{{ isEdited }}">
           <div class="bubble-body">{{ text }}</div>
           <message-attachment
             hidden="{{ noAttachment }}"
             attachment-id="{{ attachmentId }}"
           ></message-attachment>
           <div class="bubble-footer">
             <span class="edited-label" hidden="{{ notEdited }}">edited</span>
             <time class="timestamp">{{ timeLabel }}</time>
             <span class="read-receipt" hidden="{{ noReadReceipt }}">{{ readReceiptLabel }}</span>
           </div>
         </div>
         <message-reaction
           hidden="{{ noReactions }}"
           reaction-data="{{ reactionsJson }}"
         ></message-reaction>
       </div>
     </div>
   </template>
   ```

   Attributes:
   - `message-id`
   - `sender-id`
   - `text` (Phase F plaintext placeholder; Phase H replaces with decrypted from ciphertext)
   - `timestamp`
   - `is-own` (boolean)
   - `edited` (boolean)
   - `send-state` ('sent' | 'sending' | 'queued' | 'failed')
   - `read-count` (number; Phase I populates)
   - `group-first` / `group-last` (booleans; set by the thread's create logic)
   - `reactions-json` (Phase I)

   Getters compute: `isOwn`, `noSenderName` (only show name on first in group), `initial`, `avatarSrc`, `timeLabel`, `isEdited`, `notEdited`, `noReadReceipt`, `noAttachment`, `noReactions`.

7. **`<message-tombstone>`** — deleted message placeholder:
   ```html
   <template id="message-tombstone">
     <div class="tombstone">
       <ui-text color="muted" size="sm">This message was deleted.</ui-text>
     </div>
   </template>
   ```

8. **`<date-separator>`** — sticky day header:
   ```html
   <template id="date-separator">
     <div class="date-sep" role="separator">{{ label }}</div>
   </template>
   ```

   Label computed from `dayKey`: "Today", "Yesterday", "March 5, 2026", etc.

9. **`<message-attachment>`** — Phase F stub:
   ```html
   <template id="message-attachment">
     <div class="attachment-stub">
       <ui-text color="muted">Attachment (pending)</ui-text>
     </div>
   </template>
   ```

   Phase J replaces this with real rendering (images, videos, documents, etc.).

10. **`<message-reaction>`** — Phase F stub:
    ```html
    <template id="message-reaction">
      <!-- Phase I populates -->
    </template>
    ```

11. **Message grouping** — in `create()`, compute `groupFirst` and `groupLast`:
    - `groupFirst` is true if this message is the first in a run from the same sender within 5 minutes.
    - `groupLast` is true if this message is the last in such a run.

    Both are computed by comparing with adjacent items in the store at the time of creation. The thread re-evaluates when new messages are added (adjacent messages may need their group status updated).

12. **New messages divider** — inserted as a synthetic item in the store when the thread opens with unread messages:
    ```js
    { id: '__divider__', type: 'divider', before_id: 'msg_first_unread', created_at: <timestamp> }
    ```

    Rendering: `<new-messages-divider>` component inserted at the correct position. Removed when the user scrolls past it.

13. **`onReachStart`** — fetches older messages:
    ```js
    onReachStart: async () => {
      if (!state.hasMoreOlder) return []
      const oldest = msgStore.all().find(m => m.type === 'message')
      if (!oldest) return []
      const page = await api.getMessages(roomId, { before: oldest.id, limit: 50 })
      state.hasMoreOlder = page.has_more
      return page.messages
    }
    ```

14. **`loadOlder` button** — the sr-only `<list-page-control>` at the top. Clicking it calls the same fetch as `onReachStart` and prepends to the store. Focus moves to the first newly-loaded message via `scrollToKey`.

15. **Scroll-to-bottom FAB** — appears when the user is scrolled up by more than 80px. On click, scrolls to the latest message. Shows unseen count if new messages arrived while scrolled up.

16. **Register thread for jump-to** — the thread registers itself with `chat.registerThread(roomId, handle)` so `/status` (from another room? no — same room) or later search/mentions can jump to a message.

17. **Empty state:**
    ```html
    <empty-message
      icon="chat-round"
      title="Start the conversation"
      body="This is the beginning of the room."
    ></empty-message>
    ```

18. **Loading state:**
    ```html
    <thread-skeleton></thread-skeleton>
    ```

19. **i18n keys:**
    - `chat_thread_load_older` — "Load older messages"
    - `chat_thread_empty_title` — "Start the conversation"
    - `chat_thread_empty_body` — "This is the beginning of the room."
    - `chat_thread_jump_latest` — "Jump to latest"
    - `chat_thread_unseen` — "{count} new"
    - `chat_thread_edited` — "edited"
    - `chat_thread_deleted` — "This message was deleted."
    - `date_today` — "Today"
    - `date_yesterday` — "Yesterday"

20. **Unread divider timing** — the divider is inserted on mount based on `store.unreadCounts[roomId]` and `store.rooms[roomId].last_read_message_id`. It's positioned before the first unread message. If the user reads past it, the divider is removed. If the user reads all messages, the divider never appears.

21. **Sending states (Phase F)** — messages sent in Phase F are queued to the outbox (V2-103, Phase I) but Phase F doesn't have the outbox yet. Instead, Phase F simulates:
    - Composer sends → message added to store with `sendState: 'sending'`
    - After 300ms (simulated network), message updates to `sendState: 'sent'`

    Phase H replaces this with real network send.

22. **Fail-safe rendering** — if a message can't be rendered (missing sender, malformed data), render a fallback `<message-tombstone>` with "Unable to display this message" instead of crashing the thread.

**Constraints:**

- Do not implement real MLS decryption. Text renders as whatever the server returns as plaintext (Phase F) or empty (Phase H will require decryption).
- Do not implement editing (Phase I), reactions (Phase I), replies (Phase I), mentions (Phase I), or disappearing messages (Phase I).
- Do not implement the context menu (Phase I).
- Do not implement attachment rendering beyond the stub (Phase J).
- Do not implement read receipts beyond the placeholder (Phase I).
- Do not implement message sending over the network. Composer uses a local simulation in Phase F.

**Acceptance criteria:**

1. Thread renders messages in chronological order, bottom-aligned.
2. Day separators appear between days.
3. Sticky day headers pin to the top while scrolling.
4. Own messages right-aligned, others left-aligned with avatar.
5. Sender name appears only on first message of a group.
6. Timestamps appear in bubble footer.
7. Edited label appears on edited messages (if the data has `edited` flag — no editing yet, but placeholder works).
8. Tombstone messages render correctly.
9. Local messages render interleaved with regular messages.
10. New messages divider appears at last-read position when opening unread room.
11. Scroll-to-bottom FAB appears when scrolled up.
12. Load older pagination works via scroll-up and sr-only button.
13. Empty state shows when no messages.
14. Loading state shows during initial fetch.
15. Thread integrates with the extension system (registerThread).
16. Passes `@axe-core/playwright`.
17. Screenshots at mobile, tablet, desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "message thread"
# Playwright:
#   - seed messages via API
#   - open room → assert thread renders
#   - scroll up → assert pagination
#   - assert day separators
#   - assert sticky header
#   - assert empty state
```

**Out of scope:**

- Real MLS decryption (Phase H)
- Real network send (Phase H — Phase F simulates)
- Editing (Phase I)
- Reactions (Phase I)
- Replies (Phase I)
- Mentions (Phase I)
- Attachments (Phase J)
- Context menu (Phase I)
- Disappearing messages (Phase I)

**Notes for future readers:**

The thread is the most complex component in the app. It coordinates `lists.bind` (virtualization), `groupBy` (day separators), mixed content types (regular + local messages), pagination (`onReachStart` + `loadOlder` button), scroll behavior (`followOnAppend` + `scrollToBottom` FAB), and accessibility (`list-page-control` + sticky headers + keyboard navigation).

The decision to mix regular and local messages in one list store (rather than two separate lists) is deliberate. It preserves correct chronological ordering without complex synchronization. The `create()` callback branches on `type`, but the scroll position, anchoring, and pagination are unified.

Message grouping (5-minute window) requires adjacent-message comparison. When a new message is added, the thread must update the grouping of the previous message if it was previously the last in its group. This is done by updating the store item's `groupLast` flag on the store before appending.

The empty state, loading state, and error state are all part of `lists.bind`'s built-in hooks. No conditional template rendering — the list plugin handles which one to show.

Phase F's simulated network send is a placeholder. The composer adds the message to the store with `sending` state, waits 300ms, updates to `sent`. This is enough to test the sending state UI without needing real network. Phase H replaces this with the real `POST /rooms/:id/messages` call.

---

## 8. Wave 5 — Composer

---

### V2-46 Composer

**Size:** L
**Spec reference:** Client Spec §12 (Composer), §12.7 (Extension slots)

**Deliverables:**

```
packages/app/
├── src/
│   ├── components/
│   │   ├── chat/
│   │   │   ├── message-composer.html
│   │   │   ├── composer-reply-preview.html
│   │   │   └── composer-attachment-preview.html (stub)
```

**Requirements:**

1. **`message-composer.html`** — the composer at the bottom of the thread.

   Structure:
   ```html
   <template id="message-composer">
     <div class="composer-shell" data-viewport="{{ viewportClass }}">
       <composer-reply-preview
         hidden="{{ noReplyTo }}"
         reply-to-id="{{ replyToId }}"
         reply-to-text="{{ replyToText }}"
         reply-to-sender="{{ replyToSender }}"
         on-cancel="{{ cancelReply }}"
       ></composer-reply-preview>
       <composer-attachment-preview
         hidden="{{ noAttachments }}"
       ></composer-attachment-preview>
       <div class="composer-row">
         <button class="attach-btn" ref="attachBtn" aria-label="{{ attachLabel }}">
           <ui-icon name="paperclip"></ui-icon>
         </button>
         <button class="emoji-btn" ref="emojiBtn" aria-label="{{ emojiLabel }}">
           <ui-icon name="emoji"></ui-icon>
         </button>
         <button class="tts-btn" ref="ttsBtn" aria-label="{{ ttsLabel }}" data-active="{{ ttsActive }}">
           <ui-icon name="volume-high"></ui-icon>
         </button>
         <textarea
           ref="input"
           class="composer-input"
           placeholder="{{ placeholder }}"
           rows="1"
         ></textarea>
         <button
           ref="sendBtn"
           class="send-btn"
           aria-label="{{ sendLabel }}"
           disabled="{{ notCanSend }}"
         >
           <ui-icon name="{{ sendIcon }}"></ui-icon>
         </button>
       </div>
     </div>
   </template>
   ```

2. **Auto-growing textarea** — the input grows from 1 line up to 6 lines (approximately 6 × line-height), then scrolls internally. Uses `input` event to measure `scrollHeight` and adjust `rows`.

3. **Send button** — icon toggles between `microphone` (when input is empty) and `send` (when input has content). Clicking with empty input starts voice recording (deferred to Phase I — Phase F does nothing). Clicking with text sends.

4. **Enter-to-send behavior:**
   - Desktop (physical keyboard): Enter sends, Shift+Enter inserts newline.
   - Mobile (virtual keyboard): Enter inserts newline, send button sends.

   Detected via `platform.viewport !== 'mobile'`.

5. **Draft persistence** — every keystroke updates a draft in `_meta` (key: `draft:<roomId>`), debounced 500ms. On mount, restores the draft.

   ```js
   client({ state, refs, storage, signal }) {
     // Restore draft
     const draft = await storage.meta.get(`draft:${state.roomId}`)
     if (draft) refs('input').value = draft

     // Save on input
     const saveDraft = debounce(async () => {
       await storage.meta.set(`draft:${state.roomId}`, refs('input').value)
     }, 500)
     refs('input').addEventListener('input', saveDraft, { signal })
   }
   ```

6. **Reply preview** — when `state.replyToId` is set (from context menu or swipe), show a bar above the composer with the quoted sender and a snippet. The bar has an X to cancel.

   `<composer-reply-preview>` renders: sender name, snippet, cancel button. Emits `cancel` on X click.

7. **Attachment preview** — when `state.attachments` has items, show a strip above the composer. Phase F stub: `<composer-attachment-preview>` shows a placeholder. Phase J replaces with real preview.

8. **Slash trigger** — on `input` event, check if the input matches `^\/[a-z][a-z0-9-]*$` at position 0. If so, emit `chat:palette-open` with `{ query, reference: caretPosition }`. If the input no longer matches (space, no slash at 0), emit `chat:palette-close`.

9. **Mention trigger** — deferred to Phase I (V2-115). Phase F stub: `@` doesn't open a popover.

10. **Send message flow** — on send (Enter with text or Send button click):
    1. Read text from input.
    2. Clear input and draft.
    3. Create a message object: `{ id: crypto.randomUUID(), type: 'message', sender_id: currentUser.id, plaintext: text, created_at: Date.now(), send_state: 'sending' }`.
    4. Add to `msgStore` via `msgStore.append(msg)`.
    5. Simulate network: `setTimeout(() => { msgStore.update(msg.id, { send_state: 'sent' }) }, 300)`.
    6. Clear reply state.

    Phase H replaces steps 4–5 with real send (MLS encrypt, POST, wait for ack).

11. **Slash command handling** — if the input starts with `/` (and matches the command pattern on submit), route to `commands.execute`:
    ```js
    if (text.startsWith('/')) {
      const [name, ...args] = text.slice(1).split(' ')
      const result = await commands.execute(name, ctx, args)
      if (result.type === 'local_message') {
        await localMessages.append(state.roomId, {
          speaker: 'system',
          content: result.content,
          contentType: result.contentType ?? 'text',
          cardData: result.cardData
        })
      }
      // Clear input
      return
    }
    ```

12. **Virtual keyboard handling** — on mobile, when the composer is focused, the virtual keyboard opens. The composer should stay visible above the keyboard. Use `visualViewport` API:
    ```js
    const vv = window.visualViewport
    const adjustForKeyboard = () => {
      const keyboardHeight = window.innerHeight - vv.height
      refs('composerShell').style.transform = `translateY(-${keyboardHeight}px)`
      refs('threadScroll').style.paddingBottom = `${keyboardHeight + composerHeight}px`
    }
    vv.addEventListener('resize', adjustForKeyboard, { signal })
    ```

    This is critical for mobile UX. Without it, the keyboard covers the composer and the user can't see what they're typing.

13. **Focus after send** — after sending, keep focus in the input. The virtual keyboard stays open on mobile.

14. **Safe area handling** — the composer has `padding-bottom: max(var(--space-2), var(--safe-area-inset-bottom))`. On iOS with the home indicator, the composer sits above the indicator. On Android with the gesture bar, same.

15. **Extension slots** — the composer declares four slots (per §12.7):
    - `chat.composer.above` — strip between reply preview and composer (multiple)
    - `chat.composer.attachMenu` — items in the `＋` popover (multiple)
    - `chat.composer.leading` — element before the `＋` button (single)
    - `chat.composer.trailing` — element after the send button (single)

    In Phase F, no extensions mount. The slots are declared in the extension registration (V2-37 makes them usable).

16. **Public events** — extensions can ask the composer to do things:
    - `chat:insert-text` — insert text at cursor/start/end
    - `chat:focus` — focus the composer
    - `chat:set-draft` — replace the draft

    The composer listens for these events and responds.

17. **Emoji picker** — clicking the emoji button opens `floating.open('picker', { reference: emojiBtn, content: <emoji-picker> })`. Phase F stub: `emoji-picker` shows a "Emoji picker (coming)" placeholder. Phase I (V2-122) replaces with the real picker.

18. **Attachment picker** — clicking the attach button opens a menu with options: Photo, File, (Camera on mobile). Phase F stub: `floating.open('dropdown', ...)` with stub options. Phase J (V2-84) replaces with real picker.

19. **TTS toggle** — clicking the TTS button toggles `store.settings.readAloudMode`. Shows a tooltip "Read aloud mode". Phase I (V2-121) implements the actual TTS.

20. **i18n keys:**
    - `composer_placeholder` — "Message..."
    - `composer_attach` — "Attach"
    - `composer_emoji` — "Emoji"
    - `composer_tts` — "Read aloud"
    - `composer_send` — "Send"
    - `composer_record` — "Record"
    - `composer_cancel_reply` — "Cancel reply"

21. **Styling:**
    - Composer is a floating glass bar at the bottom: `backdrop-filter: blur(20px)`, solid-ish background.
    - Input has no border, no outline (uses parent styling).
    - Buttons have hover states on desktop, no hover on mobile.
    - Send button is accent-colored when enabled, muted when disabled.

**Constraints:**

- Do not implement real network send. Use the 300ms simulation.
- Do not implement the reply flow — Phase F supports `state.replyToId` being set, but nothing sets it yet. Phase I adds swipe-right and context menu reply.
- Do not implement mention autocomplete.
- Do not implement attachment picker/upload. Stub only.
- Do not implement emoji picker. Stub only.
- Do not implement TTS playback. Toggle only.
- Do not implement voice recording (mic button does nothing).
- Do not implement the four composer slots' actual mounting — only declare them.

**Acceptance criteria:**

1. Composer renders at the bottom of the thread.
2. Typing in the input grows the textarea up to 6 lines, then scrolls.
3. Enter sends on desktop, inserts newline on mobile.
4. Send button toggles between mic and send icons.
5. Sending a message adds it to the thread with `sending` state, updates to `sent` after 300ms.
6. Draft is persisted on input (debounced) and restored on mount.
7. Slash `/` opens the palette.
8. Slash command execution produces a local message.
9. Reply preview shows when `state.replyToId` is set.
10. Virtual keyboard doesn't cover composer on mobile (visualViewport).
11. Safe areas respected.
12. Extension slots declared (verifiable in the extension registration).
13. Public events handled (`chat:insert-text`, `chat:focus`, `chat:set-draft`).
14. Passes `@axe-core/playwright`.
15. Screenshots at mobile, tablet, desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch chat-core --grep "composer"
# Playwright:
#   - type in input → assert textarea grows
#   - press Enter → assert message appears in thread
#   - assert send state transitions
#   - type / → assert palette opens
#   - type /help → assert command executed
#   - mobile viewport → assert keyboard adjust
```

**Out of scope:**

- Real network send (Phase H)
- Reply flow trigger (Phase I)
- Attachment upload (Phase J)
- Emoji picker (Phase I)
- TTS (Phase I)
- Voice recording (deferred)
- Mention autocomplete (Phase I)

**Notes for future readers:**

The composer is where the user spends most of their time. Every detail matters — the auto-grow, the draft persistence, the virtual keyboard handling, the focus-after-send.

Virtual keyboard handling is the trickiest part. The `visualViewport` API tells us how much of the viewport is visible (excluding keyboard). When the keyboard opens, we shift the composer up by the keyboard height and adjust the thread's bottom padding so the last message stays visible above the keyboard. This works on iOS and Android, but the exact behavior varies by keyboard height and animation.

Draft persistence means the user can close the app, reopen it, and their draft is still there. This is expected in any modern chat app. The 500ms debounce prevents excessive SQLite writes on every keystroke.

The 300ms simulated send is a placeholder that gets replaced with real network send. The important thing is that the composer's UI reacts to `send_state` transitions — showing the message in a "sending" state immediately (optimistic UI) and settling to "sent" when the network confirms. Phase H keeps this UI but replaces the network simulation.

Slash command detection is done on input, not on submit. As soon as the user types `/`, the palette opens. As they type more characters, the palette filters. When they press Enter (with a command highlighted in the palette, or with a complete command text), the command executes. This means `/help` followed by Enter runs the command. But if the user types `/help` and doesn't press Enter, the text stays in the input as draft.

---

## 9. Wave 6 — Room management

The room management cluster is broken into six tasks because the full scope (per §13) is too large for one. Each task delivers a coherent piece.

---

### V2-47a Room creation

**Size:** M
**Spec reference:** Client Spec §13.1 (Room creation)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── rooms/
│           ├── create-room-modal.html
│           └── member-picker.html        (basic username lookup + invite link)
```

**Requirements:**

1. **Create room flow:**
   - User taps "+" in conversation list header.
   - Modal opens (`floating.open('modal', ...)`).
   - User adds members via username lookup or invite link.
   - For groups (3+ members), shows "Customize room" disclosure (name, avatar).
   - For 1:1 (exactly 2 members), customization is skipped.
   - Auto-nudge at 5+ members — the disclosure auto-expands with name field focused.
   - Tap Create.
   - `POST /rooms` with `{ member_ids: [...], name?: string, avatar?: string }` (if customized).
   - Server creates the room and returns it.
   - Client adds to `store.rooms` via `actions.addRoom`, navigates to the room.

2. **Default name** — if not customized, computed as: first two display names + " + N" (cap at 2 names). This matches the spec's default naming.

3. **Default avatar** — `<ui-profile-group>` composite of up to 4 member avatars.

4. **`<member-picker>`** — reused component for adding members. Has:
   - Username input with OPRF lookup (reuses V2-01's OPRF logic).
   - On found, shows the user's profile + "Add" button.
   - On not found, shows "Invite via link instead" with a button.
   - Selected members list with remove buttons.

   In Phase F, the invite link generation is V2-47c. For now, the "invite via link" button shows a placeholder.

5. **Validation:**
   - At least 1 member required (2 total including self).
   - Username must exist (lookup succeeds).
   - Customized name max 100 chars.

**Constraints:**

- Do not implement full member management (add/remove from existing room) — that's V2-47b.
- Do not implement invite link generation in the modal — that's V2-47c.
- Do not implement room settings editing — that's V2-47d.

**Acceptance criteria:**

1. Clicking "+" opens the create room modal.
2. Adding a member via username works.
3. Creating a room with 1 member (2 total) creates a 1:1 room.
4. Creating a room with 3+ members shows the customize disclosure.
5. Default name is "Alice + Bob" for 2 members, "Alice + Bob + 2" for 4 members.
6. Auto-nudge at 5+ members.
7. Customized name persists and appears in the room list.
8. Room appears in the conversation list after creation.
9. Navigation goes to the new room.
10. Passes `@axe-core/playwright`.

**Out of scope:**

- Full member management (V2-47b)
- Invite links (V2-47c)
- Room settings (V2-47d)
- Room avatar upload (V2-47e)

**Notes for future readers:**

The auto-nudge is subtle but important UX. When a user adds a 5th member and starts to create, they realize it's a big group. Automatically expanding the name field draws attention to the fact that "Alice + Bob + 3" is a bad name and they should probably customize it.

The default naming cap at 2 names is also deliberate. "Alice + Bob + Carol + Dave + Eve" is unreadable. "Alice + Bob + 3" is clear and tells the user at a glance it's a group.

---

### V2-47b Member management + display name resolution

**Size:** M
**Spec reference:** Client Spec §13.2 (Member management), §13.4 (Username lookup), §13.11 (Member roles)

**Deliverables:**

```
packages/app/
├── src/
│   ├── components/
│   │   └── rooms/
│   │       ├── member-list.html
│   │       └── member-row.html
│   └── lib/
│       └── rooms/
│           ├── permissions.js         (role → allowed actions)
│           └── lookup.js              (OPRF username lookup)
```

**Requirements:**

1. **`<member-list>`** — the room's member list. Uses `lists.bind` with `virtual: 'window'`, `groupBy: (m) => m.type` (users vs bots — bots deferred to v2), `stickyGroups: true`.

   Rows:
   - Users: profile + display name (with nickname override from V2-125) + role chip (owner/moderator if applicable) + action menu (remove if permitted).
   - Bots (v2): deferred.

   Empty state: "No other members" (edge case — a room always has at least the creator).

2. **Display name resolution chain** (per §13.2):
   1. Cached display name from `chat.getDisplayName(userId)` (per V2-05a).
   2. Message payload (learned from messages).
   3. `encrypted_display` from member list (not decryptable by others).
   4. Fallback: `@<last-6-chars-of-user-id>`.

   The fallback is the correct behavior — it's what the spec says. In practice, the chat plugin's cache will be populated for most users once they've messaged.

3. **`permissions.js`** — role → allowed actions matrix:
   ```js
   const matrix = {
     owner: {
       kick: true,
       deleteMessage: true,
       editMetadata: true,
       changeRetention: true,
       createSession: true,
       deleteSession: true,
       grantBots: true,
       transfer: true,
       delete: true,
       changeDisappearingTimer: true
     },
     moderator: {
       kick: true,          // Discord mode only
       deleteMessage: true, // Discord mode only
       createSession: true, // Discord mode only
       deleteSession: true, // Discord mode only
       grantBots: true      // Discord mode only
     },
     member: {
       sendMessage: true,
       uploadAttachment: true,
       addMember: true,
       createInvite: true,
       leave: true,
       deleteOwnMessage: true,
       addReaction: true,
       editOwnMessage: true,
       createSession: true  // Messenger mode only
     }
   }
   ```

   `canDo(role, action, moderationMode)` returns true/false based on role and moderation mode.

4. **`lookup.js`** — OPRF username lookup for adding members (reuses V2-01's blind/finalize):
   ```js
   export async function lookupUser(username, { auth }) {
     const { blinded, unblindFactor } = blind(username)
     const { evaluated } = await fetchJSON('/api/v1/oprf/blind', { method: 'POST', body: { blinded } })
     const token = finalize(username, decodeBase64Url(evaluated), unblindFactor)
     const lookupToken = deriveLookupToken(token)
     const res = await fetchJSON('/api/v1/users/lookup', {
       method: 'POST',
       headers: { Authorization: `Bearer ${auth.getSession().sessionToken}` },
       body: { lookup_token: encodeBase64Url(lookupToken) }
     })
     return { userId: res.user_id, encryptedDisplay: res.encrypted_display }
   }
   ```

   Note: the client can look up a user but cannot decrypt their display name (requires the user's OPRF token). The display name comes from the cache or from the fallback.

5. **Member actions** — depends on permissions:
   - Remove member (kick) — owner/moderator
   - Promote/demote — owner, Discord mode only
   - Transfer ownership — owner (V2-47f)
   - Block — any user, for their own view

   For Phase F, only "Kick" (owner/moderator) and "Block" (self) are implemented. Promote/demote and transfer ownership deferred to V2-47f.

6. **Add member action** — button at the top of the member list. Opens `<member-picker>` modal. On selection, calls `POST /rooms/:id/members`. New member appears in list after server confirms.

7. **Display name caching** — after adding a member, the client doesn't know their display name. It's cached once the member sends a message. Until then, shows the placeholder.

**Constraints:**

- Do not implement bot members (v2).
- Do not implement promote/demote (Phase F only shows the roles, doesn't allow changing them).
- Do not implement block UI here — settings section has blocked users (Phase L).

**Acceptance criteria:**

1. Member list renders all room members.
2. Owners/moderators have role chip.
3. Display names resolve via `chat.getDisplayName`.
4. Placeholders shown for unknown users.
5. Kick action available to owner/moderator, hidden for members.
6. Kick calls `DELETE /rooms/:id/members/:userId`, updates list.
7. Add member flow via lookup.
8. Passes `@axe-core/playwright`.

**Out of scope:**

- Promote/demote (V2-47f)
- Transfer ownership (V2-47f)
- Block UI (Phase L)

**Notes for future readers:**

The display name placeholder is the spec's intended behavior. "Member lists show placeholders until a message is received from that member." The client literally cannot resolve a member's display name without seeing them in a message. This is inherent to the privacy model — display names are encrypted with a key only the user has.

The permission matrix in `permissions.js` is the single source of truth for role-based UI. Components ask `canDo(role, action)` and render accordingly. This is better than scattering `if (role === 'owner')` checks throughout the UI.

---

### V2-47c Invite links + QR

**Size:** S
**Spec reference:** Client Spec §13.3 (Invite links and QR)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── rooms/
│           ├── invite-modal.html
│           └── qr-code.html              (uses qr-code-styling)
```

**Requirements:**

1. **`<invite-modal>`** — opens from the room menu "Invite via link". Generates a room invite token.

   Structure:
   ```html
   <template id="invite-modal">
     <div class="invite-modal">
       <h2>{{ title }}</h2>
       <div class="qr-container" ref="qr"></div>
       <div class="invite-link">
         <input readonly value="{{ link }}" ref="linkInput">
         <ui-button label="{{ copyLabel }}" ref="copyBtn"></ui-button>
       </div>
       <div class="invite-actions">
         <ui-button label="{{ shareLabel }}" ref="shareBtn" variant="secondary"></ui-button>
         <ui-button label="{{ regenerateLabel }}" ref="regenerateBtn" variant="secondary"></ui-button>
       </div>
       <p class="invite-expiry">{{ expiryText }}</p>
     </div>
   </template>
   ```

2. **Generate token** — `POST /rooms/:id/invites` with `{ expires_in_days: 7 }`. Returns `{ code, expires_at }`.

3. **Display link** — `https://<app-domain>/app?rail=join&code=<code>`. The link opens the join flow (extensions/core.join, Phase F stub).

4. **QR code** — uses `qr-code-styling` library. Renders to `refs('qr')`. Style: small (200×200), light theme.

5. **Copy link** — `navigator.clipboard.writeText(link)`. Toast "Copied".

6. **Share** — `navigator.share({ url: link })` (Web Share API, available on mobile and modern desktop). Falls back to copy on unsupported platforms.

7. **Regenerate** — calls `POST /rooms/:id/invites` again, which invalidates the previous code and returns a new one. Updates QR and link.

8. **Expiry text** — "This link expires on March 5, 2026" or "This link expires in 7 days".

9. **Deep link integration** — the invite link's `code` parameter is picked up by the join flow (Phase F stub or actual join flow if the extension exists).

**Constraints:**

- Do not implement the join flow here — that's V2-47c's recipient side, deferred if the extension doesn't exist. The invite link structure is the deliverable; joining via the link is a separate concern.
- Do not implement scanning (camera-based) in Phase F — deferred.

**Acceptance criteria:**

1. Modal opens from room menu.
2. Invite token generated on open.
3. Link displayed with copy button.
4. QR code renders correctly (scannable).
5. Regenerate invalidates old link and shows new one.
6. Share works on supported platforms.
7. Expiry text correct.
8. Passes `@axe-core/playwright`.

**Out of scope:**

- Join flow (separate concern)
- Camera scanning
- Invite metadata preview

**Notes for future readers:**

The invite link opens `?rail=join&code=<code>`. The `core.join` extension (V2-47c's join side) handles this route. In Phase F, the extension is a stub — it shows the invite code and a "Join room" button, but joining is limited to authenticated users who don't yet have a join endpoint implemented server-side. The client-side infrastructure exists; the server can implement `/invites/:code/join` whenever.

The QR code library (`qr-code-styling`) supports customization (colors, dots style). For v1, use defaults — a simple square QR that scans reliably.

The regenerate flow is important — if a link leaks, the user needs to invalidate it without having to delete and recreate the room. Regenerate does exactly that.

---

### V2-47d Room settings drawer

**Size:** L
**Spec reference:** Client Spec §13.5 (Room settings)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── rooms/
│           ├── room-settings.html           (the drawer, 10 sections)
│           ├── room-profile-block.html      (avatar, name, E2EE badge)
│           ├── settings-section.html        (disclosure wrapper)
│           └── settings-sections/
│               ├── customise-chat.html
│               ├── members-section.html
│               ├── notifications-section.html
│               ├── privacy-section.html
│               ├── media-storage-section.html
│               ├── retention-section.html
│               ├── moderation-section.html
│               ├── danger-zone.html
│               └── leave-room-section.html
```

**Requirements:**

1. **Display pattern:**
   - **Desktop (≥1024px):** off-canvas right drawer within Panel 3. Width `min(480px, 40%)`. No backdrop scrim. Dismiss: X, Escape, click outside.
   - **Mobile:** full-screen modal (via `floating.open('modal', ...)`).
   - **Routable:** `?rail=chat&detail=room-settings&id=<roomId>` — so it can be deep-linked.

2. **Sections** (disclosure pattern, collapse state persisted in `room_preferences`):

   **Profile block** — avatar, name, E2EE badge (at the top, always visible).

   **Customise chat** (per-user) — theme (default; per-room UI deferred v1.1), edit nicknames (opens V2-125).

   **Members** (all) — view members (opens V2-47b), add member, invite via link (opens V2-47c).

   **Notifications** (per-user) — mute (on/off/1h/8h/24h), sound, vibration.

   **Privacy** (per-user) — read receipts toggle, typing indicators toggle.

   **Media & Storage** (per-user) — auto-download (photos/videos/docs), storage used, clear cache.

   **Retention & Limits** (owner only) — message retention (uses `POST /rooms/:id/retention/preview`), max file size (per-room override).

   **Moderation** (owner only, Discord mode) — moderation mode toggle.

   **Danger Zone** (owner only) — transfer ownership (opens V2-47f), delete room (type-to-confirm).

   **Leave room** (all) — leave confirmation.

3. **1:1 rooms** — replace Members/Invites with "This conversation" section (Block, Delete chat).

4. **Icon circles on rows** — consistent visual treatment per spec §13.5.

5. **Destructive actions:**
   - Kick: single-confirm dialog.
   - Leave: single-confirm dialog.
   - Delete room: type-to-confirm ("Delete <roomName>").

6. **Persist collapse state** — each section's open/closed state persists in `_meta` under `room_settings_collapsed:<roomId>`. Default: profile and customize open, others closed.

7. **Version indicator** — show room `metadata_version` in the profile block ("Version N"). Users can see the version increments when settings change.

8. **Read/write:**
   - Per-user settings: read/write via `preferences` plugin with key prefix `room:<roomId>:<setting>`.
   - Owner settings: read/write via `PATCH /rooms/:id` for metadata, `POST /rooms/:id/retention/preview` for retention preview.

9. **i18n keys:** each section has a title and row labels. Roughly 40 keys.

**Constraints:**

- Do not implement per-room theme UI (deferred v1.1). The "Customise chat → theme" row is present but shows "Coming soon" or is hidden.
- Do not implement bot grants (v2).
- Do not implement the session controls (Phase K adds).
- Do not implement the admin panel.

**Acceptance criteria:**

1. Room settings opens from the gear icon in room header.
2. On desktop, it's an off-canvas drawer.
3. On mobile, it's a full-screen modal.
4. All 10 sections render (or 8 for 1:1 rooms).
5. Collapse state persists per room.
6. Permission gating: members don't see owner-only sections.
7. Mute, read receipts, typing indicators persist.
8. Retention preview works (owner).
9. Delete room type-to-confirm works.
10. Leave room confirms and leaves.
11. Passes `@axe-core/playwright`.

**Out of scope:**

- Per-room theme UI (v1.1)
- Bot grant UI (v2)
- Session controls (Phase K)
- Full moderation mode UI (partial — just the toggle)

**Notes for future readers:**

The off-canvas drawer on desktop is a specific UX pattern — it slides in from the right without dimming the background. This is different from a modal (which dims) and different from a sheet (which slides from bottom on mobile). The `floating` type registry has a `drawer` type for this.

The 10 sections each do different things. Customize chat is per-user appearance. Members is shared membership. Notifications is per-user. Retention is owner-only. This mix is intentional — settings covers all aspects of "this room."

Type-to-confirm for delete room is the standard pattern for destructive actions. It prevents accidental deletion by requiring the user to type the room name. This is overkill for a "leave" but appropriate for "delete" (which removes the room for everyone).

---

### V2-47e Room avatar upload

**Size:** S
**Spec reference:** Client Spec §13.7 (Room avatar upload)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── rooms/
│           └── room-avatar-upload.html
```

**Requirements:**

1. **Flow:**
   - Owner taps avatar in room settings profile block.
   - Source sheet: Camera / Photo library / Remove photo.
   - Circular crop (1:1 aspect ratio).
   - Multi-size preview.
   - Upload as encrypted attachment.
   - Update metadata JSON.
   - Broadcast `room.updated`.

2. **Constraints** (per spec):
   - Source: max 20 MB.
   - Minimum: 128×128.
   - Formats: JPEG, PNG, WebP, AVIF, HEIC.
   - Output: 512×512 AVIF q80.

3. **Implementation:**
   - Use `<input type="file" accept="image/*">` on web, Capacitor Camera on mobile.
   - Crop via a lightweight canvas-based cropper. Don't pull in a library unless absolutely necessary.
   - Encode to AVIF via `canvas.toBlob('image/avif', 0.8)` (supported in modern browsers).
   - Upload via the attachment upload pipeline (V2-81, Phase J — not ready in Phase F).
   
   **Phase F workaround:** For Phase F, upload the raw image (no crop, no AVIF conversion) via a temporary endpoint. Phase J's attachment pipeline will replace this with the real flow.

   Actually, this is a problem — the attachment upload pipeline doesn't exist yet. Let me revise:

   **Decision:** Defer the actual upload to Phase J. V2-47e in Phase F delivers:
   - The UI (source sheet, crop preview)
   - The metadata update flow
   - A stub upload that generates a placeholder `avatar_file_id` (like `placeholder-<uuid>`)

   Phase J replaces the stub with the real C2SP encryption + upload.

4. **Metadata update** — after upload, `PATCH /rooms/:id` with the new metadata JSON containing the new `avatar_file_id`.

5. **Remove photo** — same flow, clears the avatar.

6. **Broadcast** — server publishes `room.updated`; client updates `store.rooms[roomId].metadata`.

**Constraints:**

- Do not implement real encryption/upload in Phase F. Stub for now.
- Do not implement camera capture (defer to V2-54, Phase P).

**Acceptance criteria:**

1. Owner sees "Change avatar" on room avatar.
2. Clicking opens source sheet.
3. Photo selection opens crop UI.
4. Save updates metadata (stubbed upload).
5. Remove clears avatar.
6. Non-owners can't change avatar.
7. Passes `@axe-core/playwright`.

**Out of scope:**

- Real encryption (Phase J)
- Real AVIF conversion (Phase J)
- Camera capture (Phase P)

**Notes for future readers:**

The avatar upload is intentionally broken into two phases. The UI and metadata flow are independent of the actual encryption/upload pipeline. Phase F builds the UX; Phase J wires it up to the real C2SP pipeline.

The 512×512 AVIF output is deliberate — small enough to load fast, large enough to look good at any display size (avatars rarely exceed 128px display size).

---

### V2-47f Leave, delete, transfer ownership

**Size:** M
**Spec reference:** Client Spec §13.10 (Leaving and deletion), §13.11 (Member roles), §13.4 (Owner transfer flow)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── rooms/
│           ├── leave-confirmation.html
│           ├── delete-confirmation.html
│           ├── transfer-initiation.html
│           ├── transfer-received.html      (shown to recipient)
│           └── transfer-pending.html       (shown to owner while pending)
```

**Requirements:**

1. **Leave room (member):**
   - Tapping "Leave room" in settings shows confirmation.
   - On confirm: `POST /rooms/:id/leave`.
   - Client removes the room from `store.rooms`, removes from `store.roomOrder`.
   - Navigate to conversation list.
   - Local messages remain (visible in local storage, room shows as "left" state).
   - Rejoining later starts fresh (no history from before).

2. **Leave room (owner):**
   - If owner is sole member: "leave" = delete room. Show type-to-confirm dialog.
   - If owner has other members: must transfer ownership first. Show error "Transfer ownership before leaving" with a "Transfer" button.

3. **Delete room (owner):**
   - Type-to-confirm (type room name).
   - `DELETE /rooms/:id`.
   - Removes for all members.
   - System message "This room was deleted by <owner>".

4. **Transfer ownership flow:**
   - Owner initiates: `POST /rooms/:id/transfer-ownership` with `{ recipient_id }`.
   - Server returns `{ transfer_id, expires_at }`.
   - Owner sees "Waiting for <name> to accept" state with cancel option.
   - Recipient receives `room.transfer_initiated` on user channel (from socket — V2-36b handles this, but the app receives the event in Phase F via a listener).
   - Recipient sees a modal "You've been asked to own this room. Accept?" with Accept/Decline.
   - On Accept: `POST /rooms/:id/transfer-ownership/accept`.
   - On Decline: `POST /rooms/:id/transfer-ownership/cancel`.
   - Both parties see `room.transfer_accepted` or `room.transfer_cancelled`.
   - Owner's role becomes `member`; recipient's role becomes `owner`.

5. **Socket events** (from V2-36b):
   - `room.transfer_initiated` — recipient shows prompt.
   - `room.transfer_accepted` — both parties update local state.
   - `room.transfer_cancelled` — both parties update local state.

6. **Pending state:** between initiation and acceptance, owner cannot leave. Show the pending UI.

7. **Cancel:** owner can cancel pending transfer via `POST /rooms/:id/transfer-ownership/cancel`.

8. **Timeout:** if the transfer isn't accepted within 7 days (server-determined), it expires. Client shows an expired state on next sync.

**Constraints:**

- Do not implement the actual MLS member removal here. That's Phase H. In Phase F, the transfer/leave completes locally; Phase H will add the pending_mls_removes coordination.
- Do not implement immediate deletion UI updates for other members. They receive `room.deleted` via socket (Phase I wires the handler).

**Acceptance criteria:**

1. Member leaves room, room disappears from list.
2. Owner tries to leave with members → error and transfer prompt.
3. Owner transfers, recipient accepts, roles swap.
4. Recipient declines, owner remains.
5. Owner cancels transfer.
6. Delete room requires type-to-confirm.
7. Delete room removes for all (other members see it disappear via socket).
8. Passes `@axe-core/playwright`.

**Out of scope:**

- MLS member removal (Phase H)
- Immediate propagation of room.deleted to other members (Phase I)

**Notes for future readers:**

The transfer flow has three states, each with a different UI:
- **Pending (owner side):** "Waiting for Alice to accept. [Cancel]"
- **Received (recipient side):** "Alice wants to transfer this room to you. [Accept] [Decline]"
- **Accepted:** both sides show normal owner state

The pending state persists across sessions — if the owner closes the app, the pending transfer is still active on their next login. This requires persisting the pending transfer state in `_meta` (key: `pending_transfer:<roomId>`).

The 7-day expiry is server-side. The client shows the pending state indefinitely until a socket event or sync response indicates it expired.

`/leave` command (V2-14) calls the same API and shows the same transfer error. The two paths (settings button, slash command) converge on the same handler.

---

## 10. Wave 7 — Personalization

---

### V2-124 Room ordering

**Size:** M
**Spec reference:** Client Spec §13.8 (Room list ordering)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           ├── room-order-handle.html       (drag handle within rows)
│           └── room-list-reorder-mode.html  (activation of reorder mode)
```

**Requirements:**

1. **Default ordering** — by join date ascending (oldest first). New rooms append to bottom. This is the initial `store.roomOrder` when the user has no manual ordering.

2. **Reorder mode** — activated from a menu in the conversation list header (or a long-press on any row). Once active:
   - Each row shows a drag handle icon.
   - Drag-and-drop reorders.
   - Keyboard: Alt+↑ / Alt+↓ on focused row moves it up/down.
   - "Reset to default" button in the header.
   - "Done" button exits reorder mode.
   - Filters are disabled while in reorder mode.

3. **Persistence** — every reorder updates `store.roomOrder` via `actions.moveRoom`. Debounced 500ms. Then `PATCH /users/me/room-order` with the new order array.

4. **Cross-device sync** — `room_order.sync` events from server update `store.roomOrder`. Same order on all devices.

5. **Drag implementation** — use Pointer Events (not HTML5 drag-and-drop, which doesn't work on mobile):
   - `pointerdown` on handle starts drag
   - `pointermove` translates the row visually
   - `pointerup` commits the new position
   - Auto-scroll the list if dragged near edges

6. **Keyboard implementation:**
   - Focused row + Alt+↑ → move up one position
   - Focused row + Alt+↓ → move down one position
   - Announced via `aria-live` region ("Moved to position 3")

7. **Reset to default** — sorts rooms by join date (from `room.join_date`), sends new order.

8. **Visual feedback** — dragged row has elevated shadow, slight opacity change. Drop target has a highlighted gap.

**Constraints:**

- Do not implement filters interacting with reorder mode (filters deferred to v1.1).
- Do not implement section-based reordering (no sections in v1).

**Acceptance criteria:**

1. Reorder mode activates from header menu.
2. Drag reorders rooms.
3. Keyboard Alt+↑/↓ reorders.
4. Order persists after reload.
5. Order syncs across devices (verifiable via two browser contexts).
6. Reset to default restores join-date order.
7. Passes `@axe-core/playwright`.

**Out of scope:**

- Filter integration (v1.1)
- Folder/section grouping (not in scope)

**Notes for future readers:**

Drag-and-drop is famously hard to get right. Pointer Events + manual reorder is more work than HTML5 drag-and-drop, but it's the only way to make it work on mobile. HTML5 DnD simply doesn't trigger on touch.

The debounced persistence is critical. Without it, dragging a room fires 20 `PATCH` requests as it moves through positions. With it, one request fires after the drag settles.

The keyboard reorder is not just accessibility — it's a faster way to reorder for power users. Alt+↑/↓ is the standard pattern (used in Notion, Linear, etc.).

---

### V2-125 Nicknames

**Size:** M
**Spec reference:** Client Spec §11.20 (Nicknames)

**Deliverables:**

```
packages/app/
├── src/
│   ├── components/
│   │   └── rooms/
│   │       └── edit-nicknames.html
│   └── lib/
│       └── nicknames/
│           └── store.js
```

**Requirements:**

1. **Nickname storage** — per-room, per-user aliases. Stored in `nicknames` table (added in V2-10).

2. **Edit flow** — Room Settings → Customize chat → Edit nicknames. Shows a list of room members with a text input for each nickname. Save writes to `nicknames` table.

3. **Display rules** — per spec §11.20:
   - **Shown:** chat thread sender names, member list, reply preview, mention autocomplete, profile view.
   - **Not shown:** to other members (user-scoped), on the user's own messages.

   This means: when user A sets a nickname for user B, A sees the nickname in all their UI. But user B doesn't see it, and user C doesn't see it. Nicknames are personal aliases.

4. **Resolution** — components call `chat.getNickname(roomId, userId)` (from V2-05a). If present, use it; otherwise use display name.

5. **Sync** — nicknames are stored in `user_preferences` under key `nicknames:<roomId>`. They sync across devices (via preferences plugin's server sync). Cross-device consistency means the user sees the same nicknames everywhere.

6. **Fallback** — if no nickname set, shows display name.

7. **Retention** — when a member leaves the room, their nickname remains in local storage but is hidden. If they rejoin, the nickname is visible again.

**Constraints:**

- Do not implement nicknames shown to other members. Nicknames are user-scoped only.
- Do not implement nickname for the current user's own messages (own messages show "You" or nothing).

**Acceptance criteria:**

1. Edit nicknames UI renders in room settings.
2. Nickname changes persist and appear in thread/member list.
3. Nickname doesn't show to other members (verifiable via two contexts).
4. Nicknames sync across user's devices.
5. Fallback to display name when no nickname.
6. Passes `@axe-core/playwright`.

**Out of scope:**

- Global nicknames (only per-room)
- Nickname display for users not in a shared room

**Notes for future readers:**

Nicknames are the user's private nickname for other users. They're a personal alias system — "I'll call this person 'Boss' in this room, regardless of what they call themselves." This is different from display names (which are set by the user themselves).

The "not shown to other members" rule is important. If nicknames were shared, user A could rename user B to something offensive and user C would see it. By keeping nicknames user-scoped, each user can call others whatever they want without imposing on others.

Sync via `user_preferences` means: if Alice sets Bob's nickname to "Bobby" on her phone, when she opens her laptop, Bob is "Bobby" there too. This is expected behavior — the user's personal view should be consistent across their devices.

---

### V2-20 Username generation mode

**Size:** M
**Spec reference:** Client Spec §16.3 (Register view, generated username mode)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── username/
│   │       ├── generator.js              (word lists, generation)
│   │       └── wordlists/
│   │           ├── ocean.js              (7,776 words)
│   │           └── forest.js             (7,776 words)
│   └── components/
│       └── auth/
│           ├── auth-register-mode-toggle.html
│           ├── auth-username-generator.html   (theme picker, candidates, reroll)
│           ├── username-candidate.html        (one candidate)
│           └── auth-save-generated-username.html  (mandatory save screen)
```

**Requirements:**

1. **Mode toggle** — at the top of `auth-register-view`, add a two-option segmented control: "Choose your own" (default) | "Generate one".

2. **"Choose your own" mode** — existing behavior (V2-48b).

3. **"Generate one" mode** — replaces the username field with:
   - Theme picker: Ocean | Forest
   - 5 generated candidates (4 words + 4 digits, hyphenated, lowercase)
   - "Reroll" button
   - Each candidate is selectable via radio buttons
   - Selected candidate becomes the username for registration

4. **Word lists** — 7,776 words each (for 6^5 uniqueness patterns). Stored as JSON arrays in the word list files.

   Ocean words: `coral`, `dolphin`, `lagoon`, `wave`, `tide`, `reef`, `anemone`, `kelp`, `jellyfish`, `octopus`, `salmon`, `anchor`, `harbor`, `sail`, `voyage`, ... etc.

   Forest words: `maple`, `birch`, `wolf`, `deer`, `moss`, `fern`, `oak`, `pine`, `willow`, `fox`, `bear`, `owl`, `mushroom`, `acorn`, ... etc.

   Note: the word lists are much shorter than 7,776 words each in a first pass. Real lists at 7,776 words are substantial. Alternative: use a shorter list (say 512 words) and generate 4 words from it — that's `512^4 = 68.7 billion` combinations, plenty of uniqueness. Adjust the spec accordingly.

   **Decision:** 512-word lists (smaller). 4 words from 512 = 68.7 billion combinations. 4 digits = 10,000 variations per word combo. Total uniqueness: astronomical.

5. **Generation format** — `word1-word2-word3-word4-NNNN` where words are from the selected theme and `NNNN` is a random 4-digit number (0000-9999). Lowercase, hyphenated.

6. **Save screen** — after selecting a candidate and clicking "Create account" (which triggers registration):

   After registration succeeds but before redirecting to `/app.html`:
   - Show `<auth-save-generated-username>` screen.
   - Display the username prominently.
   - Copy button.
   - Download as .txt button.
   - "Continue" button disabled until BOTH Copy (or Download) AND typing the last two words.
   - Confirmation input: "Type the last two words of your username."

7. **Confirmation logic** — `refs('confirmInput').value.trim().toLowerCase()` must match the last two words (e.g., for `coral-dolphin-lagoon-4729`, last two words are `lagoon-4729`).

   Wait — "last two words" from a 4-word + 4-digit format. The user needs to type the last two tokens. For `coral-dolphin-lagoon-4729`, the last two tokens are `lagoon-4729` (or maybe just `lagoon` and `4729`). Let me clarify: the last two words of the username, e.g., `lagoon` and `4729` (separated by dash in the username). So the confirmation string is `lagoon-4729`.

8. **Registration flow (generated mode):**
   1. User selects theme, rerolls if desired, selects candidate.
   2. User fills in display name, password, ALTCHA, invite code.
   3. Clicks "Create account".
   4. Same registration flow as V2-48b, but the username is the generated one.
   5. After registration success, show the save screen instead of directly redirecting.
   6. After save confirmation, redirect to `/app.html`.

9. **i18n keys:**
   - `auth_register_mode_choose` — "Choose your own"
   - `auth_register_mode_generate` — "Generate one"
   - `auth_register_theme_ocean` — "Ocean"
   - `auth_register_theme_forest` — "Forest"
   - `auth_register_reroll` — "Reroll"
   - `auth_save_username_title` — "Save your username"
   - `auth_save_username_body` — "Your username is how you'll log in. Save it now — it cannot be recovered."
   - `auth_save_username_copy` — "Copy"
   - `auth_save_username_download` — "Download as .txt"
   - `auth_save_username_confirm_prompt` — "Type the last two words of your username to confirm"
   - `auth_save_username_confirm_label` — "Confirmation"
   - `auth_save_username_continue` — "Continue to app"

10. **Username shown in settings** — after registration, the generated username appears in Settings → Account → Profile as read-only, with a "Generated" badge/indicator.

11. **Stored somewhere accessible** — the generated username is only stored in secureStorage as part of the session's `username` field (set on first login after registration). If the user logs out before saving, they'll need to remember the username to log back in. The save screen emphasizes this.

**Constraints:**

- Do not regenerate a username after account creation. The username is immutable.
- Do not allow the user to change the generated username to a chosen one. Once generated, it's permanent.
- Do not allow entering the generated username in the "choose your own" mode (they're separate flows).

**Acceptance criteria:**

1. Mode toggle appears in register view.
2. "Generate one" mode shows theme picker + 5 candidates.
3. Reroll generates new candidates.
4. Selecting a candidate fills it into the registration flow.
5. Registration succeeds, then shows save screen.
6. Copy and Download both work.
7. Continue button disabled until both actions + confirmation.
8. Wrong confirmation shows error.
9. Redirect to `/app.html` after confirmation.
10. Username appears in Settings → Account → Profile after registration.
11. Passes `@axe-core/playwright`.

**Out of scope:**

- Multiple username changes (not allowed)
- Custom themes beyond ocean/forest (v1.1 may add more)
- Username claiming (user can't claim a generated username elsewhere)

**Notes for future readers:**

The save screen is the critical piece of the generated username flow. Generated usernames like `coral-dolphin-lagoon-4729` are hard to remember, so users MUST save them somewhere. The forced confirmation (typing the last two words) ensures they've captured it correctly, not just dismissed the screen.

The theme system (ocean/forest) gives users an aesthetic choice that also affects memorability. A "forest" user might remember "wolf-oak-fern-2847" more easily than a random ocean name. This is a subtle UX improvement over purely random generation.

The word lists should be 512 words each, not 7,776 as originally specified. 512 is enough for billions of unique combinations and is achievable for the team. The character of the username (two thematic words, one adjective, one noun) can be preserved with 512 words.

The generated username is immutable. If a user generates `coral-dolphin-lagoon-4729`, they can't change it to `myname` later. This is deliberate — the generated name is meant to be arbitrary, and changing it would break the "privacy-first" intent (chosen usernames can be enumerated).

---

## 11. Phase acceptance criteria

The phase is complete when:

1. All 18 tasks have merged and passed their individual acceptance criteria.
2. `client-verification.md` has a Phase F section documenting:
   - The messenger shell layout breakpoints
   - The chat extension registration
   - The core commands
   - The room management flows
   - The username generation word lists
3. End-to-end test passes:
   - Register with generated username, confirm save screen
   - Login, land on app shell
   - See empty conversation list
   - Create a room with another user
   - Send a message (locally simulated)
   - See the message in the thread
   - Run `/help`, `/status`, `/whoami` commands
   - See local messages in thread
   - Configure room settings (mute, privacy)
   - Leave the room
4. All Playwright tests pass across mobile, tablet, desktop viewports.
5. `pnpm --filter @atoll/app build` succeeds for all six platforms.
6. `@axe-core/playwright` passes on all UI.
7. Screenshots of every major surface in both themes.

---

## 12. What this unlocks

- **Phase G (Wrapper projects)** can proceed in parallel — Caps and Tauri wrapper configs are ready for real apps.
- **Phase H (MLS)** can begin. The message thread and composer are ready for real encryption. The composer's simulated send gets replaced with the real network send.
- **Phase I (Messaging features)** can begin. Every surface where editing, reactions, replies, mentions will land exists.
- **Phase J (Attachments)** can begin. The `<message-attachment>` stub gets replaced, the composer's attachment picker gets real behavior.
- **Phase K (Calls, sessions)** can begin. The thread's session indicators get real data. The room header's phone/headphones buttons become functional.
- **Phase L (Settings)** can begin. The room settings drawer's stubs get replaced with real section UI.

---

## 13. Deferred from this phase

- **MLS encryption** — Phase H. Phase F simulates message sending.
- **Message editing, reactions, replies, mentions, disappearing messages** — Phase I.
- **Attachments** — Phase J. Stubs only.
- **Calls and sessions** — Phase K.
- **Settings UI** — Phase L. Room settings drawer is present but stubs many sections.
- **Notifications** — Phase M. No in-app banner yet.
- **Extension system** — Phase N. Extensions have minimal registration in Phase F.
- **Per-room theming** — v1.1. Token infrastructure exists; no UI.
- **Emoji picker** — Phase I. Stub only.
- **Sticker picker** — Phase I. Stub only.
- **TTS** — Phase I. Toggle only.
- **Search** — v1.1.
- **Starring** — v1.1.
- **Bot infrastructure** — v2.

---

**End of Phase F.**

---

## Ready for Phase G?

Say "yes" and I'll write `07-phase-g-wrapper-projects.md` (V2-55 Capacitor project, V2-56 Tauri project — both L-sized, setting up the actual native project directories, icons, launch screens, and native plugin dependencies that Phase P will build on top of).

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-49, V2-45, V2-84; shell/list/thread/composer from inventory.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- `app.html` now composes `chat-app-shell`, `chat-conversation-list`, `chat-message-thread` and
  `chat-composer` through the shell slot. Desktop uses two floating panes; mobile collapses to the
  thread column with the bottom nav.
- The shared components come from `@atoll/ui`; the app contains no second copy of the chat UI.
- Deep screens continue to render through the router plugin outlet rather than new top-level URLs.
- Full message persistence, MLS send/receive (V2-204), and the Phase A-gated list-anchoring behaviour
  remain Phase H/I work.
