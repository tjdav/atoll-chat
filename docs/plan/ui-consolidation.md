# UI consolidation: @atoll/ui and @atoll/app

Generated from the component inventory on 2026-12-18. Companion to the
"Shared-component consolidation" entry in `conformance-worklist.md`.

## Finding

- `packages/ui` has **114 components**; `packages/app` has **74**.
- The app consumes `@atoll/ui` for **CSS only** (`styles/tokens.css` and
  `styles/base.css` are copied at build time). **No app surface imports a
  single `@atoll/ui` component.**
- The ui components are design-gallery mocks: they render hardcoded content
  and are driven by the `packages/design` screens. The app components are the
  real, plugin-aware implementations.
- 40+ app components have a direct ui counterpart. The ui side is always much
  smaller (16-110 lines) than the app side (58-1736 lines):

| App component | UI counterpart | App lines | UI lines |
|---|---|---|---|
| `app-auth-login` | `auth-login` | 254 | 110 |
| `app-auth-register` | `auth-register` | 342 | 97 |
| `app-auth-recover` | `auth-recover` | 159 | 55 |
| `app-auth-recovery-codes` | `auth-recovery-codes` | 127 | 60 |
| `app-auth-username-save` | `auth-username-save` | 115 | 59 |
| `app-auth-account-state` | `auth-account-state` | 78 | 37 |
| `app-auth-instance-modal` | `auth-instance-select` | 161 | 69 |
| `calls-history-view` | `calls-history` | 240 | 54 |
| `calls-in-call-view` | `calls-in-call` | 391 | 85 |
| `calls-incoming-modal` | `calls-incoming` | 105 | 40 |
| `calls-pip-banner` | `calls-pip` | 199 | 40 |
| `calls-pre-call-modal` | `calls-pre-call` | 183 | 39 |
| `chat-composer-bar` | `chat-composer` | 1125 | 74 |
| `chat-room-list` | `chat-conversation-list` | 278 | 87 |
| `chat-edit-history-modal` | `chat-edit-history` | 77 | 44 |
| `chat-thread-view` | `chat-message-thread` | 1736 | 106 |
| `chat-emoji-picker` | `chat-reactions-picker` | 123 | 37 |
| `documents-list-view` | `curation-documents` | 173 | 50 |
| `document-detail-view` | `curation-document-detail` | 182 | 54 |
| `links-list-view` | `curation-links` | 150 | 46 |
| `link-detail-view` | `curation-link-detail` | 210 | 48 |
| `media-grid-view` | `curation-media-grid` | 326 | 54 |
| `media-viewer-panel` | `curation-media-viewer` | 264 | 54 |
| `settings-blocked-modal` | `modal-blocked-users` | 104 | 22 |
| `settings-delete-account-modal` | `modal-delete-account-confirm` | 58 | 21 |
| `settings-devices-modal` | `modal-devices-list` | 450 | 26 |
| `settings-password-modal` | `modal-password-change` | 129 | 20 |
| `settings-recovery-modal` | `modal-recovery-codes-regenerate` | 93 | 16 |
| `profile-edit-view` | `modal-profile-edit` | 62 | 28 |
| `chat-room-create` | `room-create` | 221 | 50 |
| `chat-room-delete-modal` | `room-delete` | 132 | 39 |
| `chat-room-invite-modal` | `room-invite` | 295 | 43 |
| `chat-room-members-modal` | `room-member-list` | 526 | 43 |
| `chat-room-nicknames-modal` | `room-nicknames` | 111 | 35 |
| `chat-room-settings-modal` | `room-settings` | 759 | 92 |
| `chat-room-transfer-modal` | `room-transfer` | 112 | 53 |
| `hangouts-create-modal` | `session-create` | 126 | 42 |
| `hangouts-full-view` | `session-full` | 242 | 43 |
| `hangouts-list-view` | `session-list` | 136 | 45 |
| `hangouts-strip-banner` | `session-strip` | 179 | 33 |

Plus the settings sections: `settings-section-*` (app) mirror
`settings-*` (ui) for account, appearance, calls, chats, extensions, media,
notifications, privacy, read-aloud, sign-out and transcription.

## Why it happened

The rebuild started from the design gallery: each spec screen became a static
ui component, and the app then grew its own functional components from the
same designs. Neither side was ever retired, so the markup exists twice and
the two drift (e.g. the ui calls-incoming hardcodes "Alice Morgan"; the app one
has real caller data and a countdown).

## Recommended direction

Consolidate **incrementally, with the app as the source of truth for behavior**
and `@atoll/ui` as the presentational layer:

1. For one pair at a time, move the app template into the ui component as a
   dumb surface: primitive attributes for text, slots for content, and
   `CustomEvent`s for actions. The app wrapper keeps all plugin wiring
   (refs, settings, router, i18n) and listens to the events.
2. The design gallery then renders the same component with mock data, so the
   gallery stops being a parallel implementation.
3. Keep the `c-*` utility classes and tokens where they are - those are
   already shared and used everywhere.

### Suggested order (low risk to high)

