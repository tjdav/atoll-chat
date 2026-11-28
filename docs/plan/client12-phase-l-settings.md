# Phase L — Settings

**File:** `spec/phases/12-phase-l-settings.md`
**Tasks:** 4
**Purpose:** Build the full Settings surface with all v1-configurable options. This is where every preference scattered across Phases F–K gets a proper home. It also finalizes auth flows (password change, recovery regeneration, device management, session revocation, account deletion) that earlier phases stubbed.
**Dependencies:** Phase K merged. All features are functional. Every preference key referenced in this phase is already consumed by the feature that reads it.

---

## 1. Phase outcome

When Phase L is done, a user can:

1. Open Settings from the rail (desktop) or bottom nav (mobile).
2. Navigate sections: Account, Privacy, Notifications, Chats, Media & Storage, Transcription, Read Aloud, Calls, Appearance, Extensions, Sign-out.
3. Change their display name and avatar.
4. Change their password.
5. Regenerate their recovery codes.
6. See all their devices and revoke individual ones.
7. Enable biometric unlock (if available on device).
8. Configure read receipts, typing indicators, notification previews.
9. Toggle screen lock and set its timeout.
10. Manage blocked users.
11. Configure emergency wipe.
12. Manage notification sounds and vibrations per room.
13. Set font size, chat theme defaults, voice playback speed.
14. Set transcode quality and metadata stripping for media.
15. Configure STT modes and download/delete STT models.
16. Configure TTS voice, speed, and download/delete TTS voices.
17. Set default call mode and video quality.
18. Change theme (light/dark/auto), accent color, wallpaper, language.
19. Toggle reduced motion, sticker animations.
20. See installed extensions and toggle their enabled state.
21. Log out (session cleared, local data preserved).
22. Log out and clear data (everything wiped).
23. Delete their account.

Every settings row reads from and writes to `user_preferences` (synced) or `secureStorage`/`_meta`/local tables (device-local) depending on the row.

**Scope note:** This phase delivers 11 sections plus Account sub-views. The original plan called for 3 M-sized tasks. Honest scope is 1 M + 3 L. This is documented as a deviation from the plan and reflected in the acceptance criteria (each L task may be split further during task authoring).

---

## 2. Prerequisites

From Phase C:

- **V2-04** — Preferences plugin (read/write/subscribe with `_system:` prefix support)
- **V2-02b** — Secure storage plugin (biometric enrollment, screen lock secret)
- **V2-01** — Auth plugin (password change, recovery regeneration, logout)
- **V2-03** — Sync plugin (for device list, session list)

From Phase D:

- **V2-11** — Floating controller (for modals)
- **V2-15a-d** — All primitives
- **V2-15c** — `ui-sheet`, `ui-toast`, `ui-tooltip`

From Phase F:

- **V2-49** — Messenger shell (rail, panels)
- **V2-07** — Router (`?rail=settings&detail=settings-section&id=<section>`)

From external:

- `GET /users/me`, `PATCH /users/me`, `DELETE /users/me`
- `GET /users/me/devices`, `DELETE /users/me/devices/:id`
- `GET /users/me/sessions`, `DELETE /users/me/sessions/:id`
- `POST /auth/logout` (single and all-sessions variants)
- `POST /users/me/avatar`
- All other preferences consume `user_preferences` (already functional)
- Capabilities: `storage_backend`, `storage_presign_supported`, `preferences_max_encrypted_bytes`, `edit_window_seconds`, `sessions_enabled`

From Phase I:

- **V2-120** — Transcription (downloaded STT models list, delete model)
- **V2-121** — TTS (downloaded voices list, delete voice)

From Phase J:

- **V2-79** — Media pipeline (transcode quality setting is consumed here)
- **V2-85** — Blob cache (storage usage reporting, clear cache)

From Phase K:

- **V2-62** — Call plugin (default call mode)
- **V2-51** — Biometric plugin (availability check)

---

## 3. Wave structure

**Wave 1** — Settings shell and primitives (1 task, gates everything):

- V2-94 Settings shell + shared primitives + settings plugin (M)

**Wave 2** — Sections part 1 (3 tasks, parallel, depend on V2-94):

- V2-95 Account + Privacy + Notifications sections (L)
- V2-96 Chats + Media + Transcription + Read Aloud sections (L)
- V2-97 Calls + Appearance + Extensions + Sign-out sections (L)

---

## 4. Wave 1 — Settings shell

---

### V2-94 Settings shell + shared primitives + settings plugin

**Size:** M
**Spec reference:** Client Spec §17 (Settings), §4.2 (In-page routing)

**Deliverables:**

```
packages/app/
├── src/
│   ├── extensions/
│   │   └── core.settings/
│   │       ├── index.js
│   │       ├── list.html                     (section navigation)
│   │       └── detail.html                   (renders a section)
│   ├── components/
│   │   ├── settings/
│   │   │   ├── settings-shell.html
│   │   │   ├── settings-section-list.html
│   │   │   ├── settings-row.html
│   │   │   ├── settings-toggle-row.html
│   │   │   ├── settings-select-row.html
│   │   │   ├── settings-link-row.html
│   │   │   ├── settings-danger-row.html
│   │   │   └── settings-section.html         (group container with header)
│   └── plugins/
│       └── settings-plugin.js
```

**Requirements:**

