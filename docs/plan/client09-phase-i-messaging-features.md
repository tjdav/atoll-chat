# Phase I — Messaging Features

**File:** `spec/phases/09-phase-i-messaging-features.md`
**Tasks:** 17
**Purpose:** Complete the messaging surface that Phase F stubbed and Phase H enabled with real MLS. Editing, reactions, replies, mentions, disappearing messages, read receipts, typing indicators, markdown rendering, link previews, voice messages, transcription, text-to-speech, emoji picker, bundled stickers, and the polished sending states and new-messages divider that Phase F's minimal implementation leaves incomplete.
**Dependencies:** Phase H merged. Messages are MLS-encrypted end-to-end. Room metadata is encrypted. Outbox works.

---

## 1. Phase outcome

When Phase I is done, the chat surface matches Client Spec §11 in full:

1. **Message actions** — long-press (mobile) / right-click or hover bar (desktop) opens a context menu with copy, reply, react, delete for me, read aloud, edit, show original, unsend, and remove (owner).
2. **Editing** — sender can edit within 15 minutes. Signed edit chain. "Show original" reveals the full history.
3. **Reactions** — emoji picker opens on the add-reaction button. Reactions render as chips below the message. Real-time updates via socket.
4. **Replies** — swipe-right (mobile), hover bar (desktop), reply preview above composer, quoted snippet tappable to jump.
5. **Mentions** — `@` opens an autocomplete popover. Mention payload with offset/length. Mentions render as accent pills. Notification override.
6. **Disappearing messages** — 24h / 7d / 90d timer per room. Sender computes `expires_at`. Cleanup task removes expired messages locally. Edits inherit the timer.
7. **Read receipts** — "Read N" per message from `read_by_count`. Live updates via `read.count`. Mutual setting gates display.
8. **Typing indicators** — composer emits `client-typing.start/stop`. "Alex is typing…" replaces preview in conversation row. Auto-timeout.
9. **New messages divider** — appears at last-read position on room open. Hides when scrolled past.
10. **Sending states** — polished icons per spec §11.2 (queued clock, sending arrow, sent nothing, read "Read N", failed retry).
11. **Markdown** — bold, italic, strikethrough, inline code, links, lists, block quotes. Async rendering via markdown library.
12. **Link previews** — client-side fetch with 3s timeout. Fallback card. Optional server proxy.
13. **Voice messages** — press-hold to record, slide-left to cancel, hands-free mode, waveform peaks, 30-min max, in-thread playback.
14. **Transcription** — local STT via Moonshine Tiny/Small or Whisper Tiny. Fast/Accurate/Multilingual labels. Bad-transcript detection.
15. **Read aloud (TTS)** — Supertonic 3. Composer toggle. Sentence-level control. Auto-resume. Keyboard shortcut.
16. **Emoji picker** — `emoji-picker-element` integration.
17. **Bundled stickers** — ships with the app. Entrance transitions. Shared packs (encrypted attachments) also work through the same attachment pipeline that lands in Phase J.