1. **Modals** - `settings-blocked-modal` / `modal-blocked-users`,
   `settings-delete-account-modal`, `settings-password-modal`,
   `settings-recovery-modal`, `settings-devices-modal`, `profile-edit-view`.
   Small surfaces, clear actions, easy gallery states.
2. **Calls** - history, incoming, pre-call, in-call, PiP. The ui mocks are
   close to the real screens and self-contained.
3. **Hangouts/sessions** - create, list, full, strip.
4. **Curation** - documents, links, media grid and viewer.
5. **Chat** - composer, thread, room list, settings. Largest and most
   behavior-heavy; do these last and in slices.
6. **Auth** - the app auth pages have their own flow components; consolidate
   after the in-app surfaces.

### Not recommended

- A big-bang migration: it touches every Playwright selector in both suites.
- Deleting the ui mocks first: the design gallery is the only visual reference
  for the shared layer.

## Tracking

Each consolidation PR should: move one pair, keep both test suites green,
regenerate `packages/design/INVENTORY.md`, and update this document by
marking the pair done.

Known constraints (found on `session-create`):

- Attribute bindings work on content slotted **one level deep** (a direct child
  of the shared component - verified updating `data-probe` from `empty` to
  `populated`), but are dropped when the content passes through **two**
  component boundaries (verified: a button slotted into `calls-history` ->
  `ui-panel` never received its `aria-label`). Prefer moving value-bearing
  markup into the shared template, or keep slotted content one level deep.
- A getter must not read a state key of the same name (`initialName: ({ state })
  => state.initialName`): Coralite treats it as a circular dependency and
  latches the component, so later state changes stop re-rendering. Rename one
  side.
- Getters (and `server`/`client` code) must not close over module-level
  variables: the script is serialized without module scope, so the reference
  throws during the first render - and because the runtime's init promise is
  not awaited, the only symptom is that `client()` never runs. Inline the value.

## Progress

- [x] `calls-incoming` - the shared component now owns the incoming-call
  presentation (caller/room/variant/labels as attributes, `call-accept`,
  `call-decline`, `call-message` events) and `calls-incoming-modal` composes it
  with only the ring timer and call/router wiring (2026-12-18).
- [x] The modal family - `ui-modal` is the single modal surface in the app
  (settings, chat room family, hangouts, instance select, edit history,
  profile, safety number) and `ui-modal-body` is deleted. The remaining
  `modal-*` components are gallery-only design references (2026-12-18).

## Pair notes (2026-12-18)

Examined after the first migration; each needs a small API decision before it
can be moved:

- `calls-history` - the app builds rows with `lists.bind` into three group
  containers and keeps the empty state in `ui-panel`'s `empty` slot. The shared
  component needs slots for the three groups and a decision on how the empty
  state is forwarded (slot forwarding into another component's named slot is
  not used anywhere yet, so it needs a spike).
- `calls-pip` - the app attaches drag/resize pointer handlers to the window and
  its resize handle. Moving the chrome into the shared component requires a
  pointer-event API (or exposing parts) so the app can keep the interaction.
- `calls-pre-call` - the app owns a live camera preview and a room datalist.
  The shared component needs a self-view slot, toggle state attributes and
  toggle/cancel/submit events.
- `calls-in-call` - same interaction problem as PiP (media elements and layout
  controls are app-owned); start from the control bar only.
- The modal family (`settings-*` vs `modal-*`) is the lowest-risk block: the
  shared component can take a title, body slot, confirm word/labels and emit
  confirm/cancel events while the app keeps the auth/storage work.

- [x] `calls-pre-call` - the shared surface owns the layout, labels and icon
  toggles; the app fills the self-view and room-field slots and keeps the
  preview and call logic (2026-12-18).
- [x] `calls-history` - the shared component owns the panel and the empty
  state; the app supplies the header action and the three group containers
  (2026-12-18).
- [x] `calls-in-call` - the control bar only: the shared component owns the
  five controls (state, labels, icons) and emits toggle/minimize/end events;
  the app fills the top and stage slots with its live media and layout
  (2026-12-18).
- [x] `calls-pip` - the shared window owns the chrome and the generic
  drag/resize/snap interaction (decided like `ui-modal`'s focus trap: it is
  primitive behavior with no domain knowledge); the app supplies the media
  slot, the labels and the call actions (2026-12-18).
- [x] `session-create` - the shared component owns the modal, the form
  fields, the disclosure and the icon picker; the app supplies the labels
  and initial values and handles `session-submit` (2026-12-18).
- [x] `session-list` - the app already composed the shared panel for the
  list surface; this pass localized the empty state through `empty-heading`/
  `empty-body` (2026-12-19).
- [x] `session-full` - the shared surface owns the header, stage, disclosure
  and controls with `session-*` events; the app fills the grid slot with its
  media tiles and keeps the session state and routing (2026-12-19).
- [x] `session-strip` - the shared bar owns the active controls, the
  disclosure and the passive-strip container; the app fills the sessions slot
  with its rows and handles the `session-*` events (2026-12-19).
- [x] `curation-documents` - the shared surface owns the panel, the add
  action and the search bar, with a list slot and attribute-driven empty
  state; the app keeps the data, the file upload and the grouping
  (2026-12-19).