1. **Settings plugin** — bridges `user_preferences` (`_system:*` keys) to `store.settings`:

   ```js
   const SYSTEM_KEYS = {
     theme: { key: '_system:theme', default: 'auto' },
     accentColor: { key: '_system:accentColor', default: 'default' },
     wallpaper: { key: '_system:wallpaper', default: null },
     reducedMotion: { key: '_system:reducedMotion', default: false },
     stickerAnimations: { key: '_system:stickerAnimations', default: true },
     language: { key: '_system:language', default: 'en' },
     readReceipts: { key: '_system:readReceipts', default: true },
     typingIndicators: { key: '_system:typingIndicators', default: true },
     messagePreview: { key: '_system:messagePreview', default: true },
     pushNotifications: { key: '_system:pushNotifications', default: true },
     pushSound: { key: '_system:pushSound', default: true },
     pushVibration: { key: '_system:pushVibration', default: true },
     fontSize: { key: '_system:fontSize', default: 'base' },
     defaultChatTheme: { key: '_system:defaultChatTheme', default: 'default' },
     enterToSend: { key: '_system:enterToSend', default: null },   // null = platform default
     voiceAutoPlay: { key: '_system:voiceAutoPlay', default: false },
     voicePlaybackSpeed: { key: '_system:voicePlaybackSpeed', default: 1.0 },
     draftMessages: { key: '_system:draftMessages', default: true },
     autoDownloadMedia: { key: '_system:autoDownloadMedia', default: true },
     autoDownloadDocs: { key: '_system:autoDownloadDocs', default: false },
     transcodeQuality: { key: '_system:transcodeQuality', default: 'balanced' },
     stripMetadata: { key: '_system:stripMetadata', default: true },
     autoTranscribeVoice: { key: '_system:autoTranscribeVoice', default: false },
     showTranscript: { key: '_system:showTranscript', default: true },
     transcriptionMode: { key: '_system:transcriptionMode', default: 'fast' },
     transcriptionLanguage: { key: '_system:transcriptionLanguage', default: 'auto' },
     readAloudDefault: { key: '_system:readAloudDefault', default: false },
     readAloudVoice: { key: '_system:readAloudVoice', default: 'en-US-natural' },
     readAloudSpeed: { key: '_system:readAloudSpeed', default: 1.0 },
     readAloudAutoRead: { key: '_system:readAloudAutoRead', default: false },
     defaultCallMode: { key: '_system:defaultCallMode', default: 'voice' },
     ringtone: { key: '_system:ringtone', default: 'default' },
     videoQuality: { key: '_system:videoQuality', default: 'balanced' },
     showCallsTab: { key: '_system:showCallsTab', default: true }
   }
   ```

   The plugin:
   - `client.init`: reads all preferences, populates `store.settings.*`
   - Subscribes to preference changes: updates `store.settings.*` when the value changes from another device
   - Exposes `settings.get(key)` (reads from store, sync) and `settings.set(key, value)` (writes to preferences, async)

   ```js
   export default definePlugin({
     name: 'settings',
     client: {
       init: async ({ preferences, store, signal }) => {
         for (const [name, { key, default: def }] of Object.entries(SYSTEM_KEYS)) {
           const value = await preferences.get(key)
           store.settings[name] = value ?? def
           const unsub = preferences.subscribe(key, (newValue) => {
             store.settings = { ...store.settings, [name]: newValue ?? def }
           })
           signal.addEventListener('abort', unsub)
         }
       },
       context: async () => (instanceContext) => ({
         settings: {
           get: (name) => instanceContext.store.settings[name],
           set: async (name, value) => {
             const def = SYSTEM_KEYS[name]
             if (!def) throw new Error(`Unknown setting: ${name}`)
             await instanceContext.preferences.set(def.key, value)
             // Preference subscriber updates store; no direct store write needed
           },
           keys: () => Object.keys(SYSTEM_KEYS)
         }
       })
     }
   })
   ```

   **Device-local settings** (screen lock, biometrics, blocked users) do NOT go through this plugin. They use `secureStorage`, `_meta`, or local tables. See specific sections.

2. **`<settings-shell>`** — the container for the current section:

   ```html
   <template id="settings-shell">
     <div class="settings-shell" data-viewport="{{ viewportClass }}">
       <header class="settings-header">
         <h1 class="settings-title">{{ title }}</h1>
       </header>
       <main class="settings-content" ref="content"></main>
     </div>
   </template>
   ```

   Behavior:
   - Renders in Panel 3 (desktop)
   - Full-screen push (mobile)
   - The `<main>` slot receives the current section component

3. **`<settings-section-list>`** — the section navigation (Panel 2 on desktop, top tabs on mobile):

   ```html
   <template id="settings-section-list">
     <nav class="sections" role="navigation" aria-label="Settings sections">
       <ul class="section-items" ref="items"></ul>
     </nav>
   </template>
   ```

   Sections built in `client()`:
   ```js
   const SECTIONS = [
     { id: 'account', label: 'Account', icon: 'user' },
     { id: 'privacy', label: 'Privacy', icon: 'shield' },
     { id: 'notifications', label: 'Notifications', icon: 'bell' },
     { id: 'chats', label: 'Chats', icon: 'chat-round' },
     { id: 'media', label: 'Media & Storage', icon: 'gallery' },
     { id: 'transcription', label: 'Transcription', icon: 'microphone' },
     { id: 'read-aloud', label: 'Read Aloud', icon: 'volume-high' },
     { id: 'calls', label: 'Calls', icon: 'phone' },
     { id: 'appearance', label: 'Appearance', icon: 'palette' },
     { id: 'extensions', label: 'Extensions', icon: 'puzzle' },
     { id: 'signout', label: 'Sign out', icon: 'logout' }
   ]
   ```

   Each item is a `<settings-link-row>` variant rendered as navigation. Clicking navigates to `?rail=settings&detail=settings-section&id=<section>`.