Phase I replaces the Phase F stubs for `<message-attachment>` (still Phase J's job), emoji picker, and sending states. The composer's attachment button, TTS toggle, and sticker trigger get real implementations.

---

## 2. Prerequisites

From Phase H:

- **V2-94** — MLS message send/receive
- **V2-88 through V2-93** — Full MLS lifecycle
- **V2-103, V2-104** — Outbox and optimistic send
- **V2-135, V2-136** — RMK and room metadata encryption

From Phase F:

- **V2-45** — Message thread (with `send-state`, `edited`, `group-first`, `group-last` attributes already wired)
- **V2-46** — Composer (with four declared slots, public events, reply preview, attachment stub, emoji stub, TTS stub)
- **V2-44** — Conversation list (with preview placeholder, typing slot, draft slot)
- **V2-13, V2-14** — Slash palette and core commands

From Phase D:

- All 27 primitives
- Floating controller (all ten types)
- Socket plugin with event dispatch
- Lifecycle plugin

From Phase C:

- **V2-05a** — Chat plugin (`getDisplayName`, `getMentionUsers`, `registerThread`)
- **V2-03** — Sync plugin

From external:

- Server endpoints for:
  - `PATCH /rooms/:id/messages/:msg_id` (edit)
  - `DELETE /rooms/:id/messages/:msg_id` (delete/unsend)
  - `POST /rooms/:id/messages/:msg_id/reactions`
  - `DELETE /rooms/:id/messages/:msg_id/reactions/:reaction_id`
  - `POST /rooms/:id/read-state` (read receipts)
  - `PATCH /rooms/:id` (disappearing timer in room metadata)
  - Client events `client-typing.start` / `client-typing.stop` on the socket
- Server socket events: `message.edited`, `message.deleted`, `reaction.added`, `reaction.removed`, `read.count`
- Model hosting endpoints for STT/TTS (Phase I uses them but they exist in the OpenAPI already)
- `altcha.enabled: true` (not needed here; mentioned for completeness)

---

## 3. Wave structure

**Wave 1** — Foundation (2 tasks, parallel, no internal deps):

- V2-107 Message context menu (L)
- V2-117 Markdown rendering (M)

**Wave 2** — Message content interactions (4 tasks, parallel, depend on Wave 1):

- V2-105 Message editing (M)
- V2-109 Reply / quote (M)
- V2-110 Sending states visual polish (S)
- V2-112 New messages divider (S)

**Wave 3** — Real-time signals (2 tasks, parallel):

- V2-113 Read receipts (M)
- V2-114 Typing indicators (S)

**Wave 4** — Reactions and mentions (3 tasks, parallel, depends on Wave 1):

- V2-122 Emoji picker (S) — gates V2-108
- V2-108 Reactions (M) — depends on V2-122
- V2-115 @mentions (M)

**Wave 5** — Timed and enriched content (2 tasks, parallel):

- V2-116 Disappearing messages (M)
- V2-118 Link previews (M)

**Wave 6** — Rich media (4 tasks, parallel, depends on Wave 1):

- V2-119 Voice messages (M)
- V2-120 Transcription (L) — depends on V2-119
- V2-121 TTS read-aloud (L)
- V2-123 Bundled stickers (M)

**Wave 7** — Edit history (1 task, depends on V2-105):

- V2-106 Edit history (S)

---

## 4. Wave 1 — Foundation

---

### V2-107 Message context menu

**Size:** L
**Spec reference:** Client Spec §11.7 (Message context menu), §6.6 (Navigation patterns)

**Deliverables:**

```
packages/app/
├── src/
│   ├── components/
│   │   ├── chat/
│   │   │   ├── message-context-menu.html
│   │   │   └── message-hover-bar.html    (desktop only)
│   │   └── primitives/
│   │       └── ui-menu.html              (generic menu primitive)
```

**Requirements:**

1. **`<ui-menu>`** — a generic menu primitive built on `floating.open('contextmenu', ...)`:
   - Accepts `items` attribute (JSON array of `{ id, label, icon?, variant?, separator? }`)
   - Emits `select` with `{ id }`
   - Handles keyboard nav (arrows, Enter, Escape)
   - Rendered with `role="menu"`, items with `role="menuitem"`

2. **`<message-context-menu>`** — composes `<ui-menu>` with the message-specific items:
   - **Universal:** Copy, Reply, React, Select, Delete for me, Read aloud
   - **Sender-only (within 24h):** Unsend
   - **Sender-only (within 15 min):** Edit
   - **Edited messages:** Show original
   - **Owner in Discord mode:** Delete (any message)
   - **Disabled state:** Items not available are omitted, not shown disabled

3. **Trigger detection:**
   - **Mobile:** long-press (500ms) on a bubble
   - **Desktop:** right-click on bubble, OR click on the hover bar's overflow button
   - Suppress browser context menu on `.chat-bubble` elements only

4. **`<message-hover-bar>`** — desktop-only compact strip that appears on message hover:
   - Quick actions: react (opens picker), reply, edit (if permitted), overflow (opens full context menu)
   - Positioned via `floating.open('tooltip', ...)` with interaction enabled
   - Hidden on touch devices (`platform.viewport === 'mobile'`)

5. **Menu positioning** — opens at the pointer position (context menu) or at the bubble's right edge (mobile long-press):
   ```js
   client({ refs, floating, signal }) {
     refs('bubble').addEventListener('contextmenu', (e) => {
       e.preventDefault()
       floating.open('contextmenu', {
         reference: virtualElementFromPoint(e.clientX, e.clientY),
         content: menuElement,
         signal
       })
     }, { signal })
   }
   ```

6. **Actions dispatch** — each item, when selected, emits a named event:
   ```js
   emit('message-action', { messageId, action: 'copy' })
   emit('message-action', { messageId, action: 'reply' })
   emit('message-action', { messageId, action: 'edit' })
   emit('message-action', { messageId, action: 'delete-for-me' })
   emit('message-action', { messageId, action: 'unsend' })
   emit('message-action', { messageId, action: 'read-aloud' })
   emit('message-action', { messageId, action: 'show-original' })
   emit('message-action', { messageId, action: 'delete-any' })
   emit('message-action', { messageId, action: 'react' })
   emit('message-action', { messageId, action: 'select' })
   ```

   The thread listens to these events and routes them to the appropriate handler.

7. **Action handlers in thread:**

   - `copy` — `navigator.clipboard.writeText(plaintext)`, show toast "Copied"
   - `reply` — set `state.replyToId = messageId`, focus composer
   - `edit` — if within window, open composer in edit mode (handled by V2-105)
   - `delete-for-me` — locally hide the message: `msgStore.update(messageId, { hidden: true })`
   - `unsend` — V2-105's flow (server delete, tombstone everyone)
   - `read-aloud` — V2-121's flow (TTS from this message)
   - `show-original` — V2-106's flow (open version history)
   - `delete-any` — owner-only, same server flow as unsend but any sender
   - `react` — V2-108's flow (open emoji picker anchored to bubble)
   - `select` — enter multi-select mode (v1.1, disabled in Phase I)

8. **Permissions** — computed per message:
   ```js
   getters: {
     canEdit: ({ state, store }) =>
       state.isOwn &&
       !state.message.deleted_at &&
       (Date.now() - new Date(state.message.created_at).getTime()) < 15 * 60 * 1000,
     canUnsend: ({ state }) =>
       state.isOwn &&
       !state.message.deleted_at &&
       (Date.now() - new Date(state.message.created_at).getTime()) < 24 * 60 * 60 * 1000,
     canDeleteAny: ({ state, store }) =>
       store.rooms[state.message.room_id]?.my_role === 'owner' &&
       store.rooms[state.message.room_id]?.moderation_mode === 'discord'
   }
   ```

9. **Accessibility:**
   - `role="menu"` on the surface
   - Arrow keys navigate items
   - Enter/Space selects
   - Escape closes and returns focus to the trigger
   - Focus trap during menu open

**Constraints:**

- Do not add items not in the spec. If a future feature adds actions, extend here and update the surface.
- Do not show disabled items. Omit them entirely.
- Do not show the hover bar on mobile.
- Do not fire contextmenu on anything other than `.chat-bubble` — allow native context menus on other elements.
- Do not implement the actions themselves; this task only builds the menu and emits events.

**Acceptance criteria:**

1. Right-click on a desktop message bubble opens the context menu at the pointer.
2. Long-press on a mobile bubble opens the context menu.
3. Hover over a message on desktop shows the hover bar with react/reply/edit/overflow.
4. Menu items render per permissions.
5. Selecting an item emits the correct `message-action` event.
6. Escape closes the menu.
7. Arrow keys navigate.
8. Focus returns to the bubble after close.
9. Passes `@axe-core/playwright`.
10. Screenshots at mobile and desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "context menu"
# Playwright:
#   - right-click → assert menu opens
#   - select copy → assert clipboard
#   - select reply → assert reply-to set
#   - long-press on mobile → assert menu
```

**Out of scope:**

- The actions themselves (edit, react, reply implemented by later tasks in this wave)
- Multi-select mode (v1.1)

**Notes for future readers:**

The context menu is the hub for all message interactions. Every feature in Phase I that touches a message goes through this menu. Getting the permission logic right here is important — showing "Edit" to a non-sender or on an old message is a UX bug.

The `<ui-menu>` primitive is reused by other parts of the app: room menu, header overflow menu, bot settings dropdowns. Building it once here means Phase N (extensions) and later phases can use it without duplication.

The hover bar on desktop is a UX convention that users expect (Discord, Slack, Telegram all have it). But it's easy to over-engineer. The spec says "compact strip with react, reply, edit, overflow" — four actions, not the full menu. The overflow button opens the full context menu.

The `select` action is present in the spec but disabled in Phase I — multi-select requires additional UI (selection mode, batch actions) that's deferred. The item shows in the menu with no-op behavior, or is omitted entirely. I'm omitting it to avoid confusion.

---

### V2-117 Markdown rendering

**Size:** M
**Spec reference:** Client Spec §11.15 (Markdown formatting)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── markdown/
│   │       ├── render.js                (async markdown parser)
│   │       └── config.js                (allowed tags, sanitize)
│   └── components/
│       └── chat/
│           └── message-body.html        (renders markdown or plain)
```

**Requirements:**

1. **Supported syntax:**
   - Bold: `**text**`
   - Italic: `*text*`
   - Strikethrough: `~~text~~`
   - Inline code: `` `code` ``
   - Links: `[text](url)`
   - Bullet lists: `- item`
   - Numbered lists: `1. item`
   - Block quotes: `> text`

   Not supported: headings, tables, images, nested lists, code blocks (inline code only).

2. **Parser** — use a lightweight markdown library. `marked` or `snarkdown` are candidates. I recommend `snarkdown` (1KB, sufficient for the supported syntax) or a custom hand-rolled parser (~80 lines for this narrow subset).

   **Decision:** use `snarkdown` for simplicity and small bundle. Add `dompurify` for sanitization.

3. **`config.js`** — allowed HTML tags after parsing:
   ```js
   export const ALLOWED_TAGS = ['strong', 'em', 'del', 'code', 'a', 'ul', 'ol', 'li', 'blockquote', 'br', 'p']
   export const ALLOWED_ATTRS = {
     a: ['href', 'target', 'rel']
   }
   ```

   Links get `target="_blank"` and `rel="noopener noreferrer"`.

4. **`render.js`** — async markdown renderer:
   ```js
   export async function renderMarkdown(source) {
     const { default: snarkdown } = await import('snarkdown')
     const { default: DOMPurify } = await import('dompurify')
     const html = snarkdown(source)
     return DOMPurify.sanitize(html, {
       ALLOWED_TAGS,
       ALLOWED_ATTRS,
       ALLOW_DATA_ATTR: false
     })
   }
   ```

5. **`<message-body>`** — replaces the plain `<div class="bubble-body">{{ text }}</div>` from V2-45. Uses an async getter:
   ```html
   <template id="message-body">
     <div class="body">
       <span class="fallback" hidden="{{ hasRendered }}">{{ plaintext }}</span>
       <span ref="output"></span>
     </div>
   </template>
   ```

   Wait — the async getter pattern. Let me use it:
   ```js
   getters: {
     renderedHtml: async ({ state, signal }) => {
       const text = state.text     // read before await
       const { renderMarkdown } = await import('../lib/markdown/render.js')
       return renderMarkdown(text)
     },
     fallbackText: ({ state }) =>
       state.renderedHtml === undefined ? state.text : ''
   }
   ```

   Then the template:
   ```html
   <template id="message-body">
     <span class="fallback" hidden="{{ noFallback }}">{{ fallbackText }}</span>
     <span class="rendered" hidden="{{ rendering }}" ref="output"></span>
   </template>
   ```

   The output span uses `client()` + `observe('renderedHtml', ...)` to write HTML:
   ```js
   client({ state, refs, signal, observe }) {
     const apply = (html) => {
       if (!html) return
       refs('output').innerHTML = html
     }
     apply(state.renderedHtml)
     observe('renderedHtml', apply)
   }
   ```

   **Note on security:** the `innerHTML` usage is safe because `dompurify` sanitizes the output. The final HTML contains only allowed tags and attributes.

6. **Link handling** — clicking a link opens the OS default browser, not the webview:
   ```js
   client({ refs, signal, platform }) {
     refs('output').addEventListener('click', (e) => {
       const anchor = e.target.closest('a[href]')
       if (!anchor) return
       e.preventDefault()
       if (platform.runtime !== 'web') {
         // Use Capacitor Browser or Tauri shell
         const { openExternal } = platform
         openExternal(anchor.href)
       } else {
         window.open(anchor.href, '_blank', 'noopener,noreferrer')
       }
     }, { signal })
   }
   ```

7. **Performance** — the async getter caches the rendered result. Multiple reads of the same message don't re-parse. `snarkdown` parses in ~1ms for typical messages.

8. **Integration with V2-45** — replace the plaintext render in `<message-bubble>` with `<message-body text="{{ text }}">`.

9. **Fallback** — if the markdown parser fails (malformed input, library error), the fallback shows the plain text as-is. No crash.

**Constraints:**

- Do not allow raw HTML in messages. All user input goes through `snarkdown` (which escapes) then `dompurify` (which strips anything not in the allowlist).
- Do not support images, headings, or tables. The spec is explicit about the supported subset.
- Do not load `marked` (it's 40KB). Use `snarkdown` or equivalent.
- Do not render markdown synchronously in a getter — use the async getter pattern.

**Acceptance criteria:**

1. `**bold**` renders as `<strong>bold</strong>`.
2. `*italic*` renders as `<em>italic</em>`.
3. `~~strike~~` renders as `<del>strike</del>`.
4. `` `code` `` renders as `<code>code</code>`.
5. `[link](url)` renders as an anchor with `target="_blank" rel="noopener noreferrer"`.
6. Lists render correctly.
7. Block quotes render correctly.
8. `<script>` in a message is escaped, not executed.
9. `<img src="x" onerror="alert(1)">` is stripped.
10. Malformed markdown renders as plain text.
11. External links open in the OS browser on mobile/desktop; `window.open` on web.
12. Performance: 50 messages render in under 200ms.
13. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "markdown"
# Unit test: renderMarkdown on supported syntax
# XSS test: render dangerous input, assert no script executes
# Playwright: send markdown message, assert rendered
```

**Out of scope:**

- Markdown in the composer (input is always plaintext; rendering is for display)
- Code blocks (not in spec)
- Markdown in local messages (Phase F's local messages are plain text; could use markdown later)

**Notes for future readers:**

The narrow markdown subset is deliberate. Full markdown has security implications (inline HTML, embedded images, complex parser bugs). The subset covers what users actually type: formatting, links, lists.

Sanitization is non-negotiable. Every link in a message is a potential phishing vector. `dompurify` strips `<script>`, event handlers, `javascript:` URLs, and anything else dangerous. Combined with the allowlist, the surface is safe.

The async getter pattern is required because markdown parsing needs dynamic import (for bundle size) which is async. The fallback shows plain text until the parser resolves — usually under 10ms after the message mounts.

Link handling differentiates platform. Web opens in a new tab. Native wrappers use their native browser APIs (Capacitor's `Browser.open`, Tauri's `openExternal`). This is because opening a link inside the webview would trap the user in the app with no way back.

---

## 5. Wave 2 — Message content interactions

---

### V2-105 Message editing

**Size:** M
**Spec reference:** Client Spec §11.8 (Message editing)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── chat/
│   │       └── edit.js                  (edit flow, signed chain)
│   └── components/
│       └── chat/
│           └── composer-edit-banner.html
```

**Requirements:**

1. **Edit trigger** — from the context menu (`edit` action emitted by V2-107). The thread catches it and sets:
   ```js
   state.editingMessageId = messageId
   state.editingOriginalText = message.plaintext
   ```

2. **Edit mode UI** — the composer morphs:
   - Banner above the input: "Editing message" with the original text preview
   - Input is pre-filled with the original text
   - Send button becomes a checkmark
   - Escape key cancels edit mode

3. **Edit submission** — on send:
   1. Read new text from input
   2. If unchanged, cancel edit mode without sending
   3. If empty, cancel edit mode (empty edit = revert; not deleting)
   4. Encrypt the edit message via MLS (Phase H's `encryptMessage`)
   5. The edit message plaintext contains:
      ```json
      {
        "text": "new text",
        "edit_of": "<original message id>",
        "edit_sequence": <previous + 1>,
        "created_at": <timestamp>
      }
      ```
   6. POST to `POST /rooms/:id/messages` with `content_type: 'application'`
   7. Server assigns it an id and applies it as an edit (based on `edit_of` field in the payload)
   8. The original message renders with the new text and "edited" label

   Wait — the payload shape is inside the ciphertext. The server needs to know it's an edit. Options:
   - Add a `content_type: 'edit'` on the outer request
   - Include `edit_of` in the outer request body (server can't read it, but can route it)

   Per Server Spec §8.5, edits use `PATCH /rooms/:id/messages/:msg_id`. Let me use that:

   ```js
   async function submitEdit(messageId, newText) {
     // 1. Prepare edit payload (encrypted)
     const editPayload = {
       text: newText,
       edit_of: messageId,
       edit_sequence: getNextEditSequence(messageId),
       created_at: Date.now()
     }
     const ciphertext = await encryptMessage(state.roomId, editPayload, cc)

     // 2. PATCH to server
     const response = await fetch(`/api/v1/rooms/${state.roomId}/messages/${messageId}`, {
       method: 'PATCH',
       headers: {
         'Authorization': `Bearer ${auth.getSession().sessionToken}`,
         'Content-Type': 'application/json'
       },
       body: JSON.stringify({
         ciphertext: bytesToBase64(ciphertext),
         client_id: crypto.getClientId()
       })
     })

     if (!response.ok) throw new Error('Edit failed')

     // 3. Update local store optimistically
     msgStore.update(messageId, {
       plaintext: newText,
       edited_at: Date.now(),
       edit_sequence: editPayload.edit_sequence
     })

     // 4. Clear edit mode
     state.editingMessageId = null
   }
   ```

4. **15-minute window** — enforced client-side for UI (can't click Edit if outside window) and server-side (returns 400 if edit too old). The client checks `Date.now() - created_at > 15 * 60 * 1000`.

5. **Edit chain** — each edit is a new `room_messages` row with `edit_of` pointing to the original. Server enforces `edit_window_seconds` (default 900 = 15 min).

   Client stores:
   - Original message: `edit_sequence: 0`
   - First edit: `edit_sequence: 1`
   - Second edit: `edit_sequence: 2`
   - Etc.

   Local `messages` table gets a `message_versions` entry for each edit (schema from V2-10).

6. **"Edited" label** — messages with `edited_at` non-null show "edited" in the bubble footer. Clicking opens edit history (V2-106).

7. **Optimistic update** — the thread updates to show the new text immediately. If the PATCH fails, revert to the previous text and show a toast.

8. **Concurrent edits** — if the original message was edited by another device of the same user (multi-device), the last-write-wins. The server handles this via `edit_sequence`.

9. **Attachments** — per spec, media messages can only edit the caption, not the attachment. In v1, editing a message with attachments only edits the text portion. If the message is attachment-only (no text), edit is disabled.

10. **Disappearing messages** — an edited message inherits the original's `expires_at`. The edit doesn't reset the timer.

11. **i18n keys:**
    - `composer_editing_banner` — "Editing message"
    - `composer_editing_cancel` — "Cancel"
    - `message_edited_label` — "edited"
    - `composer_editing_error` — "Could not save edit"

**Constraints:**

- Do not allow editing messages outside the 15-minute window. The UI hides the Edit action; if somehow triggered (race), the server rejects.
- Do not allow editing to change attachments. Media edits only change text.
- Do not skip MLS encryption. Edits go through the same encryption pipeline.
- Do not delete the original message; edits are new rows referencing the original.

**Acceptance criteria:**

1. Edit action shows in the context menu within 15 minutes for own messages.
2. Clicking Edit opens the composer in edit mode.
3. Submitting saves the edit and updates the message.
4. Escape cancels edit mode.
5. Edited label appears after saving.
6. The original message is preserved in `message_versions`.
7. Outside the 15-minute window, the Edit action is omitted.
8. Concurrent edits from multiple devices: server last-write-wins.
9. Attachment-only messages can't be edited.
10. Edits inherit disappearing timer.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "editing"
# Playwright:
#   - send message, edit it, assert updated
#   - check 15-min window (mock Date.now)
#   - concurrent edit from two contexts
```

**Out of scope:**

- Edit history UI (V2-106)
- Editing after message was deleted (disallowed)

**Notes for future readers:**

The 15-minute window is per the spec — `edit_window_seconds` defaults to 900. The client must check this because the server will reject late edits, but showing the action when it will fail is bad UX.

The edit chain (`edit_of`, `edit_sequence`) is stored server-side but the client uses it to show "Edited" and to serve the "Show original" feature (V2-106). The client doesn't need to compute `edit_sequence` — the server enforces it. But the client reads it to display.

Editing media messages is a common edge case. The spec is clear: text/caption only. If a user wants to change the attachment, they unsend and resend.

The optimistic update is important. Without it, the user sees a "saving..." state during the PATCH. With it, the message shows the new text immediately and the PATCH happens in the background. If it fails, revert.

---

### V2-109 Reply / quote

**Size:** M
**Spec reference:** Client Spec §11.13 (Reply / quote)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           ├── composer-reply-preview.html    (replace Phase F stub)
│           └── message-quoted.html            (renders quoted parent)
```

**Requirements:**

1. **Reply triggers:**
   - Swipe-right on a message (mobile, 80px threshold)
   - Context menu → Reply (both platforms)
   - Hover bar → reply icon (desktop)

   All three set `state.replyToId = messageId` and focus the composer.

2. **Reply preview** — the `<composer-reply-preview>` (Phase F stub) is completed:
   - Shows the quoted sender's display name and a snippet (first 100 chars)
   - "Cancel" X to clear the reply
   - The bar is part of the composer's glass overlay, not a separate element

   ```html
   <template id="composer-reply-preview">
     <div class="reply-bar" role="region" aria-label="Reply preview">
       <div class="reply-content">
         <span class="reply-sender">{{ senderName }}</span>
         <span class="reply-snippet">{{ snippet }}</span>
       </div>
       <button ref="cancel" class="reply-cancel" aria-label="Cancel reply">
         <ui-icon name="close-circle"></ui-icon>
       </button>
     </div>
   </template>
   ```

3. **Send flow** — the composer's `sendMessage` includes `reply_to: state.replyToId` in the payload. After send, `state.replyToId = null`.

4. **Reply rendering** — messages with `reply_to` show `<message-quoted>` above the body:
   ```html
   <template id="message-quoted">
     <button class="quoted" ref="btn">
       <span class="quoted-sender">{{ senderName }}</span>
       <span class="quoted-snippet">{{ snippet }}</span>
     </button>
   </template>
   ```

5. **Jump to original** — clicking the quoted block scrolls to the original message:
   ```js
   client({ refs, signal }) {
     refs('btn').addEventListener('click', () => {
       const thread = chat.getThread(state.roomId)
       if (thread) thread.scrollToKey(state.replyToMessageId, { align: 'center' })
     }, { signal })
   }
   ```

6. **Quote snippet rules** — similar to conversation list previews:
   - Text → first 100 chars
   - Image → "📷 Photo"
   - Video → "📹 Video"
   - Voice → "🎤 Voice message"
   - Document → "📎 File"
   - Sticker → "Sticker"

7. **Reply to a reply** — the reply is to the ORIGINAL message, not the intermediate. When user B replies to A's reply-to-C, the new reply's `reply_to` points to A's message, not C's. This is standard.

8. **Reply to deleted message** — if the replied-to message is deleted, the quoted block renders as "[message deleted]" and can't be clicked.

9. **Reply to expired message** — if the original has expired (disappearing messages), the quoted block renders as "[message expired]".

10. **Decryption** — the reply payload includes `reply_to` which is a message ID. The quoted block fetches the referenced message from the local store and renders its snippet. If the message isn't in the store (older than pagination window), the quoted block shows "[message unavailable]".

11. **Swipe gesture (mobile)** — swipe-right on a message bubble:
    - Threshold: 80px
    - Direction lock: horizontal only (ignore vertical movement)
    - Visual feedback: bubble translates right with the swipe
    - On release past threshold: trigger reply, snap back
    - On release under threshold: snap back, no action

    Use Pointer Events:
    ```js
    client({ refs, signal, emit }) {
       let startX = 0, startY = 0, tracking = false
       refs('bubble').addEventListener('pointerdown', (e) => {
         startX = e.clientX
         startY = e.clientY
         tracking = true
       }, { signal })
       refs('bubble').addEventListener('pointermove', (e) => {
         if (!tracking) return
         const dx = e.clientX - startX
         const dy = Math.abs(e.clientY - startY)
         if (dy > Math.abs(dx)) { tracking = false; return } // vertical scroll
         if (dx > 0) refs('bubble').style.transform = `translateX(${Math.min(dx, 120)}px)`
       }, { signal })
       refs('bubble').addEventListener('pointerup', (e) => {
         if (!tracking) return
         const dx = e.clientX - startX
         refs('bubble').style.transform = ''
         if (dx > 80) emit('reply', { messageId: state.messageId })
         tracking = false
       }, { signal })
     }
     ```

12. **Hover bar reply** — clicking reply in `<message-hover-bar>` (from V2-107) sets `state.replyToId` directly.

13. **i18n keys:**
    - `composer_reply_preview` — "Replying to {name}"
    - `composer_reply_cancel` — "Cancel reply"
    - `message_reply_deleted` — "[message deleted]"
    - `message_reply_expired` — "[message expired]"
    - `message_reply_unavailable` — "[message unavailable]"

**Constraints:**

- Do not allow the user to reply to a message from a different room. The reply's `reply_to` references a message in the current room.
- Do not block on swipe if the pointer moved vertically. Horizontal detection matters.
- Do not send a reply if `replyToId` is stale (message deleted). The quoted block shows "[deleted]" but the reply still sends.

**Acceptance criteria:**

1. Swipe-right on mobile opens reply preview.
2. Context menu Reply opens reply preview.
3. Hover bar reply opens reply preview.
4. Cancel X clears the reply.
5. Sending includes `reply_to`.
6. Quoted block renders above the message body.
7. Clicking quoted block scrolls to original.
8. Deleted original shows "[message deleted]".
9. Reply snippet rules work for all message types.
10. Swipe threshold works.
11. Vertical scrolling isn't blocked by horizontal swipe detection.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "reply"
# Playwright:
#   - swipe on mobile viewport
#   - click reply in context menu
#   - assert preview appears
#   - send → assert quoted block
#   - click quoted block → assert scroll
```

**Out of scope:**

- Threading (the spec says replies, not threads — nested replies to replies collapse to original)
- Quote rendering in local messages (Phase F's local messages don't have replies)

**Notes for future readers:**

The "reply to a reply" behavior is worth noting. If A says X, B replies to X, and A replies to B's reply — the third message's `reply_to` is B's message, not the original X. This is standard reply-not-thread semantics.

The swipe gesture requires careful direction locking. Without it, a user swiping up to scroll might accidentally trigger a reply if they drift slightly right. The `Math.abs(dy) > Math.abs(dx)` check on the first move locks the direction.

The visual feedback during swipe (bubble translates right) is important for discoverability. Without it, users don't know they can swipe.

---

### V2-110 Sending states visual polish

**Size:** S
**Spec reference:** Client Spec §11.2 (Sending states)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           └── message-status.html        (extracted status indicator)
```

**Requirements:**

1. **Extract status indicator** — Phase F's `<message-bubble>` has inline status rendering. Extract into `<message-status>` for reuse and clarity.

2. **State → icon mapping:**

   | State | Icon | Color |
   |---|---|---|
   | queued | `clock` | muted |
   | sending | `arrow-up` (diagonal up-left) | muted |
   | sent | (no icon, just timestamp) | — |
   | read | "Read N" text | muted |
   | failed | `refresh` (circular arrow) | danger |

3. **Failed state interaction** — clicking the failed retry icon calls the outbox retry. Long-press / right-click shows "Delete" option.

4. **Read state** — shows "Read N" only if the room has read receipts enabled and `read_count > 0`. Per spec, read receipts are mutual.

5. **Accessibility:**
   - `aria-label` on each icon: "Sending", "Sent", "Failed, tap to retry", "Read by N"
   - Failed state is a button (clickable for retry), not a static icon

6. **Integration with `<message-bubble>`:**
   ```html
   <div class="bubble-footer">
     <span class="edited-label" hidden="{{ notEdited }}">edited</span>
     <time class="timestamp">{{ timeLabel }}</time>
     <message-status
       state="{{ sendState }}"
       read-count="{{ readCount }}"
     ></message-status>
   </div>
   ```

7. **Optimistic → settled transition** — visual transition when state moves from `sending` to `sent`:
   - Subtle fade of the icon out
   - No jarring removal
   - Respects `prefers-reduced-motion`

8. **i18n keys:**
   - `message_state_queued` — "Queued"
   - `message_state_sending` — "Sending"
   - `message_state_sent` — "Sent"
   - `message_state_failed` — "Failed. Tap to retry"
   - `message_state_read` — "Read by {count}"

**Constraints:**

- Do not show "Sent" icon. The timestamp implies sent.
- Do not animate on every state change. Only the final transition from sending → sent/failed.
- Do not show read status on non-own messages.

**Acceptance criteria:**

1. Queued state shows clock icon.
2. Sending shows arrow.
3. Sent shows timestamp only.
4. Failed shows retry icon (button).
5. Clicking failed triggers outbox retry.
6. Read N appears when applicable.
7. Accessibility labels correct.
8. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "sending states"
# Playwright:
#   - send → assert queued → sending → sent transitions
#   - simulate failure → assert failed icon
#   - click retry → assert recovers
```

**Out of scope:**

- Phase H's outbox already does the state transitions. This task only polishes the UI.

**Notes for future readers:**

The state → icon mapping is minimal per spec. The most important state is "failed" because it's actionable. "Sending" and "queued" are mostly informational.

The read count is per-message, aggregated. If 3 of 5 recipients have read, show "Read 3". If all, show "Read 5". If read receipts are disabled by the receiver, don't count them.

---

### V2-112 New messages divider

**Size:** S
**Spec reference:** Client Spec §11.5 (New messages divider)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           └── new-messages-divider.html
```

**Requirements:**

1. **Divider insertion** — when the thread mounts and there are unread messages:
   - Determine the last-read message ID from `store.rooms[roomId].last_read_message_id`
   - Insert a synthetic item in `msgStore` at the position before the first unread message:
     ```js
     const lastReadIndex = msgs.findIndex(m => m.id === lastReadId)
     const insertAt = lastReadIndex + 1
     const dividerItem = {
       id: `__divider__${roomId}`,
       type: 'divider',
       created_at: Date.now()
     }
     // Insert into msgStore at position
     ```

2. **Rendering** — the `create()` callback in the thread branches on `type === 'divider'`:
   ```html
   <template id="new-messages-divider">
     <div class="divider" role="separator">
       <span class="divider-text">New messages</span>
     </div>
   </template>
   ```

3. **Hiding behavior** — the divider hides when:
   - The user scrolls past it (all below = read)
   - The user has scrolled up (they're reading old messages, divider is above visible area and out of scroll)
   - The divider is no longer relevant (no unread messages)

   Implementation:
   ```js
   client({ refs, signal }) {
     const onScroll = () => {
       const divider = refs('container')
       if (!divider) return
       const rect = divider.getBoundingClientRect()
       const containerRect = refs('list').getBoundingClientRect()
       // If divider is above the visible area, hide it
       if (rect.bottom < containerRect.top) {
         emit('dismiss-divider')
       }
     }
     refs('list').addEventListener('scroll', onScroll, { signal, passive: true })
   }
   ```

   The thread removes the divider from `msgStore` when `dismiss-divider` fires.

4. **First-visit behavior** — when opening a room with unread messages, the thread scrolls to the divider (not the bottom) so the user starts reading from where they left off. But `followOnAppend: true` would scroll to bottom. Resolution:
   - On mount, if `unreadCounts[roomId] > 0` and last-read is known: `handle.scrollToKey('__divider__' + roomId, { align: 'start' })`
   - Otherwise, scroll to bottom (normal)

   This requires the thread to know about the divider BEFORE the initial scroll. Phase F's V2-45 doesn't do this. V2-112 modifies V2-45's mount logic.

5. **Clearing unread** — when the user scrolls to the divider (or past it), mark messages as read:
   ```js
   actions.clearUnread(store, roomId)
   await fetch(`/api/v1/rooms/${roomId}/read-state`, {
     method: 'POST',
     body: JSON.stringify({ room_id: roomId, last_read_message_id: lastVisibleId })
   })
   ```

6. **Sync with V2-113 (read receipts)** — the divider clears unread state locally AND on the server. V2-113 handles the server-side read state writes; V2-112 just triggers the local clear.

7. **Edge cases:**
   - No unread messages → no divider
   - All messages unread (first visit) → divider at top
   - Divider position after pagination → recomputed if the last-read message is on a page that wasn't loaded

8. **i18n keys:**
   - `chat_new_messages_divider` — "New messages"

**Constraints:**

- Do not show the divider on subsequent visits after the user has read past it (it's a one-shot).
- Do not block the user from scrolling up past the divider.
- Do not show the divider if the last-read message is deleted.

**Acceptance criteria:**

1. Opening a room with unread messages shows the divider above the first unread.
2. Thread scrolls to divider on open (not bottom).
3. Scrolling past divider hides it.
4. Divider clears unread state locally and remotely.
5. Second visit shows no divider (unread state is cleared).
6. Empty rooms have no divider.
7. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "new messages divider"
# Playwright:
#   - send 5 messages from B, A opens room
#   - assert divider position
#   - assert A scrolls to divider
#   - A scrolls past → assert divider removed
```

**Out of scope:**

- Persistent divider across sessions (divider is per-mount, cleared on scroll)

**Notes for future readers:**

The divider is a one-shot UI element. It guides the user to their unread messages when they open a room after being away. Once they've scrolled past, it's gone.

The scroll-to-divider behavior on open is important. Without it, the user lands at the bottom of a long thread and has to scroll up manually to find their place. The divider tells them where they left off.

The clear-on-scroll behavior is standard. As soon as the user sees the unread messages, they're considered read. This is what every chat app does.

---

## 6. Wave 3 — Real-time signals

---

### V2-113 Read receipts

**Size:** M
**Spec reference:** Client Spec §11.1 (bubble layout, "Read N")

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── chat/
│   │       └── read-state.js            (debounced flush, local state)
│   └── components/
│       └── chat/
│           └── read-receipt.html
```

**Requirements:**

1. **Local tracking** — track which messages the user has seen per room. On scroll, the highest visible message's ID is the "current last read" for that room.

2. **Debounced flush** — send read state to the server at most once per room per 30 seconds:
   ```js
   const pendingFlush = new Map()   // roomId → timeoutId
   function scheduleFlush(roomId, lastReadMessageId) {
     const existing = pendingFlush.get(roomId)
     if (existing) clearTimeout(existing)
     pendingFlush.set(roomId, setTimeout(async () => {
       await fetch(`/api/v1/rooms/${roomId}/read-state`, {
         method: 'POST',
         headers: { 'Authorization': `Bearer ${auth.getSession().sessionToken}` },
         body: JSON.stringify({ room_id: roomId, last_read_message_id: lastReadMessageId })
       })
       pendingFlush.delete(roomId)
     }, 30000))
   }
   ```

3. **Immediate flush** — flush immediately on:
   - Room switch (leaving room A for B)
   - App background (via lifecycle plugin)
   - Logout

4. **Receiving read receipts** — the server publishes `read.count` socket events with `{ room_id, message_id, read_by_count }`. The client updates `msgStore`:
   ```js
   socket.on('read.count', (event) => {
     msgStore.update(event.message_id, { read_count: event.read_by_count })
   })
   ```

5. **Display in bubble** — `<message-status>` (from V2-110) shows "Read N" when `read_count > 0` and the message is own.

6. **Mutual gating** — read receipts are mutual: if the user has read receipts off, they:
   - Don't send their read state to the server
   - Don't see other users' read counts

   Gate check: `store.settings.readReceiptsEnabled === true`.

7. **`<read-receipt>`** — extracted component for the read indicator:
   ```html
   <template id="read-receipt">
     <span class="read-receipt">{{ label }}</span>
   </template>
   ```
   `label` = "Read" if count is 1, "Read N" if count > 1.

8. **Reconciliation** — on room open, the server's `GET /rooms/:id/messages` returns `read_by_count` on each message. Populate `msgStore` with these counts.

9. **Own message not counted** — a user's own message doesn't count toward `read_by_count`. The count is "how many other members read it."

10. **Real-time updates** — when another user reads a message, they POST their read state, server updates `read_by_count`, publishes `read.count` socket event. Sender's client receives and updates.

11. **Privacy** — read receipts must not reveal WHO read a message, only how many. The server event `read.count` has no user IDs.

12. **i18n keys:**
    - `read_receipt_one` — "Read"
    - `read_receipt_many` — "Read {count}"

**Constraints:**

- Do not flush read state without debouncing. Without it, every scroll event posts to the server, causing rate limit issues.
- Do not send read state if the user has disabled read receipts.
- Do not show read counts if the user has disabled read receipts (mutual).
- Do not reveal reader identities.

**Acceptance criteria:**

1. Scrolling to read messages updates local last-read.
2. Server flush fires after 30s debounce.
3. Immediate flush on room switch.
4. Server sends `read.count` events.
5. Own messages show "Read N" when applicable.
6. Users with read receipts off don't send or display.
7. `read_by_count` is preserved on fetch.
8. No user IDs exposed.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "read receipts"
# Two-client test:
#   - A sends message, B reads it
#   - A sees "Read 1" after B's read state flushes
#   - B disables read receipts, A doesn't see read count
```

**Out of scope:**

- Per-message read state for non-message items (files, links)
- "Read by X" (per-user attribution, not in spec)

**Notes for future readers:**

Read receipts are mutual per spec. Both users see each other's read status, or neither does. This prevents the "one-way surveillance" pattern where one user can see read status without their own being visible.

The 30-second debounce is a balance. Flushing on every scroll event would be excessive. Flushing only on room-close would be too coarse (user might stay in a room for hours). 30 seconds means updates arrive within half a minute.

The `read_by_count` is stored per message. It's a live count, not a log — if someone reads a message, then is removed from the room, do they still count? Server-side decision; the client just displays what the server sends.

The "Read N" is aggregate only. The spec is clear that it doesn't reveal WHO read it. This is deliberate — revealing who read which message leaks timing and interest patterns.

---

### V2-114 Typing indicators

**Size:** S
**Spec reference:** Client Spec §6.7 (typing indicator), §13.9 (preview)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── chat/
│   │       └── typing.js                (typing state emitter + subscriber)
│   └── components/
│       └── chat/
│           └── typing-indicator.html
```

**Requirements:**

1. **Outgoing typing** — the composer emits typing events via socket client events:
   ```js
   socket.emit('client-typing.start', { room_id: roomId })
   socket.emit('client-typing.stop', { room_id: roomId })
   ```

   Rules:
   - `start` fires on first keystroke (input event with non-empty content)
   - `start` is debounced (max once per 4 seconds while typing continues)
   - `stop` fires 3 seconds after last keystroke (auto-timeout)
   - `stop` fires on send, on clear, on blur, on room switch

2. **Server relays as socket events** — the server (per spec §5.19) accepts `client-typing.start/stop` from the composer and delivers to other room members as `client-typing.start` / `client-typing.stop` events.

   Wait — the server spec says these are client events. On Sockudo (Pusher protocol), client events are published by the client and relayed by the server to other subscribers of the same channel. No server-side storage.

   So:
   - Composer emits `client-typing.start` with `{ user_id }` on `private-room-{roomId}`
   - Server delivers to other room members
   - Each recipient's client adds `{ userId, expiresAt }` to a local typing set
   - Indicator shows "Alex is typing…" if the set has userId = Alex
   - After 5 seconds with no new start, userId is removed from the set

3. **Incoming state** — the client tracks per-room typing users in a local map:
   ```js
   const typingUsers = new Map()  // roomId → Map<userId, expiresAt>
   ```

   On `client-typing.start`:
   ```js
   socket.on('client-typing.start', (event) => {
     const set = typingUsers.get(event.room_id) || new Map()
     set.set(event.user_id, Date.now() + 5000)
     typingUsers.set(event.room_id, set)
     actions.updateRoom(store, event.room_id, { typingUsers: Array.from(set.keys()) })
   })
   ```

   On `client-typing.stop`:
   ```js
   socket.on('client-typing.stop', (event) => {
     const set = typingUsers.get(event.room_id)
     if (set) {
       set.delete(event.user_id)
       actions.updateRoom(store, event.room_id, { typingUsers: Array.from(set.keys()) })
     }
   })
   ```

4. **Auto-expiry** — a periodic check (every 1s) removes expired entries:
   ```js
   setInterval(() => {
     const now = Date.now()
     for (const [roomId, set] of typingUsers) {
       let changed = false
       for (const [userId, expiresAt] of set) {
         if (expiresAt < now) { set.delete(userId); changed = true }
       }
       if (changed) actions.updateRoom(store, roomId, { typingUsers: Array.from(set.keys()) })
     }
   }, 1000)
   ```

5. **Indicator in conversation row** — the `<conversation-row>` component shows typing indicator in place of preview when typing users exist:
   ```js
   getters: {
     previewText: ({ state }) => {
       const users = state.typingUsers ?? []
       if (users.length === 0) return state.lastMessagePreview
       if (users.length === 1) return `${chat.getDisplayName(users[0])} is typing…`
       if (users.length === 2) return `${chat.getDisplayName(users[0])} and ${chat.getDisplayName(users[1])} are typing…`
       return 'Several people are typing…'
     }
   }
   ```

6. **Indicator in thread** — a small typing strip below the message thread (above the composer) shows "Alex is typing…" when typing users exist in the current room. Uses the `<typing-indicator>` component:
   ```html
   <template id="typing-indicator">
     <div class="typing" hidden="{{ notTyping }}">
       <span class="typing-dots"><span></span><span></span><span></span></span>
       <span class="typing-text">{{ text }}</span>
     </div>
   </template>
   ```

   Three animated dots (respect `prefers-reduced-motion`).

7. **Privacy setting** — typing indicators are per-user. If `store.settings.typingIndicatorsEnabled === false`:
   - Don't emit outgoing typing events
   - Don't display incoming typing indicators

8. **Rate limiting** — the server rate-limits `client-typing.*` events (per server spec). The client's 4-second debounce avoids hitting the limit.

9. **i18n keys:**
    - `typing_one` — "{name} is typing…"
    - `typing_two` — "{name1} and {name2} are typing…"
    - `typing_many` — "Several people are typing…"

**Constraints:**

- Do not emit typing events when the input is empty (start only after first keystroke).
- Do not emit stop without an active start (avoid orphan events).
- Do not display typing for users with typing indicators disabled.
- Do not show typing indicators for the current user (filter out own userId).

**Acceptance criteria:**

1. Typing in composer emits `client-typing.start`.
2. Not typing for 3s emits `client-typing.stop`.
3. Sending a message emits stop.
4. Other clients see "{name} is typing…" within 500ms.
5. After 5s of no start, indicator disappears.
6. Typing indicator shows in conversation row and thread strip.
7. Users with typing disabled don't emit or see.
8. Own userId filtered out.
9. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "typing"
# Two-client test:
#   - A types in room, B sees "A is typing..."
#   - A stops, B sees indicator disappear after 5s
#   - A disables typing, B sees nothing
```

**Out of scope:**

- Typing indicators in threads/replies (per-room only)
- Persistent "last active" (presence is refused per spec)

**Notes for future readers:**

Typing indicators are ephemeral and best-effort. They're not reliable ("the user is definitely typing"), just a hint ("the user might be typing"). The 5-second expiry on the receiving side handles the case where `stop` is missed.

The 4-second debounce on the sending side is important. Without it, every keystroke would emit a start event, flooding the socket. With it, at most one event per 4 seconds, which is enough for the indicator to stay fresh on the receiver.

The `client-typing` events are NOT stored or replayed by the server. If a user opens the app while someone is typing, they don't see the indicator (no replay). This is correct — typing is transient.

Filtering own userId matters for multi-device. User A has phone and laptop. A types on phone, phone emits `client-typing.start` with `user_id: A`. Laptop receives and would show "A is typing…" unless it filters. The `user_id` comparison catches this.

---

## 7. Wave 4 — Reactions and mentions

---

### V2-122 Emoji picker

**Size:** S
**Spec reference:** Client Spec §11.11 (Stickers and emoji)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           └── emoji-picker.html
```

**Requirements:**

1. **Dependency** — install `emoji-picker-element` (~30KB, tree-shaken). This is the standard lightweight emoji picker for web.

2. **`<emoji-picker>`** — wraps the library:
   ```html
   <template id="emoji-picker">
     <div class="picker-container" ref="container"></div>
   </template>
   ```

   In `client()`:
   ```js
   client({ refs, signal }) {
     const picker = document.createElement('emoji-picker')
     picker.style.width = '320px'
     picker.style.height = '400px'
     refs('container').appendChild(picker)

     picker.addEventListener('emoji-click', (event) => {
       emit('emoji-selected', { emoji: event.detail.unicode })
     }, { signal })
   }
   ```

3. **Presentation** — opens via `floating.open('picker', { reference: trigger, content: emojiPicker })`. The `picker` type positions it above the trigger with slide-up motion.

4. **Search** — the library includes search. Users can filter emojis by name.

5. **Recent emojis** — the library tracks recent selections in localStorage. Useful for quick access.

6. **Sticker tab** — Phase I's `<emoji-picker>` includes a tab for stickers (built in V2-123). The tab switching is handled by the picker wrapper, not the library.

   ```html
   <template id="emoji-picker">
     <div class="picker-tabs">
       <button ref="emojiTab" data-active="true">Emoji</button>
       <button ref="stickerTab">Stickers</button>
     </div>
     <div class="picker-container" ref="container" hidden="{{ showingStickers }}"></div>
     <div class="sticker-container" ref="stickerContainer" hidden="{{ showingEmoji }}"></div>
   </template>
   ```

7. **Skin tone support** — the library handles skin tone selection natively (long-press on certain emojis). No custom code needed.

8. **Integration points:**
   - Composer emoji button opens the picker
   - Message context menu react action opens the picker anchored to the bubble
   - Both emit `emoji-selected` which the caller handles

9. **Placement:**
   - Composer emoji button: picker opens above the button, right-aligned
   - React action on a bubble: picker opens near the bubble

10. **Dismissal** — standard floating dismissal (click-outside, escape).

**Constraints:**

- Do not vendor the emoji font (the library uses system emoji fonts).
- Do not implement a custom emoji list (the library's ~1800 emojis are sufficient).
- Do not skip search — it's essential for pickers with that many emojis.

**Acceptance criteria:**

1. Picker renders in both composer and react contexts.
2. Emoji selection emits `emoji-selected`.
3. Search works.
4. Recent emojis tracked.
5. Tab switching between emoji/sticker works.
6. Skin tone selection works.
7. Passes `@axe-core/playwright`.
8. Dark mode renders correctly.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "emoji picker"
# Playwright:
#   - open picker from composer
#   - search for "smile"
#   - select emoji → assert inserted
```

**Out of scope:**

- Custom emoji upload (v1.1)
- Emoji suggestions based on typing (v1.1)

**Notes for future readers:**

`emoji-picker-element` is the de facto standard for web emoji pickers. It's ~30KB gzipped, ships with its own rendering engine, handles skin tones, recents, and search. Rolling a custom picker would be months of work for no benefit.

The sticker tab integration is important for UX. Users expect a unified picker (Discord, Slack, etc. do this). The tab switching is handled by our wrapper, not the library — the library only knows about emojis.

Skin tones are handled by the library's internal UI. We don't need to expose a skin tone setting — the library shows options inline.

---

### V2-108 Reactions

**Size:** M
**Spec reference:** Client Spec §11.11 (Reactions)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── chat/
│   │       └── reactions.js             (add/remove via API, local state)
│   └── components/
│       └── chat/
│           └── message-reaction.html    (replace Phase F stub)
```

**Requirements:**

1. **Add reaction flow:**
   - User opens emoji picker via context menu (V2-107's `react` action)
   - User selects emoji
   - Client POSTs `POST /rooms/:id/messages/:msg_id/reactions` with `{ reaction: emoji }`
   - Server returns `{ id, reaction, created_at }`
   - Client adds to `msgStore` message's `reactions` map

2. **Remove reaction flow:**
   - User has already reacted with emoji X to message M
   - Click on the reaction chip for X → DELETE `DELETE /rooms/:id/messages/:msg_id/reactions/:reaction_id`
   - Remove from local state

3. **Reactions data model** — per message, a map of `emoji → [userIds]`:
   ```js
   {
     reactions: {
       '👍': ['user1', 'user2'],
       '❤️': ['user3']
     }
   }
   ```

   The message's `reactions_json` attribute carries this. `<message-reaction>` parses it.

4. **`<message-reaction>`** — renders chips below the message:
   ```html
   <template id="message-reaction">
     <div class="reactions">
       <!-- Chips rendered dynamically -->
     </div>
   </template>
   ```

   Each chip:
   ```html
   <button
     class="chip"
     data-own="{{ userReacted }}"
     data-emoji="{{ emoji }}"
     aria-label="{{ chipLabel }}"
   >
     <span class="chip-emoji">{{ emoji }}</span>
     <span class="chip-count">{{ count }}</span>
   </button>
   ```

   `aria-label`: "👍 3 reactions, you reacted" (or without "you reacted").

   Rebuilding: the reactions are rebuilt from `state.reactions` in `observe('reactionsJson', rebuild)`.

5. **Click behavior:**
   - If user has reacted with this emoji → remove
   - If user hasn't → add

6. **Real-time updates** — socket events:
   - `reaction.added` → add to local map
   - `reaction.removed` → remove from local map

   Filter out own events (already applied locally, don't duplicate).

7. **Reaction limit** — 50 reactions per message (server enforces). UI doesn't need to prevent it, but if the server returns 400 with "reaction limit", show a toast.

8. **Highlight own reactions** — chips with user's reaction have accent background.

9. **Hover preview** — on desktop, hovering a chip shows tooltip "👍 user1, user2, user3" (limited to first 5 names + "and N more"). Uses `floating.open('tooltip', ...)`.

10. **Tombstoned messages** — reactions on deleted messages are removed from display (per spec §7.6). The server may still deliver `reaction.added` for tombstoned messages; client filters them locally.

11. **Disappearing messages** — reactions on expiring messages expire with the message.

12. **i18n keys:**
    - `reaction_count_one` — "{emoji} {count} reaction"
    - `reaction_count_many` — "{emoji} {count} reactions"
    - `reaction_you_reacted` — "You reacted"
    - `reaction_hover` — "{names} reacted"
    - `reaction_error_limit` — "This message has reached the reaction limit"

**Constraints:**

- Do not allow reacting to own message? No — spec allows it. Users often react to their own messages.
- Do not add reactions without POST first. Optimistic send is nice but reactions are cheap, and if POST fails, an optimistic reaction would be misleading.
- Do not display reactions on tombstoned messages.

**Acceptance criteria:**

1. Adding a reaction shows a chip immediately.
2. Chips show emoji + count.
3. Own reactions are highlighted.
4. Clicking own chip removes it.
5. Clicking a chip the user hasn't reacted to adds it.
6. Real-time updates when others react.
7. Tooltip shows reactor names on hover (desktop).
8. Tombstoned messages don't show reactions.
9. Reaction limit errors surface as toast.
10. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "reactions"
# Two-client test:
#   - A reacts to B's message
#   - B sees chip appear
#   - A removes reaction
#   - B sees chip disappear
```

**Out of scope:**

- Reaction emoji picker (V2-122)
- Custom reaction emojis (not in spec)
- Reaction notifications (reactions are silent per spec)

**Notes for future readers:**

Reactions are deliberately silent — no notification, no read receipt, no unread badge. This is per spec §2.1. A user who's active in a room sees the reaction appear; a user who's away doesn't get notified. This is different from most chat apps but follows the "chat-first, low-noise" design.

The `reactions_json` attribute carries a JSON-encoded map. This is the "JSON in attribute" pattern that's usually avoided, but for small structured data (typically < 200 chars), it's fine. If it becomes a problem (very popular messages), the model can be moved to `$state` or a separate list.

Chips are rebuilt on every change rather than individually patched. Reactions change infrequently and rebuilding a small list of chips is fast (< 1ms). Individual patching would be premature optimization.

The real-time update flow needs care around own events. When the user clicks a chip:
- Optimistic local update happens first
- POST fires
- Server broadcasts `reaction.added` to all room members (including the user)
- User's client receives the event and must NOT duplicate (it's already applied)

The check: if `event.sender_user_id === currentUser.id`, skip. The optimistic update already handled it.

---

### V2-115 @mentions

**Size:** M
**Spec reference:** Client Spec §11.14 (@mentions)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── chat/
│   │       └── mentions.js              (parse, extract, validate)
│   └── components/
│       └── chat/
│           ├── composer-mention-popover.html
│           ├── message-mention.html
│           └── message-with-mentions.html   (renderer)
```

**Requirements:**

1. **Trigger** — typing `@` in the composer opens the mention popover:
   - Triggered on `input` event when the character before the cursor is `@` (or `@` followed by partial name)
   - Popover is anchored to the `@` position via `virtualElementFromPoint`
   - Filtering: as the user types after `@`, filter by display name prefix

2. **`<composer-mention-popover>`** — floating popover:
   ```html
   <template id="composer-mention-popover">
     <div class="popover" role="listbox">
       <div class="rows" ref="rows"></div>
     </div>
   </template>
   ```

   Rows: user avatar + display name. Built via DocumentFragment from `chat.getMentionUsers(roomId)`.

3. **Selection** — Enter/Tab/click on a row:
   - Replaces the `@<partial>` text with `@<displayname> ` (with trailing space)
   - Records the mention's position (offset) and length (the `@name` substring)
   - Adds to `state.pendingMentions` array

4. **Mention payload** — the composer's send includes:
   ```js
   {
     text: "Hey @Alex how are you?",
     mentions: [
       { user_id: 'u_alex', offset: 4, length: 5 }
     ]
   }
   ```

   Wait — the payload says `@Alex how are you?` with `offset: 4, length: 5`. That's `@Alex` (5 chars) starting at position 4 (`Hey ` is 4 chars). Correct.

5. **Rendering** — messages with mentions render the mention as a pill:
   - `<message-with-mentions>` parses the text and mentions array, produces HTML with `<message-mention>` tags
   - `<message-mention>` renders an accent-colored pill:
     ```html
     <template id="message-mention">
       <span class="mention" data-self="{{ isSelf }}">{{ displayName }}</span>
     </template>
     ```
   - `isSelf` is true when the mentioned user ID equals the current user's ID → additional emphasis (e.g., bolder background)

6. **Click behavior** — clicking a mention opens the mentioned user's profile (future feature). For Phase I, the pill is not clickable (profile view is deferred).

7. **Notification override** — mentions override room mute (per spec §18): "Mentions override mute but not Nothing." This is handled by the notification system (Phase M), not by mentions directly.

8. **Mention all / here** — `@everyone` and `@here` are NOT supported in v1 (per spec §11.14).

9. **Validation** — mentions must reference users in the current room. The popover only shows current room members. The payload's `user_id` must be a room member; the server doesn't strictly enforce this, but the client should validate.

10. **Editing messages with mentions** — when editing, the mentions array is preserved if the text didn't change. If the text changed and mentions were removed, the mentions array updates accordingly.

11. **Display name changes** — if a user changes their display name after being mentioned, the pill still shows the OLD name (from the plaintext). This is correct — mentions are historical.

12. **Pill click behavior** — on click, opens the mentioned user's profile. Since profile view is deferred, the pill is not clickable in Phase I. The pill has `aria-label` "Mention of {name}".

13. **i18n keys:**
    - `composer_mention_popover_title` — "Mention someone"
    - `composer_mention_no_match` — "No members match"
    - `message_mention_of` — "Mention of {name}"

**Constraints:**

- Do not support `@everyone` / `@here`.
- Do not show mentions for users not in the room.
- Do not allow malformed mentions (offset/length must be valid for the text).
- Do not confuse `@` inside code blocks with mentions (skip mentions inside markdown code spans).

**Acceptance criteria:**

1. Typing `@` opens the popover with room members.
2. Filtering by partial name works.
3. Selecting a user inserts `@name ` in the input.
4. Sending includes mentions array.
5. Mentions render as pills in the thread.
6. Self-mentions have additional emphasis.
7. Malformed mentions in payload don't break rendering (fallback to plain text).
8. Mentions inside code blocks don't trigger the popover.
9. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "mentions"
# Playwright:
#   - type @ in composer → assert popover
#   - filter by name → assert filtered list
#   - select → assert insert
#   - send → assert pill renders
```

**Out of scope:**

- Profile view on click (deferred)
- `@everyone` / `@here` (not in v1)
- Mention-based notifications (Phase M)

**Notes for future readers:**

The mentions array uses absolute offsets (`offset`, `length`) into the text. This is per spec §11.14. It allows the renderer to convert `@name` substrings into pills without needing to match names against a user directory.

The display name in the pill is frozen at message-send time. If a user changes their display name, past mentions still show the old name. This is per spec — mentions are historical text, not live references.

Editing a message with mentions requires re-extracting mentions from the new text. If the user removes `@Alex` from the text, the mentions array drops that entry. The composer's edit flow handles this.

Mentions inside code blocks are a subtle edge case. If a user types `@user` inside backticks (inline code), it's not a mention — it's a code sample. The popover should not trigger in that context. Detection: check if the `@` is inside `...` based on backtick parity.

The self-mention emphasis is important UX. When a user is mentioned, they want to see it clearly. A bold background or special border on their own mentions distinguishes them from mentions of others.

---

## 8. Wave 5 — Timed and enriched content

---

### V2-116 Disappearing messages

**Size:** M
**Spec reference:** Client Spec §11.19 (Disappearing messages)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── chat/
│   │       └── disappearing.js          (expiry, cleanup, timer display)
│   └── components/
│       └── chat/
│           └── disappearing-timer-badge.html
```

**Requirements:**

1. **Timer configuration** — room-level setting stored in encrypted metadata:
   ```js
   {
     ...roomMetadata,
     disappearing_timer: 'off' | '24h' | '7d' | '90d'
   }
   ```

   Set via Room Settings → Retention → Disappearing messages (V2-47d). Client calls `PATCH /rooms/:id` with updated metadata.

2. **Expiry computation** — every message sent while the timer is on gets `expires_at`:
   ```js
   const expiresAt = timer === 'off' ? null
     : timer === '24h' ? Date.now() + 24 * 60 * 60 * 1000
     : timer === '7d' ? Date.now() + 7 * 24 * 60 * 60 * 1000
     : timer === '90d' ? Date.now() + 90 * 24 * 60 * 60 * 1000
     : null
   ```

   `expires_at` is included in the plaintext payload (encrypted via MLS).

3. **Applies to new messages only** — changing the timer doesn't affect existing messages. A message sent when the timer was off has no `expires_at`.

4. **Receiver-side expiry** — the receiver also computes `expires_at` from the payload and renders it. Server doesn't track `expires_at` (only ciphertext).

5. **Cleanup task** — a periodic local task (every 60s) queries for expired messages:
   ```js
   async function cleanupExpiredMessages() {
     const expired = await storage.query(
       'SELECT message_id FROM messages WHERE expires_at IS NOT NULL AND expires_at < ?',
       [Date.now()]
     )
     for (const msg of expired) {
       msgStore.remove(msg.message_id)
       await storage.execute('DELETE FROM messages WHERE message_id = ?', [msg.message_id])
     }
   }
   ```

6. **Edits inherit expires_at** — when editing a message with `expires_at`, the edit row gets the same `expires_at`. Editing doesn't reset the timer.

7. **Replies to expiring messages** — if user replies to a message that later expires, the reply's quoted block renders as "[message expired]".

8. **Reactions on expiring messages** — reactions stay until the message expires. When the message is deleted, its reactions are gone too.

9. **Curation views** — media/links/docs in expiring messages disappear from curation when they expire (same cleanup).

10. **Search** — search index is updated on delete (though search is v1.1; the cleanup code is written to support it).

11. **Timer badge** — messages with active timers show a small clock icon:
    ```html
    <template id="disappearing-timer-badge">
      <span class="timer-badge" aria-label="Disappears in {duration}">
        <ui-icon name="clock-circle" size="xs"></ui-icon>
      </span>
    </template>
    ```
    Shown in the bubble footer next to the timestamp.

12. **Room banner** — when the room has an active disappearing timer, show a subtle banner at the top of the thread:
    ```html
    <div class="disappearing-banner">
      Messages disappear after {duration}
    </div>
    ```
    Dismissible per session (doesn't re-show on every room open within the same session).

13. **i18n keys:**
    - `disappearing_timer_off` — "Off"
    - `disappearing_timer_24h` — "24 hours"
    - `disappearing_timer_7d` — "7 days"
    - `disappearing_timer_90d` — "90 days"
    - `disappearing_banner` — "Messages disappear after {duration}"
    - `disappearing_badge` — "Disappears in {duration}"
    - `disappearing_expired` — "[message expired]"

**Constraints:**

- Do not apply the timer retroactively to existing messages.
- Do not rely on the server to enforce expiry — server keeps ciphertext; only the client discards.
- Do not show the badge on messages without `expires_at`.
- Do not delete the plaintext from SQLite and leave the ciphertext — delete the whole row.

**Acceptance criteria:**

1. Setting timer to `24h` makes all new messages expire in 24h.
2. Existing messages are unaffected.
3. Expired messages disappear from the thread within 60s.
4. Edits inherit `expires_at`.
5. Replies to expired messages show "[message expired]".
6. Timer badge shows on all timed messages.
7. Banner shows on room open with active timer.
8. SQLite row is fully deleted on expiry.
9. Works across reload (expiry tracked by timestamp, survives restart).

**Verification steps:**

```bash
pnpm test:batch messaging --grep "disappearing"
# Playwright:
#   - set timer to 24h
#   - send message
#   - assert badge
#   - mock time forward 25h
#   - trigger cleanup
#   - assert message gone
```

**Out of scope:**

- Per-message timers (only room-level in v1)
- Enforcement on other members' clients (each client enforces its own; if a member is offline when the message would expire, they see it briefly on next sync before the cleanup runs)

**Notes for future readers:**

Disappearing messages are best-effort, not guaranteed. The server keeps ciphertext; the timer is enforced only by clients. If a member's device is offline when a message expires, they'll see it briefly on reconnection before the cleanup task removes it. There's no way to guarantee deletion without a runtime server.

The timer is set at send time and frozen in the payload. Changing the room timer later doesn't affect old messages. This is per spec — "applies to new messages only."

The cleanup task runs every 60s. A message expires when `expires_at < now`. Between `expires_at` and the next cleanup tick, the message is technically still visible. The 60-second window is acceptable — users don't notice a message lingering for less than a minute.

The "room banner" is optional UX. Some apps show it always, some only when messages are present, some never. For Phase I, showing it dismissibly per session is a reasonable default. Users who don't want the banner can dismiss it; it won't reappear within the session.

---

### V2-118 Link previews

**Size:** M
**Spec reference:** Client Spec §11.12 (Link previews)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── links/
│   │       ├── extract.js               (URL detection in text)
│   │       ├── fetch.js                 (OG metadata fetch with timeout)
│   │       └── proxy.js                 (optional server proxy)
│   └── components/
│       └── chat/
│           └── link-preview.html
```

**Requirements:**

1. **URL extraction** — from the message text (markdown-rendered or plain), detect the first HTTP(S) URL:
   ```js
   const URL_REGEX = /https?:\/\/[^\s<>"'`]+/i
   export function extractFirstUrl(text) {
     const match = text.match(URL_REGEX)
     return match ? match[0] : null
   }
   ```
   Only the FIRST URL gets a preview (per spec §11.12).

2. **Preview generation** — when a message is sent with a URL:
   1. Extract the URL
   2. Fetch the URL's HTML with a 3-second timeout
   3. Parse OG metadata (og:title, og:description, og:image, og:site_name)
   4. If no OG tags, fall back to `<title>` and `<meta name="description">`
   5. Store the preview data in the message plaintext:
      ```json
      {
        "text": "Check this out https://example.com/article",
        "link_preview": {
          "url": "https://example.com/article",
          "title": "Article Title",
          "description": "Article description...",
          "image": "https://example.com/og-image.jpg",
          "site_name": "Example"
        }
      }
      ```

3. **Sender-side preview** — the sender's client fetches and embeds the preview before encryption. This means:
   - Only the sender's request goes to the external URL
   - Receiver sees the preview without making an external request
   - Privacy: receivers don't leak their IP to linked sites

4. **3-second timeout** — the fetch must resolve in under 3 seconds or fall back to minimal card.

5. **Fallback** — on timeout or failure:
   ```json
   {
     "link_preview": {
       "url": "https://example.com/article",
       "title": "example.com",
       "fallback": true
     }
   }
   ```
   The card shows the domain name only.

6. **CORS** — for cross-origin URLs, direct fetch is blocked by CORS. Options:
   - **Server proxy (opt-in):** if `capabilities.link_preview_proxy_enabled`, use `POST /link-preview/proxy` with an encrypted URL. Server fetches, returns OG metadata. Per spec §6.25.
   - **Fallback:** if proxy not enabled, skip preview generation. Send message without preview.
   - **Never** attempt to fetch from the client directly (CORS will fail, and the URL leaks to the target server).

7. **`<link-preview>`** — renders the card below the message body:
   ```html
   <template id="link-preview">
     <a class="preview" href="{{ url }}" ref="link" rel="noopener noreferrer">
       <img class="preview-image" src="{{ image }}" hidden="{{ noImage }}" alt="">
       <div class="preview-content">
         <div class="preview-site">{{ siteName }}</div>
         <div class="preview-title">{{ title }}</div>
         <div class="preview-desc">{{ description }}</div>
       </div>
     </a>
   </template>
   ```

8. **Click behavior** — same as markdown links: opens in OS browser (native wrappers) or new tab (web).

9. **Security** — the preview image is loaded from the external server's domain. This is a potential tracking vector (the target sees the receiver's IP). Per spec, this is acceptable — the sender chose to include the URL. But:
   - Images are `loading="lazy"` (no fetch until visible)
   - Fallback image (domain initial) if the OG image fails to load

10. **Only for new messages** — existing messages (from before the feature) don't get previews retroactively. The sender's client generates the preview at send time.

11. **Server proxy mode** — when `capabilities.link_preview_proxy_enabled`:
    ```js
    async function fetchViaProxy(url) {
      // Encrypt URL with a per-request content key
      const contentKey = crypto.getRandomValues(new Uint8Array(32))
      const encryptedUrl = await encryptUrl(url, contentKey)
      const response = await fetch('/api/v1/link-preview/proxy', {
        method: 'POST',
        body: JSON.stringify({
          encrypted_url: bytesToBase64Url(encryptedUrl),
          wrapped_content_key: await rsaWrap(contentKey),
          nonce: bytesToBase64Url(getNonce())
        })
      })
      // Decrypt metadata with contentKey
      const metadata = await decryptPreview(response, contentKey)
      return metadata
    }
    ```

    The exact wire format depends on Server Spec §8.1.2. Implementer adapts.

12. **Cache** — previews are cached in memory for the message's lifetime. If the same URL appears in multiple messages, each has its own preview (messages are immutable). Caching across messages is a v1.1 optimization.

13. **i18n keys:**
    - `link_preview_error` — "Unable to load preview"
    - `link_preview_no_title` — "Open link"

**Constraints:**

- Do not fetch URLs from the client directly if CORS would block them (which is most).
- Do not generate previews for messages that already have them.
- Do not embed remote images without user awareness — a preview image reveals the receiver's IP to the target domain.
- Do not fetch on receiver side.

**Acceptance criteria:**

1. Sending a message with a URL generates a preview (if proxy enabled).
2. Preview includes title, description, image, site name from OG tags.
3. Timeout at 3s falls back to minimal card.
4. Card renders with image above text (image is lazy-loaded).
5. Clicking the card opens the URL in browser.
6. Without proxy, messages send without preview (no error).
7. Multiple URLs in one message: only first gets preview.
8. Message with no URL: no card.
9. Existing messages don't get retroactive previews.
10. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "link previews"
# Playwright:
#   - send message with URL (mock proxy endpoint)
#   - assert preview card
#   - assert og:title, og:image in card
#   - click → assert opens browser
```

**Out of scope:**

- Server-side preview caching (server's concern)
- Preview regeneration for old messages
- Preview for links in local messages

**Notes for future readers:**

The sender-side preview is the crucial privacy design choice. If previews were fetched on the receiver side, every recipient would leak their IP to the linked website. By fetching only on the sender's device, the receiver's privacy is preserved — they see the preview without making any external request.

This means the sender sees a slightly different flow than receivers: they wait for the fetch (up to 3s) before the message is sent. This is a small cost. If the fetch fails, the message sends without preview.

The server proxy is opt-in. Without it, cross-origin previews can't be fetched (CORS blocks them), so URLs without previews send as plain text. Operators who want previews enable the proxy.

The OG image is a live URL from the target site. When the receiver's client renders it, an `<img>` tag is created with `src="https://external-site.com/image.jpg"`. The receiver's browser fetches this image, revealing the receiver's IP to the external site. This is inherent to how web previews work — the receiver opted in by opening the message. Per spec, this is acceptable.

The 3-second timeout is generous. Most OG metadata fetches are under 500ms. A slow fetch blocks the message send, which is annoying. After 3s, give up and send without preview.

---

## 9. Wave 6 — Rich media

---

### V2-119 Voice messages

**Size:** M
**Spec reference:** Client Spec §11.9 (Voice messages)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── media/
│   │       ├── recorder.js              (MediaRecorder wrapper)
│   │       └── waveform.js              (peak extraction)
│   └── components/
│       └── chat/
│           ├── voice-recording-overlay.html
│           ├── voice-message-player.html
│           └── voice-waveform.html
```

**Requirements:**

1. **Recording flow — press-and-hold (WhatsApp-style):**
   - Mic button pressed → recording starts
   - Slide left while holding → cancel (visual: "Release to cancel" indicator)
   - Release:
     - If cancelled: discard
     - If under 500ms: discard (accidental tap)
     - Otherwise: preview mode
   - Preview: play button, duration, trash (discard), send (upload)

2. **Hands-free mode:**
   - Tap mic (without hold) → enters hands-free recording mode
   - Mic button becomes send button
   - Tap send to stop and send
   - Tap trash to discard

3. **Recorder** — `MediaRecorder` API:
   ```js
   class VoiceRecorder {
     async start() {
       const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
       const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
       const chunks = []
       recorder.ondataavailable = (e) => chunks.push(e.data)
       recorder.start(100) // 100ms chunks
       return { recorder, stream, chunks }
     }

     async stop(recorder, stream, chunks) {
       return new Promise((resolve) => {
         recorder.onstop = () => {
           stream.getTracks().forEach(t => t.stop())
           const blob = new Blob(chunks, { type: 'audio/webm;codecs=opus' })
           resolve(blob)
         }
         recorder.stop()
       })
     }
   }
   ```

   Formats: prefer Opus in WebM or Ogg. Native: `audio/m4a` (AAC) on iOS/Android via Capacitor.

4. **Waveform extraction** — while recording, use `AudioContext` + `AnalyserNode` to extract peaks:
   ```js
   function extractPeaks(analyser, samplesPerChunk = 100) {
     const dataArray = new Uint8Array(analyser.frequencyBinCount)
     analyser.getByteTimeDomainData(dataArray)
     const peak = Math.max(...dataArray.map(v => Math.abs(v - 128))) / 128
     return peak
   }
   ```

   Sample at 10Hz, downsample to ~100–200 peaks for the final payload.

5. **Waveform included in payload** — the message plaintext includes:
   ```json
   {
     "content_type": "voice",
     "voice_duration_ms": 15200,
     "voice_peaks": [0.2, 0.5, 0.8, ...],
     "attachment_ref": {
       "file_id": "...",       // Set by Phase J's upload
       "encryption_key": "...",
       "content_type": "audio/webm"
     }
   }
   ```

   Phase I ships the voice message UI without full attachment upload (Phase J). For Phase I:
   - Record audio
   - Extract peaks
   - Upload as a "voice message" using a stub upload flow
   - Play back in the thread

   **Note:** Phase I's voice messages are recorded, encoded, and rendered in the thread. Real attachment upload is Phase J. For Phase I, use a stub that stores the audio blob in a local blob cache and shares it only locally (single-device playback). Phase J wires real upload.

   **Correction:** to keep Phase I testable end-to-end, we need SOME way to send voice to the server. Options:
   - Stub upload to a temporary blob endpoint (Phase J replaces)
   - Skip voice message sending until Phase J

   **Decision:** implement voice recording + UI in Phase I, but the "send" action posts the audio to a placeholder endpoint that Phase J replaces. Documented as stub.

   Actually, looking at this again, this would leave a broken feature in the app after Phase I. Let me just note: **voice messages in Phase I ship the UI and local recording/playback. Sending to other users is Phase J.** The "send" action for now: records, extracts peaks, saves to local blob storage, and shows the message locally. This is a "draft" state until Phase J wires the real upload.

   Users can record voice in Phase I. They can play it back. They can't send to others yet.

6. **`<voice-recording-overlay>`** — the recording UI:
   ```html
   <template id="voice-recording-overlay">
     <div class="overlay" data-recording="{{ recording }}">
       <div class="waveform-live" ref="liveWaveform"></div>
       <div class="timer" ref="timer">00:00</div>
       <div class="cancel-hint" hidden="{{ notCancelling }}">Release to cancel</div>
     </div>
   </template>
   ```

7. **`<voice-waveform>`** — visual waveform for the message:
   ```html
   <template id="voice-waveform">
     <canvas ref="canvas"></canvas>
   </template>
   ```

   Draws bars from the peaks array. Height proportional to peak value. Clicking scrubs playback.

8. **`<voice-message-player>`** — combines waveform + play button + duration:
   ```html
   <template id="voice-message-player">
     <div class="player">
       <button ref="playBtn" class="play" aria-label="{{ playLabel }}">
         <ui-icon name="{{ playIcon }}"></ui-icon>
       </button>
       <voice-waveform peaks="{{ peaks }}" progress="{{ progress }}"></voice-waveform>
       <span class="duration">{{ durationLabel }}</span>
     </div>
   </template>
   ```

   Uses `HTMLAudioElement` with the blob URL.

9. **Playback with waveform progress** — as audio plays, waveform shows progress:
   - `audio.currentTime` updates `progress`
   - Waveform redraws with played portion highlighted

10. **Max duration** — 30 minutes. Auto-stop and send (or prompt) at limit.

11. **i18n keys:**
    - `voice_recording_hint` — "Slide to cancel"
    - `voice_cancel_hint` — "Release to cancel"
    - `voice_play` — "Play"
    - `voice_pause` — "Pause"
    - `voice_discard` — "Discard"
    - `voice_send` — "Send"
    - `voice_duration` — "{minutes}:{seconds}"

**Constraints:**

- Do not upload audio without user confirmation (preview step).
- Do not proceed without microphone permission.
- Do not record longer than 30 minutes.
- Do not send under 500ms recordings.

**Acceptance criteria:**

1. Hold mic → recording starts, timer and waveform update.
2. Release → preview with play/discard/send.
3. Slide left → cancel indicator, release discards.
4. Tap mic → hands-free mode.
5. Preview plays back audio.
6. Sending stores message locally (Phase I) or uploads (Phase J).
7. Waveform renders from peaks.
8. Scrubbing on waveform seeks playback.
9. Duration displays correctly.
10. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "voice messages"
# Playwright:
#   - use fake mic (Chromium flag)
#   - hold and release → assert recording
#   - play preview → assert audio plays
#   - send → assert message in thread with waveform
```

**Out of scope:**

- Upload to server (Phase J)
- Receiving voice messages from others (Phase J)
- Voice message playback speed control (Phase I adds 1×, 1.5×, 2× toggle — Phase J's audio player may extend)

**Notes for future readers:**

The press-and-hold gesture is deeply familiar from WhatsApp and Signal. Sliding left to cancel is muscle memory for users. The gesture handler must be robust — the cancel threshold is 100px left of start, with visual feedback during the swipe.

The waveform peaks are extracted client-side during recording and included in the payload. The receiver renders from the peaks — no audio analysis needed on playback. This means the waveform appears instantly.

30 minutes is the spec limit. Real-world voice messages are usually under 2 minutes. The 30-min limit prevents abuse without limiting normal use.

Phase I's local-only voice messages are a compromise. Users can record and play back, but can't send to others until Phase J. This lets us ship the recording and playback UX now, without blocking on attachment upload. Phase J's send path replaces the local-only stub.

If this compromise is unacceptable for the phase, move voice messages entirely to Phase J. Otherwise, proceed as specified.

---

### V2-120 Transcription (STT)

**Size:** L
**Spec reference:** Client Spec §11.9 (Voice messages — transcription)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── transcription/
│   │       ├── model-loader.js          (ONNX download, cache)
│   │       ├── inference.js             (audio → text)
│   │       ├── models.js                (Fast/Accurate/Multilingual configs)
│   │       └── quality-check.js         (bad transcript detection)
│   ├── components/
│   │   └── chat/
│   │       └── message-transcript.html
│   └── plugins/
│       └── transcription-plugin.js
```

**Requirements:**

1. **Models:**
   - **Fast** — Moonshine Tiny (English)
   - **Accurate** — Moonshine Small (English)
   - **Multilingual** — Whisper Tiny (99 languages)

   All via ONNX Runtime Web. Models downloaded from server (`/models/stt/v1/...`) on first use, cached via Cache API.

2. **Model loader:**
   ```js
   class ModelLoader {
     async loadModel(modelId) {
       // Check cache
       const cache = await caches.open('stt-models')
       const manifestUrl = `/models/manifest.json`
       const manifest = await fetch(manifestUrl).then(r => r.json())
       const model = manifest.stt.models.find(m => m.id === modelId)
       
       // Download each file into cache
       for (const file of model.files) {
         const url = `${manifest.stt.base_url}/${model.id}/${model.version}/${file.name}`
         const cached = await cache.match(url)
         if (!cached) {
           const response = await fetch(url)
           await cache.put(url, response)
         }
       }
       return { model, cache }
     }
   }
   ```

3. **Inference:**
   ```js
   import * as ort from 'onnxruntime-web'

   async function transcribe(audioBlob, modelId) {
     const { model, cache } = await loadModel(modelId)
     
     // Decode audio to 16kHz mono
     const audioBuffer = await decodeAudio(audioBlob, 16000)
     
     // Load ONNX session
     const session = await ort.InferenceSession.create(
       await getModelFile(model, cache),
       { executionProviders: ['webgpu', 'wasm'] }
     )
     
     // Run inference
     const input = new ort.Tensor('float32', audioBuffer, [1, audioBuffer.length])
     const outputs = await session.run({ audio: input })
     const text = decodeTokens(outputs.tokens, model.tokenizer)
     
     return text
   }
   ```

4. **Preference-gated** — transcription only runs when `store.settings.transcription.enabled === true` OR the user clicks "Transcribe" on a voice message.

   Default per §17.6:
   - Auto-transcribe: off
   - Show transcript: on
   - Default mode: Fast

5. **User-initiated transcription** — a "Transcribe" button appears on voice messages (per spec §11.9, inline with the player):
   - Click → transcribes with the current default mode
   - Mode picker (long-press or expand) shows Fast/Accurate/Multilingual options

6. **Progress feedback** — during model download and inference:
   - "Downloading model (12 MB)..." progress bar
   - "Transcribing..." spinner

7. **Bad transcript detection:**
   ```js
   function isBadTranscript(text, audioDurationMs) {
     if (!text || text.trim() === '') return true
     const words = text.trim().split(/\s+/).length
     if (audioDurationMs > 10000 && words < 3) return true
     // Estimated words: 150 wpm average speech
     const estimatedWords = (audioDurationMs / 1000) * 2.5
     if (words < estimatedWords * 0.05) return true
     return false
   }
   ```

   Bad transcript → suggestion UI: "Transcription may be inaccurate. Try {other mode}?"

8. **`<message-transcript>`** — renders below the voice player:
   ```html
   <template id="message-transcript">
     <div class="transcript">
       <span class="transcript-label">{{ modeLabel }} · Transcribed</span>
       <p class="transcript-text">{{ text }}</p>
     </div>
   </template>
   ```

   `modeLabel`: "Fast", "Accurate", or "Multilingual".

9. **Transcript persistence** — stored in the message plaintext (local only, not sent to server):
   ```js
   {
     ...message,
     transcript: {
       text: "Hello, this is a message",
       mode: 'fast',
       transcribed_at: timestamp
     }
   }
   ```

   Each device transcribes independently. No cross-device sync of transcripts.

10. **Model download management** — Settings → Transcription → Downloaded modes list shows installed models with size. Delete individual models to free space.

11. **Language detection** — for Multilingual (Whisper), language is auto-detected. For English-only (Moonshine), non-English audio produces garbage.

12. **CSP** — ONNX Runtime Web requires `wasm-unsafe-eval`. Already in CSP from Phase H.

13. **Register plugin** in `coralite.config.js` after crypto.

14. **i18n keys:**
    - `transcribe_button` — "Transcribe"
    - `transcribe_downloading` — "Downloading model ({size})…"
    - `transcribe_running` — "Transcribing…"
    - `transcribe_mode_fast` — "Fast"
    - `transcribe_mode_accurate` — "Accurate"
    - `transcribe_mode_multilingual` — "Multilingual"
    - `transcribe_bad_quality` — "Transcription may be inaccurate. Try {mode}?"
    - `transcribe_error` — "Could not transcribe this message"
    - `transcribe_download_failed` — "Model download failed. Tap to retry."

**Constraints:**

- Do not upload audio to a server for transcription (all local).
- Do not transcribe automatically without user opt-in (default is off).
- Do not block the app while a model downloads — it's a background task with progress UI.
- Do not cache transcripts beyond the message's lifetime.

**Acceptance criteria:**

1. First voice message transcription triggers model download with progress.
2. After download, inference runs within 2× audio duration.
3. Transcript renders below the voice player.
4. Mode labels correct.
5. Auto-transcribe setting works.
6. Bad transcript detection triggers suggestion UI.
7. Downloaded modes show in settings.
8. Delete model frees space.
9. No audio uploaded to server.
10. CSP allows ONNX runtime.
11. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "transcription"
# Playwright:
#   - mock model endpoint
#   - transcribe a known audio file
#   - assert text output
```

**Out of scope:**

- Cross-device transcript sync
- Real-time transcription during recording
- Multi-speaker diarization

**Notes for future readers:**

Transcription is entirely local. The audio never leaves the device. This is per spec §11.9 — Moonshine and Whisper run via ONNX Runtime Web.

Model downloads are a UX cost. Moonshine Tiny is ~50MB, Whisper Tiny is ~75MB. First use downloads once and caches forever. Subsequent transcriptions are fast (2-5× real-time on modern hardware).

The bad transcript detection is heuristic. Perfect detection would require ground truth, which we don't have. The heuristics catch the obvious cases (empty, < 3 words for long audio, < 5% of expected words). Users can override with a different mode.

Model selection (Fast/Accurate/Multilingual) is a UX tradeoff. Fast (Moonshine Tiny) transcribes in ~1-2s for 10s audio. Accurate (Moonshine Small) is 2-3× slower but better quality. Multilingual (Whisper) supports 99 languages but is English-focused models do better on English.

WebGPU support in ONNX Runtime Web is fast when available (Chrome, Edge, recent Firefox). WASM fallback is 2-5× slower but works everywhere. The runtime auto-selects.

---

### V2-121 TTS read-aloud

**Size:** L
**Spec reference:** Client Spec §11.10 (Read-aloud)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── speech/
│   │       ├── model-loader.js          (Supertonic 3 download)
│   │       ├── synthesize.js            (text → audio)
│   │       └── segmentation.js          (sentence splitting)
│   ├── components/
│   │   └── chat/
│   │       ├── read-aloud-controls.html
│   │       └── message-sentence-highlight.html
│   └── plugins/
│       └── speech-plugin.js
```

**Requirements:**

1. **Model** — Supertonic 3 via ONNX Runtime Web. ~400MB. Downloaded on first use. Cached via Cache API.

2. **Composer toggle** — the `🔊` button (Phase F stub) becomes functional:
   - Toggles `store.settings.readAloudMode` on/off
   - Long-press opens options (speed, voice)
   - Persistent across sessions (synced via preferences)

3. **Read-aloud flow:**
   - When mode is on, each incoming message is queued for reading
   - Text is segmented into sentences
   - Each sentence synthesized and played sequentially
   - Currently-speaking sentence highlighted

4. **Sentence segmentation:**
   ```js
   function segmentSentences(text) {
     // Simple heuristic: split on .!? followed by space or end
     return text.split(/(?<=[.!?])\s+/).filter(s => s.trim())
   }
   ```

   More robust: use a small library or additional rules (abbreviations, ellipsis). For v1, the simple regex is acceptable.

5. **Synthesis:**
   ```js
   async function synthesize(text, { voice, speed }) {
     const session = await getSession()
     const phonemes = tokenize(text, voice)
     const output = await session.run({ text: phonemes })
     return output.audio.data  // Float32Array of audio samples
   }
   ```

   Supertonic 3 is a phoneme-based TTS. Tokenization converts text to phonemes. The output is audio waveform that's played via Web Audio API.

6. **Playback** — `AudioContext` with `AudioBufferSourceNode`:
   ```js
   async function play(audioData) {
     const buffer = audioContext.createBuffer(1, audioData.length, sampleRate)
     buffer.copyToChannel(audioData, 0)
     const source = audioContext.createBufferSource()
     source.buffer = buffer
     source.connect(audioContext.destination)
     source.playbackRate.value = speed
     source.start()
     return source
   }
   ```

7. **Sentence highlight** — during playback:
   - Track which sentence is speaking
   - Update `state.currentSentenceIndex`
   - The message body renders each sentence in a `<span>` with `data-speaking` attribute
   - CSS highlights `[data-speaking="true"]` with subtle background

8. **Tap-to-jump** — clicking any sentence starts reading from there:
   ```js
   client({ refs, signal }) {
     refs('body').addEventListener('click', (e) => {
       const sentence = e.target.closest('[data-sentence-index]')
       if (sentence) {
         const index = parseInt(sentence.dataset.sentenceIndex, 10)
         readFrom(index)
       }
     }, { signal })
   }
   ```

9. **Auto-resume** — position stored per-message in `_meta` (key: `read_position:<messageId>`):
   - On pause, save position
   - On resume, restart from saved sentence
   - Clear on message completion, edit, or 24-hour expiry

10. **Keyboard shortcut** — `Ctrl/Cmd + Shift + R` toggles read-aloud mode.

11. **Screen reader coexistence:**
    - Detect OS screen reader (`window.navigator.userAgent` for TalkBack/VoiceOver indicators, or explicit user setting)
    - If detected, offer to disable our read-aloud
    - Never auto-disable (respect user choice)

12. **Read aloud scope:**
    - Text messages
    - Voice message transcripts
    - Captions
    - Messages with attachments and no caption → reads filename
    - Link previews → reads title + description
    - System messages (local messages)
    - Tombstones → "This message was deleted"
    - **Not:** stickers, images without captions

13. **Model download UX** — first toggle triggers download:
    - Progress bar in a floating surface
    - Can continue using the app
    - Download once, cached forever

14. **Voice selection** — Settings → Read aloud → Voice. Default "English US Natural". Downloaded voices listed. Additional voices downloadable.

15. **Speed control** — 0.5× to 2× in 0.25× increments.

16. **Cancel** — Escape or tapping the speaker button during playback cancels.

17. **Register plugin** in `coralite.config.js` after transcription.

18. **i18n keys:**
    - `tts_downloading` — "Downloading voice ({size})…"
    - `tts_speaking` — "Speaking…"
    - `tts_no_model` — "Voice model not downloaded. Tap to download."
    - `tts_error` — "Could not read this message"
    - `tts_speed` — "Speed"

**Constraints:**

- Do not upload message text to any server. All TTS is local.
- Do not read aloud if disabled (respect user choice, no override).
- Do not fight the OS screen reader — offer to yield, don't auto-yield.
- Do not cache audio output between messages (each synthesis is fresh).

**Acceptance criteria:**

1. Toggle on composer enables read-aloud mode.
2. First toggle triggers model download with progress.
3. After download, incoming messages are read aloud.
4. Currently-speaking sentence highlighted.
5. Clicking a sentence jumps to that point.
6. Auto-resume from saved position after pause.
7. Screen reader detection offers disable option.
8. Speed control works.
9. Voice selection works.
10. Escape cancels playback.
11. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "read aloud"
# Playwright:
#   - mock TTS model
#   - enable mode
#   - send message → assert speaking indicator
```

**Out of scope:**

- Custom voice cloning
- Emotional prosody
- Multi-language voice switching mid-message

**Notes for future readers:**

Supertonic 3 is a large model (~400MB). Downloading on first use is a UX cost — it's essentially a "voice pack" that the user installs once. Caching via Cache API means subsequent launches load from cache instantly.

The sentence-level control is what makes TTS usable in a chat context. Without it, the user has to wait for a whole message to finish before jumping. With it, they can tap any sentence and jump.

Auto-resume is important for long messages. If a user pauses a 5-minute voice message at 3:20, resuming should pick up from there, not restart.

Screen reader coexistence is genuinely tricky. Some users prefer the OS screen reader; some prefer the app's TTS. We can't know which without asking. The detection-based offer is a middle ground — "We detected a screen reader. Would you like to disable our read-aloud to avoid double-speaking?"

The audio output goes through `AudioContext` which plays through the speaker. On mobile, this requires proper audio session management (Phase K's CallKit integration handles this for calls; TTS in Phase I assumes the audio session is managed by the OS default). If TTS plays through the earpiece instead of speaker, the `audioContext.destination` may need `setSinkId`.

---

### V2-123 Bundled stickers

**Size:** M
**Spec reference:** Client Spec §11.11 (Stickers and emoji)

**Deliverables:**

```
packages/app/
├── public/
│   └── stickers/
│       ├── manifest.json                (bundled sticker pack)
│       └── *.png                        (individual stickers)
├── src/
│   ├── lib/
│   │   └── stickers/
│   │       ├── loader.js
│   │       └── animations.js            (entrance transitions)
│   └── components/
│       └── chat/
│           ├── sticker-picker.html      (extends emoji picker)
│           └── message-sticker.html
```

**Requirements:**

1. **Bundled pack** — a small set of default stickers shipped with the app. Content curated by design team (typically 20-40 stickers across themes: reactions, animals, memes).

   Manifest format:
   ```json
   {
     "id": "atoll-default",
     "name": "Atoll",
     "publisher": "atoll",
     "version": 1,
     "tray_image": "/stickers/tray-default.png",
     "stickers": [
       { "id": "hello", "file": "/stickers/hello.png", "tags": ["hello", "hi"] },
       { "id": "laugh", "file": "/stickers/laugh.png", "tags": ["lol", "haha"] }
     ]
   }
   ```

2. **Sticker picker** — the second tab of the emoji picker (from V2-122):
   - Grid of stickers
   - Tapping a sticker sends it as a message

3. **Send flow:**
   - Tapping a sticker creates a message with `content_type: 'sticker'`
   - Payload includes the sticker reference (pack ID + sticker ID)
   - Receiver loads the sticker from their bundled pack (same sticker, no upload needed)

   ```json
   {
     "content_type": "sticker",
     "sticker": {
       "pack_id": "atoll-default",
       "sticker_id": "hello"
     }
   }
   ```

4. **Rendering** — `<message-sticker>` renders the sticker image at fixed size (typically 128×128 or 200×200):
   ```html
   <template id="message-sticker">
     <img class="sticker" src="{{ url }}" alt="{{ alt }}" data-entrance="{{ entrance }}">
   </template>
   ```

5. **Missing sticker handling** — if the receiver doesn't have the pack:
   - If bundled pack: it's always present (shipped with app)
   - If shared pack (Phase J): would need attachment decryption to display
   - Fallback: "Unknown sticker" placeholder

   For Phase I: only bundled pack, always present.

6. **Entrance transitions** — per spec, five transition variants:
   - `none` — no animation
   - `pop` — scale from 0.8 to 1
   - `drop` — translate from -20px with fade
   - `slide` — translate from left 40px with fade
   - `crash` — overshoot with shake
   - `fade` — opacity 0 → 1

   The sender picks per-pack (or per-sticker in manifest). For bundled pack, entrance is `pop` for all stickers.

   Respects `prefers-reduced-motion: reduce` → no animation.

7. **Sticker combining** — spec §11.11 says combining is v1.1 (deferred per your earlier decision). Phase I ships send-receive only.

8. **Custom stickers** — deferred to v1.1.

9. **Shared packs** — Phase J (attachments). Phase I only bundled.

10. **Composer trigger** — the emoji button opens the emoji picker; the sticker tab is present. Selecting a sticker inserts it as a special "pending sticker" state in the composer. Send sends it.

    Actually, more standard: stickers send immediately on tap. No composer interaction. Let me go with that.

11. **i18n keys:**
    - `sticker_tab` — "Stickers"
    - `sticker_pack_default` — "Default"
    - `sticker_unknown` — "Unknown sticker"
    - `sticker_alt` — "Sticker: {name}"

**Constraints:**

- Do not allow uploading custom stickers in v1 (deferred).
- Do not allow combining stickers in v1 (deferred).
- Do not require network for bundled stickers.
- Do not autoplay animated stickers (Lottie) in Phase I — send as PNG, use entrance animation on appear. Animated Lottie stickers are a v1.1 refinement.

**Acceptance criteria:**

1. Sticker tab appears in emoji picker.
2. Bundled pack loads from manifest.
3. Tapping a sticker sends it as a message.
4. Receiver renders the sticker from bundled pack.
5. Entrance animation on appear.
6. Reduced-motion skips animation.
7. Alt text for accessibility.
8. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "stickers"
# Playwright:
#   - open emoji picker, switch to sticker tab
#   - tap sticker → assert sends
#   - receiver renders with entrance
```

**Out of scope:**

- Custom sticker upload (v1.1)
- Sticker combining (v1.1)
- Shared sticker packs (Phase J)
- Animated Lottie stickers (v1.1)
- Sticker search/autocomplete

**Notes for future readers:**

Bundled stickers are the low-friction way to add personality to chat without requiring user upload. They're free, consistent, and always available.

The manifest-based approach means a pack can be extended or replaced without code changes. Adding a new pack is: drop files in `public/stickers/<pack-id>/`, add manifest entry, done.

The entrance animation is what gives stickers their "punch." A static image appearing with no transition is boring. A `pop` or `drop` makes the sticker feel alive. This is small CSS but important for perceived quality.

Animated Lottie stickers are deferred because Lottie adds ~100KB of library weight. For v1, static PNGs with entrance animations deliver most of the joy. Animated Lottie can be v1.1 if demand justifies the weight.

The combining feature is deferred — it's a unique feature but complex to implement (multi-select, drag, resize, rotate, canvas render to image attachment). Keep it for v1.1 when the attachment pipeline is stable.

---

## 10. Wave 7 — Edit history

---

### V2-106 Edit history

**Size:** S
**Spec reference:** Client Spec §11.8 (Message editing — "Show original")

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── chat/
│           └── edit-history-sheet.html
```

**Requirements:**

1. **Trigger** — "Show original" in the context menu (available only on edited messages). Opens a sheet with the full edit history.

2. **Data source** — the `message_versions` table (from V2-10). Each edit added a row. Read:
   ```js
   const versions = await storage.query(
     `SELECT version_seq, plaintext, edit_sequence, edited_at
      FROM message_versions
      WHERE message_id = ?
      ORDER BY version_seq ASC`,
     [messageId]
   )
   ```

3. **Sheet layout** — uses `floating.open('sheet', ...)`:
   ```html
   <template id="edit-history-sheet">
     <div class="history">
       <h2>Edit history</h2>
       <ol class="versions">
         <li class="version" data-version-seq="0">
           <span class="version-label">Original</span>
           <span class="version-time">{{ originalTime }}</span>
           <p class="version-text">{{ originalText }}</p>
         </li>
         <li class="version" data-version-seq="1">
           <span class="version-label">Edit 1</span>
           <span class="version-time">{{ edit1Time }}</span>
           <p class="version-text">{{ edit1Text }}</p>
         </li>
         ...
       </ol>
     </div>
   </template>
   ```

4. **Version labels** — "Original", "Edit 1", "Edit 2", etc.

5. **Timestamp** — each version shows when it was edited. Relative time ("2m ago").

6. **Highlight current** — the latest version has a "Current" label or accent color.

7. **Empty state** — if there are no versions (message was edited but versions aren't stored locally — e.g., edit happened before this device was set up), show "Edit history unavailable."

8. **Unsent/deleted interactions:**
   - Unsending the message: edit history is deleted
   - Deleting for me: history preserved locally but hidden with the message
   - Remote delete: history becomes tombstoned

9. **i18n keys:**
    - `edit_history_title` — "Edit history"
    - `edit_history_original` — "Original"
    - `edit_history_version` — "Edit {n}"
    - `edit_history_current` — "Current"
    - `edit_history_unavailable` — "Edit history unavailable"

**Constraints:**

- Do not store edit history for messages the user doesn't own unless the message has been decrypted at multiple versions (which requires seeing each edit arrive).
- Do not show the sheet if there are no versions.

**Acceptance criteria:**

1. Show original action shows only on edited messages.
2. Clicking opens the sheet.
3. Sheet lists all versions in chronological order.
4. Original and current labeled.
5. Timestamps for each version.
6. Empty state when no history.
7. Passes `@axe-core/playwright`.

**Verification steps:**

```bash
pnpm test:batch messaging --grep "edit history"
# Playwright:
#   - edit a message twice
#   - open edit history
#   - assert three versions (original + two edits)
```

**Out of scope:**

- Reverting to a previous version (not in spec)
- Showing diffs between versions

**Notes for future readers:**

The edit history is stored in `message_versions` because each edit is a new encrypted row on the server. Each device decrypts and stores locally. If a device was offline when edits happened, it only has versions from when it was online.

The "Show original" action only appears on edited messages (edit_sequence > 0). Non-edited messages don't have the action.

The sheet closes on backdrop click or Escape, standard floating behavior. Very simple component — mostly data fetching and rendering.

Phase I is nearly complete. Only voice messages, transcription, TTS, and stickers remain — all in Wave 6. Those are the last four features before Phase I closes.

---

## 11. Phase acceptance criteria

The phase is complete when:

1. All 17 tasks have merged and passed their individual acceptance criteria.
2. `client-verification.md` has a Phase I section documenting:
   - Markdown library (snarkdown)
   - Link preview proxy behavior (opt-in)
   - STT models (Moonshine Tiny/Small, Whisper Tiny) with sizes
   - TTS model (Supertonic 3, ~400MB)
   - Sticker pack (default bundled)
   - Emoji picker library
3. Feature checklist against Client Spec §11:
   - Bubble layout ✅ (Phase F)
   - Sending states ✅ (V2-110)
   - Message grouping ✅ (Phase F)
   - Date separators ✅ (Phase F)
   - New messages divider ✅ (V2-112)
   - Scroll behavior ✅ (Phase F)
   - Message context menu ✅ (V2-107)
   - Message editing ✅ (V2-105)
   - Voice messages ✅ (V2-119)
   - Read-aloud (TTS) ✅ (V2-121)
   - Stickers and emoji ✅ (V2-122, V2-123)
   - Link previews ✅ (V2-118)
   - Reply / quote ✅ (V2-109)
   - @mentions ✅ (V2-115)
   - Markdown formatting ✅ (V2-117)
   - Message tombstone ✅ (Phase F)
   - In-thread search ❌ (deferred v1.1)
   - Global search ❌ (deferred v1.1)
   - Disappearing messages ✅ (V2-116)
   - Nicknames (display integration) — Phase F has the store; V2-125 (Phase F) handles editing.
4. End-to-end test passes:
   - Send messages with markdown, links, mentions, replies, edits, reactions, voice
   - Receive on other client with all features working
   - Context menu actions all functional
5. All Playwright tests pass across mobile, tablet, desktop viewports.
6. `pnpm --filter @atoll/app build` succeeds for all six platforms.
7. `@axe-core/playwright` passes on all UI.
8. No regressions to Phase H (MLS still works).

---

## 12. What this unlocks

- **Phase J (Attachments)** — Voice messages transition from local to server-uploaded. Link previews already work; the media pipeline for images/videos is Phase J. Stickers can extend to shared packs.
- **Phase K (Calls + sessions)** — No direct dependency, but the app now has a complete messaging surface for calls to attach to (call system messages, call history in thread).
- **Phase L (Settings)** — Settings can now expose all the configurable features added in Phase I (transcription modes, TTS voices, emoji/sticker preferences).
- **Phase M (Notifications)** — Mentions trigger notifications, typing events feed into notification system, reactions can be shown in notification previews.
- **Phase N (Extensions)** — The full messaging feature set is the substrate for extensions to build on.
- **Phase P (Platform)** — All native capabilities (STT model downloads, TTS voices, voice recording on mobile) can now be integrated with the platform-specific APIs.

The messaging surface is now feature-complete for v1 with two exceptions: attachments (Phase J) and search (v1.1). Everything else — from editing to voice messages to TTS — ships.

---

## 13. Deferred from this phase

- **Search (in-thread and global)** — v1.1 (confirmed earlier).
- **Starring items** — v1.1 (confirmed earlier).
- **Custom stickers** — v1.1 (confirmed earlier).
- **Sticker combining** — v1.1 (confirmed earlier).
- **Advanced curation filters** — v1.1 (confirmed earlier).
- **Multi-select message mode** — not in scope for v1.
- **Message forwarding** — out of scope for v1 per spec §2.3.
- **Message pinning** — out of scope for v1 per spec §2.3.
- **Voice message upload to server** — Phase J. Phase I records and plays back locally.
- **Shared sticker packs** — Phase J (attachments).
- **Animated Lottie stickers** — v1.1 (deferred to reduce bundle size).
- **Real-time transcription during recording** — v1.1 (currently post-recording only).

---

**End of Phase I.**

---

## Ready for Phase J?

Say "yes" and I'll write `10-phase-j-attachments.md`. This phase builds the media pipeline (transcode, thumbnail, metadata strip), C2SP chunked encryption, upload/download flows, attachment rendering for all media types, the attachment composer UI, blob URL lifecycle, and P2P file transfer for files above room limits. Roughly 9 tasks. When Phase J is done, voice messages upload properly, images/videos/files work end-to-end, and P2P fallback handles oversized files.

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: read-state endpoint; X25519 proxies; typing trigger.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- Read state posts `{ room_id, last_read_message_id }` to `/api/v1/users/me/read-state`.
- Reactions, replies, edits and disappearing timers post to their documented endpoints; tests assert
  exact paths and payloads.
- Link preview and extension proxy use X25519 ECDH envelopes
  `{ ephemeral_pubkey, nonce, ciphertext }` via `src/lib/x25519-envelope.js`, with distinct HKDF
  contexts (`link-preview-v1` / `extension-proxy-v1`). No RSA is used.
- The §4.4 overlay components (context menu, hover bar, edit history, reactions picker) already exist
  in `@atoll/ui`; composing them into the router outlet is remaining UI work, not a logic blocker.
- E2EE message send/receive remains V2-204 in Phase H; list anchoring remains gated by V2-V-01/02.