- [x] `curation-document-detail` - the shared surface owns the panel, the
  metadata, the preview slot, the hint and the action bar; the app keeps the
  preview rendering, the storage and the routing (2026-12-19).
- [x] `curation-links` - the shared surface owns the panel, the preview
  badge and the search bar, with a list slot and attribute-driven empty
  state; the app keeps the data and the grouping (2026-12-19).
- [x] `curation-link-detail` - the shared surface owns the panel, the preview
  card (including the image privacy gate), the derived host/path and the
  action bar; the app keeps the preview fetch, the clipboard and the routing
  (2026-12-19).
- [x] `curation-media-grid` - the shared surface owns the panel, toolbar,
  filters, preview and empty state; the app keeps the data, filter state,
  preview blobs and upload (2026-12-19).
- [x] `curation-media-viewer` - the shared surface owns the panel, the stage
  chrome, the zoom controls, the thumbnail container and the action bar; the
  app keeps the preview blob, neighbours, gestures and storage (2026-12-19).
- [x] `chat-conversation-list` - the shared surface owns the panel, header
  action, search bar and empty state; the app keeps the rows, data, drag
  reorder and routing (2026-12-19).
- [x] `chat-composer` - the shared component owns the composer chrome (context
  strip, widget slots, input row and action buttons) while the app keeps the
  textarea, voice recorder, widgets, drafts and send logic (2026-12-19).
- [x] `room-nicknames` - the shared component owns the modal, intro, member
  slot, empty text and status, with a `nicknames-save` event; the app keeps
  the member data, rows and save (2026-12-19).
- [x] `room-delete` - the shared surface composes `ui-modal` and owns the
  callout, room name, inline leave/delete confirms, status and footer leave
  action with `room-*-confirm` events; the app keeps the metadata,
  permissions and destructive calls (2026-12-19).
- [x] `room-transfer` - the shared surface composes `ui-modal` and owns the
  intro, member slot, status and cancel/accept footer actions with
  `transfer-*` events; the app keeps the member loading, selection and
  ownership calls (2026-12-19).
- [x] `room-invite` - the shared surface composes `ui-modal` and owns the
  intro, create action, status, invites slot and back footer with
  `invite-*` events; the app keeps the invite rows, row state and the
  invite API calls (2026-12-19).
- [x] `chat-edit-history` - the shared surface composes `ui-modal` and owns
  the intro, versions slot and back action with an `edit-history-done`
  event; the app keeps loading the versions and the live message
  (2026-12-19).
- [x] `room-create` - the shared surface composes `ui-modal` and owns the
  member lookup row, hint, error line, selected-members fallback and the
  invite-via-link footer with `room-*` events; the app keeps the name field,
  chips, member resolution and room creation (2026-12-19).
- [x] `room-member-list` - the shared surface composes `ui-modal` and owns
  the status line, add-member form, members slot, empty text and back footer
  with `member-*` events; the app keeps the grouped rows, row actions,
  permissions and member calls (2026-12-19).
- [x] `auth-login` - the shared surface owns the whole sign-in layout and
  derives the message/submit state from `status`, with `auth-submit` and
  `auth-biometric` events; the app keeps the OPAQUE login, instance switching
  and biometric unlock (2026-12-19).
- [x] `auth-recover` - the shared surface owns the recovery layout, fields and
  message/submit state (`status`), with an `auth-submit` event; the app keeps
  the OPAQUE recovery flow (2026-12-19).
- [x] `auth-account-state` - the shared surface owns the account-state layout
  with an `auth-start-over` event; the app keeps the state parsing and the
  local sign-out (2026-12-19).
- [x] `auth-username-save` - the shared surface owns the warning, username
  card, copy/download actions, helper, confirm field and continue action with
  `username-*` events; the app keeps the pending username, clipboard/download
  helpers, matching and navigation (2026-12-19).
- [x] `auth-recovery-codes` - the shared surface owns the title, warning,
  codes slot, download/copy actions, confirm field and continue action with
  `codes-*` events; the app keeps the codes, numbering, helpers, matching and
  navigation (2026-12-19).
- [x] `auth-instance-select` - the shared picker owns the scrim, header,
  current-instance badge, host field, saved list slot, warning and footer
  with `instance-*` events; the app keeps the instance module, saved list,
  validation and capabilities refresh (2026-12-19).
- [x] `auth-register` - the shared surface owns the registration layout with
  a fields slot and an `auth-submit` event; the app keeps the invite prefill,
  altcha widget, username modes, theme/candidates and the OPAQUE registration
  (2026-12-19).
- [x] `room-settings` - the shared surface composes `ui-modal` and owns the
  profile header, permission hint and the action rows with
  `room-settings-action`/`-done` events; the app keeps the room data,
  permissions, toggles and sub-dialogs in the default slot (2026-12-19).
- [x] `chat-message-thread` - the shared frame owns the section, scroller
  wrapper, toast, jump-to-latest FAB and typing indicator with
  attribute-driven state and `jump-latest`/`toast-dismiss` events; the app
  slots its scroller and keeps the rendering, pagination, scroll pinning and
  message actions (2026-12-19).