4. **Row primitives:**

   **`<settings-row>`** — basic row:
   ```html
   <template id="settings-row">
     <div class="row" role="listitem">
       <div class="row-icon" hidden="{{ noIcon }}">
         <ui-icon name="{{ iconName }}" size="sm"></ui-icon>
       </div>
       <div class="row-content">
         <span class="row-label">{{ label }}</span>
         <span class="row-hint" hidden="{{ noHint }}">{{ hint }}</span>
       </div>
       <div class="row-value" hidden="{{ noValue }}">
         <span class="value-text">{{ value }}</span>
       </div>
       <slot name="action"></slot>
     </div>
   </template>
   ```

   **`<settings-toggle-row>`** — row with a toggle:
   ```html
   <template id="settings-toggle-row">
     <label class="row-toggle">
       <div class="row-content">
         <span class="row-label">{{ label }}</span>
         <span class="row-hint" hidden="{{ noHint }}">{{ hint }}</span>
       </div>
       <input
         type="checkbox"
         ref="toggle"
         checked="{{ checked }}"
         disabled="{{ disabled }}"
         role="switch"
       >
     </label>
   </template>
   ```

   Emits `change` with `{ checked }` on toggle. Honors `signal` for cleanup.

   **`<settings-select-row>`** — row with a dropdown:
   ```html
   <template id="settings-select-row">
     <button class="row-select" ref="btn">
       <div class="row-content">
         <span class="row-label">{{ label }}</span>
         <span class="row-hint" hidden="{{ noHint }}">{{ hint }}</span>
       </div>
       <div class="row-value">
         <span class="value-text">{{ displayValue }}</span>
         <ui-icon name="chevron-right" size="sm"></ui-icon>
       </div>
     </button>
   </template>
   ```

   Clicking opens `floating.open('dropdown', ...)` with the options. Emits `change` with `{ value }` on selection.

   **`<settings-link-row>`** — row that navigates or opens a modal:
   ```html
   <template id="settings-link-row">
     <button class="row-link" ref="btn">
       <div class="row-icon" hidden="{{ noIcon }}">
         <ui-icon name="{{ iconName }}" size="sm"></ui-icon>
       </div>
       <div class="row-content">
         <span class="row-label">{{ label }}</span>
         <span class="row-hint" hidden="{{ noHint }}">{{ hint }}</span>
       </div>
       <div class="row-value" hidden="{{ noValue }}">
         <span class="value-text">{{ value }}</span>
       </div>
       <ui-icon name="chevron-right" size="sm"></ui-icon>
     </button>
   </template>
   ```

   `on-select` callback provided via `client()` (the settings section wires up the action).

   **`<settings-danger-row>`** — destructive action row:
   ```html
   <template id="settings-danger-row">
     <button class="row-danger" ref="btn">
       <div class="row-content">
         <span class="row-label">{{ label }}</span>
         <span class="row-hint" hidden="{{ noHint }}">{{ hint }}</span>
       </div>
     </button>
   </template>
   ```

   Styles the label in `--danger` color.

   **`<settings-section>`** — group container:
   ```html
   <template id="settings-section">
     <section class="section" role="list">
       <h2 class="section-header" hidden="{{ noHeader }}">{{ header }}</h2>
       <div class="section-rows" ref="rows"></div>
       <p class="section-footer" hidden="{{ noFooter }}">{{ footer }}</p>
     </section>
   </template>
   ```

5. **`core.settings` extension registration:**

   ```js
   export default defineExtension({
     id: 'core.settings',
     label: 'Settings',
     rail: {
       icon: { name: 'settings' },
       order: 30,
       mobile: { placement: 'bottom', order: 30 }
     },
     list: {
       route: 'settings',
       title: 'Settings',
       component: 'settings-section-list',
       actions: []
     },
     detail: {
       route: 'settings-section',
       title: (ctx) => SECTION_TITLES[ctx.selection?.id] ?? 'Settings',
       component: 'settings-detail',
       surfaces: ['panel'],
       defaultSurface: 'panel'
     }
   })
   ```

   `<settings-detail>` (from V2-95/96/97) dispatches to the correct section component based on `route.id`.

6. **Route handling:**
   - `?rail=settings` → shows section list, no detail (desktop: section list in Panel 2, empty Panel 3)
   - `?rail=settings&detail=settings-section&id=account` → renders account section
   - Mobile: `?rail=settings` shows section list full-screen; navigating pushes to section view

7. **i18n keys:**
   - `settings_title` — "Settings"
   - Section titles (11 keys)
   - `settings_back` — "Back"

**Constraints:**

- Do not implement any section content here. Only the shell and primitives.
- Do not add a search bar — search is deferred to v1.1.
- Do not persist settings in `store` only. Settings always go through `user_preferences` (or the specific device-local mechanism).
- Do not expose `_system:` prefixed keys directly to components. They use `settings.get(name)` with the friendly name.
- Do not use `_system:` for device-local settings (screen lock, biometrics, blocked users). Those use secureStorage/meta/local tables.

**Acceptance criteria:**

1. Settings rail entry appears on desktop and mobile.
2. Clicking opens the section list.
3. Selecting a section renders the section content (empty placeholder for now).
4. Deep link `?rail=settings&detail=settings-section&id=account` renders the account section.
5. All row primitives render correctly.
6. Toggle rows emit change events.
7. Select rows open dropdowns.
8. Link rows call the on-select handler.
9. Danger rows style correctly.
10. Settings plugin loads preferences on init.
11. Setting a preference updates `store.settings.*` reactively.
12. Passes `@axe-core/playwright`.
13. Screenshots at mobile, tablet, desktop, both themes.

**Verification steps:**

```bash
pnpm test:batch settings --grep "shell"
# Playwright:
#   - click settings rail → assert section list
#   - click section → assert content renders
#   - deep link → assert correct section
#   - toggle a row → assert preference written
#   - toggle from another context → assert sync
```

**Out of scope:**

- Any section content (V2-95, V2-96, V2-97)
- Search bar (v1.1)
- Starred items section (v1.1)
- Admin section (v1.1)
- Kiko section (v2)

**Notes for future readers:**

The settings plugin solves a real problem: settings are stored as encrypted preferences (async, synced) but components need reactive sync reads. Bridging the two via `store.settings` makes components simple.

The distinction between synced and device-local settings matters. Screen lock is device-local because different devices may have different lock states. Blocked users is device-local because it's a personal decision that doesn't need to propagate. Biometric enrollment is device-local because it's tied to hardware.

Settings writes go through `settings.set(name, value)`. This writes to preferences (encrypted, synced), which triggers the subscribe callback, which updates `store.settings`. The store update triggers component re-render. One path, no bypassing.

---

## 5. Wave 2 — Sections

---

### V2-95 Account + Privacy + Notifications sections

**Size:** L
**Spec reference:** Client Spec §17.1, §17.2, §17.3

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── settings/
│           ├── sections/
│           │   ├── settings-account.html
│           │   ├── settings-privacy.html
│           │   └── settings-notifications.html
│           └── modals/
│               ├── edit-profile-modal.html
│               ├── change-password-modal.html
│               ├── regenerate-recovery-modal.html
│               ├── device-list-modal.html
│               ├── blocked-users-modal.html
│               └── emergency-wipe-modal.html
```

**Requirements:**

1. **Account section** (`settings-account.html`):
   - Profile row → opens `<edit-profile-modal>`
   - Password row → opens `<change-password-modal>`
   - Recovery codes row → opens `<regenerate-recovery-modal>`
   - Devices row → opens `<device-list-modal>`
   - Biometric unlock row (toggle) → gated on `biometrics.isAvailable()`
   - Passkeys row → disabled with "Coming in v1.1"

   **`<edit-profile-modal>`:**
   - Display name input (pre-filled with current, encrypted before save)
   - Avatar upload (crop to 1:1, upload via `POST /users/me/avatar`)
   - Username shown read-only with "Generated" badge if generated
   - Save button → `PATCH /users/me { encrypted_display }` + avatar upload if changed
   - Uses `display_name_key` derived from auth token for encryption

   **`<change-password-modal>`:**
   - Current password field
   - New password field
   - Confirm new password field
   - Submit → calls `auth.changePassword(currentPassword, newPassword)` (needs to be added to auth plugin)
   - On success: revokes all other sessions (per spec §16.9), shows toast, closes modal
   - On failure: inline error

   **`<regenerate-recovery-modal>`:**
   - Warning: "This will invalidate all existing recovery codes."
   - Confirm button
   - On confirm: `POST /auth/recover/regenerate` (server endpoint) or calls through `auth.regenerateRecoveryCodes()`
   - Shows new codes in the same format as registration
   - Mandatory download + confirm third code (reuses the recovery codes flow from V2-48b)

   **`<device-list-modal>`:**
   - Fetches `GET /users/me/devices`
   - Lists each device: name (decrypted with `device_name_key`), platform icon, last seen, current device indicator
   - Revoke button per non-current device → `DELETE /users/me/devices/:id`
   - Revoking current device: disallowed (would break the app)

   **Biometric toggle:**
   - If available: toggle enrolls/unenrolls
   - Enroll calls `biometrics.enroll('Enable biometric unlock')` — stores a secret via biometric-gated keychain
   - Unenroll clears the biometric-gated secret

   **`<blocked-users-modal>`:** — see Privacy below.

2. **Privacy section** (`settings-privacy.html`):
   - Read receipts toggle → `settings.set('readReceipts', value)` (syncs to V2-113)
   - Typing indicators toggle → `settings.set('typingIndicators', value)` (syncs to V2-114)
   - Message preview in notifications toggle → `settings.set('messagePreview', value)`
   - Screen lock toggle (device-local) → reads/writes `secureStorage.get('screenLockEnabled')`
   - Screen lock timeout select → `secureStorage.set('screenLockTimeout', minutes)` (1, 5, 30, immediately)
   - Blocked users row → opens `<blocked-users-modal>`
   - Emergency wipe row → opens `<emergency-wipe-modal>`

   **`<blocked-users-modal>`:**
   - Fetches blocked users from local `blocked_users` table
   - Lists with profile, name, unblock button
   - Add blocked user button → search modal that lists room members, select to block
   - Blocked users can't message (their messages are hidden or marked)
   - Blocking is silent — the blocked user isn't notified

   **`<emergency-wipe-modal>`:**
   - Configure trigger: specific PIN sequence, biometric failure count, or manual
   - On trigger: wipes all local data (SQLite, secureStorage, Cache), logs out
   - Confirm with a warning about data loss

3. **Notifications section** (`settings-notifications.html`):
   - Push notifications toggle → `settings.set('pushNotifications', value)`
   - Sound toggle → `settings.set('pushSound', value)`
   - Vibration toggle → `settings.set('pushVibration', value)`
   - Per-room notification overrides row → link that navigates to `?rail=chat` with a filter (or opens a modal listing rooms with current overrides)
   - Muted rooms row → opens a modal listing muted rooms with unmute buttons

   **Note:** The per-room overrides and muted rooms UIs are minimal in Phase L. The full notification management (Phase M) provides the complete flow. Phase L just exposes the entry points.

4. **i18n keys:** ~40 keys covering all rows, modals, and errors.

**Constraints:**

- Do not implement the biometric enrollment logic beyond calling the biometric plugin. Phase P wires the native side.
- Do not implement emergency wipe's actual data destruction logic here. The trigger configuration is stored; the wipe is executed by the auth plugin on trigger detection (Phase P).
- Do not allow regenerating recovery codes without confirming old codes will be invalidated.
- Do not allow revoking the current device.
- Do not sync screen lock state. It's per-device by design.

**Acceptance criteria:**

1. Account section renders all rows.
2. Profile editing works end-to-end (display name + avatar).
3. Password change revokes other sessions.
4. Recovery code regeneration shows new codes and requires confirmation.
5. Device list shows all devices with correct current device indicator.
6. Revoking a device removes it from the list.
7. Biometric toggle appears only when available.
8. Privacy toggles persist and sync.
9. Screen lock timeout is device-local (doesn't sync).
10. Blocked users list shows current blocks.
11. Adding/removing blocks works.
12. Emergency wipe configuration saves.
13. Notifications toggles persist.
14. Passes `@axe-core/playwright`.
15. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch settings --grep "account privacy notifications"
# Playwright:
#   - update profile, verify server receives encrypted_display
#   - change password, verify other sessions revoked
#   - regenerate recovery, verify new codes shown
#   - revoke device, verify removed from list
#   - toggle read receipts, verify preference synced
#   - block user, verify message filtered
```

**Out of scope:**

- Biometric enrollment native implementation (Phase P)
- Emergency wipe native implementation (Phase P)
- Full notification management UI (Phase M)
- Passkeys enrollment (v1.1)

**Notes for future readers:**

Account operations touch sensitive flows. Password change revoking all other sessions is per spec §16.9 — a user who changes their password on one device expects that all other devices are logged out. This is a security feature.

Recovery code regeneration is destructive. Old codes become invalid immediately. The confirmation flow reuses V2-48b's recovery code display pattern (download + confirm third code), because users who regenerate codes are equally at risk of losing them.

Screen lock timeout is device-local. If your phone is set to lock after 1 minute, that's a phone-level decision. Syncing it would be surprising ("why did my phone's lock timeout change?"). Same for biometric enrollment.

Blocked users is a client-only feature. The server doesn't know who's blocked. Blocking is enforced by the client filtering messages from blocked users out of the display. This is per spec — blocks are local. If two users block each other, neither sees the other's messages, but the server still delivers them to both clients (which discard them locally).

---

### V2-96 Chats + Media + Transcription + Read Aloud sections

**Size:** L
**Spec reference:** Client Spec §17.4, §17.5, §17.6, §17.7

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── settings/
│           ├── sections/
│           │   ├── settings-chats.html
│           │   ├── settings-media.html
│           │   ├── settings-transcription.html
│           │   └── settings-read-aloud.html
│           └── modals/
│               ├── clear-cache-modal.html
│               ├── downloaded-modes-modal.html
│               └── downloaded-voices-modal.html
```

**Requirements:**

1. **Chats section** (`settings-chats.html`):
   - Font size select (Small/Medium/Large) → `settings.set('fontSize', value)`. Applies to message thread via CSS variable.
   - Default chat theme select → `settings.set('defaultChatTheme', value)`. In v1, only "Default" option (per-room theme UI is v1.1).
   - Enter to send toggle → `settings.set('enterToSend', value)` (null = platform default)
   - Voice message auto-play toggle → `settings.set('voiceAutoPlay', value)`
   - Voice playback speed select (0.5×, 1×, 1.5×, 2×) → `settings.set('voicePlaybackSpeed', value)`
   - Draft messages toggle → `settings.set('draftMessages', value)`
   - Stickers help link → opens external help page

2. **Media & Storage section** (`settings-media.html`):
   - Storage usage row → reads from blobCache stats and SQLite size (informational, no action)
   - Clear cached media button → opens `<clear-cache-modal>` (confirm, then `blobCache.clear()` and `DELETE FROM messages WHERE plaintext IS NULL` to clear undecrypted cache)
   - Auto-download media toggle → `settings.set('autoDownloadMedia', value)`
   - Auto-download docs toggle → `settings.set('autoDownloadDocs', value)`
   - Transcode quality select (High/Balanced/Small) → `settings.set('transcodeQuality', value)`. Labeled "Upload quality".
   - Strip metadata toggle → `settings.set('stripMetadata', value)` (default on; turning off has privacy implications that must be warned about)
   - Max upload size row → read-only, shows `capabilities.get().max_file_size_bytes` formatted

   **`<clear-cache-modal>`:**
   - Explains what will be cleared (media, decrypted message plaintext)
   - Confirm button
   - Cancels any in-flight downloads before clearing

3. **Transcription section** (`settings-transcription.html`):
   - Auto-transcribe voice messages toggle → `settings.set('autoTranscribeVoice', value)`
   - Show transcript toggle → `settings.set('showTranscript', value)`
   - Default mode select → `settings.set('transcriptionMode', value)` with options: Fast, Accurate, Multilingual
   - Downloaded modes row → opens `<downloaded-modes-modal>`
   - Transcription language select → `settings.set('transcriptionLanguage', value)` (auto-detect by default, or specific language)

   **`<downloaded-modes-modal>`:**
   - Lists installed STT models from `transcription.getDownloadedModels()`
   - Each shows mode, model name, size, languages
   - Delete button per model → `transcription.deleteModel(id)`
   - Warning if deleting the current default model

4. **Read Aloud section** (`settings-read-aloud.html`):
   - Read aloud by default toggle → `settings.set('readAloudDefault', value)`
   - Voice select → `settings.set('readAloudVoice', value)`. Options from `speech.getAvailableVoices()`.
   - Speed select (0.5× to 2× in 0.25×) → `settings.set('readAloudSpeed', value)`
   - Auto-read incoming messages toggle → `settings.set('readAloudAutoRead', value)`
   - Downloaded voices row → opens `<downloaded-voices-modal>`
   - Download additional voices button → opens voice browser (uses model manifest)

   **`<downloaded-voices-modal>`:**
   - Lists installed TTS voices from `speech.getDownloadedVoices()`
   - Each shows voice name, language, gender, size
   - Remove button per voice (with warning if it's the current default)

5. **i18n keys:** ~30 keys.

**Constraints:**

- Do not implement actual model/voice downloads in Phase L. Downloads happen on first use (transcription) or on "Download additional voices" button (which will trigger the download flow from V2-120/V2-121). Phase L just provides the settings UI.
- Do not allow deleting all STT modes (at least one must remain).
- Do not allow deleting all TTS voices (at least one must remain).
- Do not display metadata stripping OFF as recommended. It's an advanced setting with privacy implications.

**Acceptance criteria:**

1. Chats section renders all rows.
2. Font size affects thread appearance immediately.
3. Voice playback speed affects voice messages.
4. Draft messages toggle persists.
5. Media section shows accurate storage usage.
6. Clear cache works and confirms.
7. Transcode quality affects future uploads.
8. Metadata stripping OFF shows privacy warning.
9. Max upload size displays correctly from capabilities.
10. Transcription section renders all rows.
11. Downloaded modes modal lists installed models.
12. Deleting a model removes it.
13. Read Aloud section renders all rows.
14. Voice selection affects TTS voice.
15. Speed affects TTS playback.
16. Downloaded voices modal lists installed voices.
17. Removing a voice updates the modal.
18. Passes `@axe-core/playwright`.
19. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch settings --grep "chats media transcription read aloud"
# Playwright:
#   - change font size → assert CSS variable updated
#   - clear cache → assert storage usage decreases
#   - list downloaded modes → assert shows installed models
#   - delete model → assert removed from list
#   - change TTS speed → assert preference saved
```

**Out of scope:**

- Model/voice download implementation (V2-120, V2-121)
- Wallpaper picker (Appearance section)
- Per-room theme UI (v1.1)

**Notes for future readers:**

The Media & Storage section is the honesty layer. Users need to see how much space their messages and media are consuming. The clear cache button lets them reclaim that space. Without this, users fill up their devices and don't know why.

Transcode quality affects uploads. "High" means better quality, larger files, more bandwidth. "Small" means faster uploads, smaller files, slightly degraded quality. The default (Balanced) is a reasonable choice for most users. Setting it requires understanding the tradeoff.

Transcription has a subtle UX: "downloaded modes" is a list, not a toggle. Users either have a model or they don't. Deleting a model frees space but means the next transcription request with that mode will re-download. This is per spec — models are on-demand, cached forever.

Read Aloud speed persists. If the user sets 1.5× speed because they prefer it, it stays across messages. Speed changes are usually per-listener preference, not per-message.

The metadata stripping warning is critical. Users who turn this off don't necessarily understand what metadata is. The warning should explain: "Photos contain information like GPS location, camera model, and timestamps. Turning this off will leave that information in the files you upload."

---

### V2-97 Calls + Appearance + Extensions + Sign-out sections

**Size:** L
**Spec reference:** Client Spec §17.8, §17.9, §17.10, §17.15

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── settings/
│           ├── sections/
│           │   ├── settings-calls.html
│           │   ├── settings-appearance.html
│           │   ├── settings-extensions.html
│           │   └── settings-signout.html
│           └── modals/
│               ├── logout-modal.html
│               ├── logout-clear-modal.html
│               ├── delete-account-modal.html
│               ├── extension-permissions-modal.html
│               ├── wallpaper-picker-modal.html
│               └── accent-picker-modal.html
```

**Requirements:**

1. **Calls section** (`settings-calls.html`):
   - Default call mode select (Voice/Video) → `settings.set('defaultCallMode', value)`. Used when starting a call.
   - Call ringtone select → `settings.set('ringtone', value)`. Options from a bundled ringtone manifest.
   - Video quality select (High/Balanced/Small) → `settings.set('videoQuality', value)`. Feeds into V2-62's mesh negotiation.
   - Show calls tab toggle → `settings.set('showCallsTab', value)`. Hides the `core.calls` rail entry.

2. **Appearance section** (`settings-appearance.html`):
   - Theme select (Light/Dark/Auto) → `settings.set('theme', value)`. Immediately applied via `theme-provider`.
   - Accent color row → opens `<accent-picker-modal>`
   - Wallpaper row → opens `<wallpaper-picker-modal>`
   - Reduced motion toggle → `settings.set('reducedMotion', value)` (respects `prefers-reduced-motion` and adds on top)
   - Sticker animations toggle → `settings.set('stickerAnimations', value)`
   - Language select → `settings.set('language', value)`. Triggers i18n `setLocale`.

   **`<accent-picker-modal>`:**
   - Shows current accent
   - Available accents: Default (locked palette), plus a small set of presets (v1 doesn't have presets beyond Default; the modal shows Default as the only option in v1, with a note "More accents coming soon")

   Actually, checking the spec — accent color is a single locked palette per §5.3. So the accent picker in v1 has only one option. Skip the modal; just show a color swatch row with "Default" label (read-only).

   **`<wallpaper-picker-modal>`:**
   - Shows bundled wallpapers (a few preset options)
   - Currently selected highlighted
   - Applies on select
   - "No wallpaper" option (solid background)
   - Wallpaper stored in `settings.wallpaper`

3. **Extensions section** (`settings-extensions.html`):
   - Installed extensions list (from extension registry)
   - Each row: extension icon, name, enabled toggle
   - Per-extension network permissions row → opens `<extension-permissions-modal>`
   - Session types declared (informational, expandable)
   - Commands declared (informational, expandable)

   **`<extension-permissions-modal>`:**
   - Shows declared origins from the extension manifest
   - Shows user-approved origins (from `_system:extension_origins:<ext-id>` preference)
   - Add/remove origins
   - Per-origin state: allowed / denied / asking

4. **Sign-out section** (`settings-signout.html`):
   - Log out button → opens `<logout-modal>`
   - Log out and clear data button → opens `<logout-clear-modal>`
   - Delete account button (danger) → opens `<delete-account-modal>`

   **`<logout-modal>`:**
   - Simple confirmation: "Log out of Atoll Chat?"
   - Confirm → `auth.logout()` (session cleared, local data preserved), redirect to `/index.html`

   **`<logout-clear-modal>`:**
   - Warning: "This will clear all local data including messages, media, and preferences. This cannot be undone."
   - Confirm → `auth.logout()` + clear SQLite + clear secureStorage + clear blob cache + redirect to `/index.html`

   **`<delete-account-modal>`:**
   - Warning: "This will permanently delete your account. Your messages will be anonymized. This cannot be undone."
   - Type username to confirm
   - Confirm → `DELETE /users/me { confirm: 'DELETE' }`, local wipe, redirect to `/index.html`
   - On server error (e.g., last owner), show error and prevent deletion

5. **i18n keys:** ~40 keys.

**Constraints:**

- Do not implement wallpaper upload (only bundled wallpapers).
- Do not implement custom accent colors (only Default in v1).
- Do not implement per-extension permission prompts here. That's the extension grant flow (Phase N). Phase L exposes the current permission state.
- Do not allow account deletion without type-to-confirm.
- Do not allow logout clear without confirmation (data loss is permanent).

**Acceptance criteria:**

1. Calls section renders all rows.
2. Default call mode affects new call initiation.
3. Ringtone select shows bundled options.
4. Show calls tab hides `core.calls` rail entry.
5. Appearance section renders all rows.
6. Theme change applies immediately.
7. Wallpaper picker shows bundled wallpapers.
8. Wallpaper applies to thread background.
9. Reduced motion respects the toggle.
10. Language change updates UI strings.
11. Extensions section shows registered extensions.
12. Enabled toggle works.
13. Permissions modal shows origins and states.
14. Sign-out section renders all buttons.
15. Log out works.
16. Log out and clear data clears everything.
17. Delete account requires type-to-confirm.
18. Account deletion anonymizes on server.
19. Passes `@axe-core/playwright`.
20. Screenshots at mobile, tablet, desktop.

**Verification steps:**

```bash
pnpm test:batch settings --grep "calls appearance extensions signout"
# Playwright:
#   - change theme → assert data-theme attribute
#   - change wallpaper → assert background applied
#   - toggle show calls tab → assert rail entry removed
#   - logout → assert redirect
#   - delete account → assert user can't log in after
```

**Out of scope:**

- Extension installation / uninstallation (v1.1 — extension system in Phase N)
- Custom wallpapers upload (v1.1)
- Custom accent colors (v1.1)
- Passkeys enrollment (v1.1)

**Notes for future readers:**

The Appearance section is the user's primary self-expression in the app. Theme, wallpaper, font size — these affect every message they read and send. Getting them right matters for user satisfaction.

Wallpapers use the existing asset pipeline. Bundled wallpapers ship with the app (~5-10 presets). Custom wallpaper upload would require attachment upload infrastructure, which exists but adds complexity. Deferred to v1.1.

Accent color in v1 is locked to the design system's default palette (§5.3). Customization requires the theme system to support palette swapping, which isn't in v1. The single-option "Default" row is honest about this.

Extensions section is where users manage installed extensions. In Phase L, extensions don't exist yet (Phase N builds the system). The section shows an empty state or a basic list when Phase N lands.

Logout and account deletion are the exit doors. The distinction between "log out" and "log out and clear" is important: some users want to log out temporarily (e.g., on a shared device) without losing their local message cache. Others want complete clearing. Both options are provided.

Account deletion is irreversible. Type-to-confirm + server-side anonymization + local wipe. Users who delete their account can't recover it. The warning copy reflects this.

---

## 6. Phase acceptance criteria

The phase is complete when:

1. All 4 tasks have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase L section documenting:
   - `_system:*` preference key names
   - Settings plugin's bridge mechanism
   - Device-local settings storage (secureStorage vs preferences)
   - Section list (11 sections)
   - Deletion flow (log out vs clear vs delete)
3. Feature checklist against Client Spec §17:
   - §17.1 Account ✅
   - §17.2 Privacy ✅
   - §17.3 Notifications ✅
   - §17.4 Chats ✅
   - §17.5 Media & Storage ✅
   - §17.6 Transcription ✅
   - §17.7 Read Aloud ✅
   - §17.8 Calls ✅
   - §17.9 Appearance ✅
   - §17.10 Extensions ✅
   - §17.11 Bots — v2 (not in scope)
   - §17.12 Starred items — v1.1 (deferred)
   - §17.13 Administration — v1.1 (deferred)
   - §17.14 Kiko — v2 (not in scope)
   - §17.15 Sign-out and Account deletion ✅
4. End-to-end tests pass:
   - Change profile and see it reflected in message thread
   - Change password and verify other sessions logged out
   - Regenerate recovery codes and use one to recover
   - Revoke a device and verify it's logged out
   - Toggle theme, verify all surfaces update
   - Change wallpaper, verify thread background
   - Log out and verify redirect
   - Log out and clear, verify local data gone
   - Delete account, verify account deleted
5. All Playwright tests pass across mobile, tablet, desktop viewports.
6. `pnpm --filter @atoll/app build` succeeds for all six platforms.
7. `@axe-core/playwright` passes on all UI.
8. No regressions to earlier phases.
9. All preference keys in `_system:*` are actually consumed by their respective features.

---

## 7. What this unlocks

- **Every v1-configurable option is exposed.** Users can customize everything the spec says they can customize.
- **Auth flows are complete.** Password change, recovery regeneration, device management, session revocation, account deletion — all functional.
- **Phase M (Notifications)** — the Notifications section in Phase L exposes settings; Phase M wires the actual notification delivery and actions.
- **Phase N (Extensions)** — the Extensions section in Phase L provides basic listing; Phase N provides the full extension management UI (install, uninstall, grant prompts).
- **Phase P (Platform)** — biometrics enrollment, emergency wipe, and other platform-specific flows are wired in Phase P.
- **v1.1 features** — starred items, admin panel, per-room theme UI, custom wallpapers, custom accent colors, passkeys all have their settings rows present as placeholders.

**One notable gap:** the Settings search bar (spec §17 preamble) is not implemented per your earlier decision to defer search entirely to v1.1. When search lands, the shell gains the search field, and each section's rows become filterable.

---

## 8. Deferred from this phase

- **Settings search bar** — v1.1 (search deferred entirely)
- **Starred items section** — v1.1 (starring deferred entirely)
- **Admin section** — v1.1 (admin deferred)
- **Kiko section** — v2 (bots deferred)
- **Bots section** — v2 (bots deferred)
- **Per-room theme UI** — v1.1 (infra exists; UI deferred)
- **Passkeys enrollment** — v1.1
- **Custom wallpapers** — v1.1
- **Custom accent colors** — v1.1
- **Extension installation** — Phase N
- **Extension permission prompts** — Phase N
- **Full notification management** — Phase M
- **Biometric enrollment native side** — Phase P
- **Emergency wipe native side** — Phase P
- **Device linking UI** — Phase P (server endpoints exist, client wiring deferred)

---

**End of Phase L.**

---

## Ready for Phase M?

Say "yes" and I'll write `13-phase-m-notifications.md`. This phase builds the complete notification system: in-app banners, push notifications (Web Push, APNs, FCM, Tauri), notification actions (reply, mark as read, deep link), and the notification permission flow per platform. Roughly 4 tasks. When Phase M is done, notifications work end-to-end on every platform.

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-94 unchanged; new V2-94b; app: keys.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- V2-94 remains the settings-shell task; Phase H's renamed task is V2-204 in Phase H only.
- V2-94b is delivered as `<setting-field>`: a type dispatcher (text/toggle/select/action/danger) with
  scoped controls and `setting-change` events, no structured data in attributes.
- `<settings-outlet>` renders the shell and 11 section components through hashes inside `/app/`, with
  no new top-level URLs.
- Settings plugin writes only `app:` keys, rejects `_`/`ext:` writes, supports subscriptions with
  abort signals, and lists stored keys. All 33 keys use `app:`.
