# Phase N — Extensions

**File:** `spec/phases/14-phase-n-extensions.md`
**Tasks:** 4 base + N conditional (SDK gap remediation, depends on V2-V-17)
**Purpose:** Complete the extension system that the app has been building against since Phase F. Every core feature (chat, calls, settings, capsules in v2, operator console in v2) uses the extension SDK. Until Phase N, those core extensions have been registering against an assumed API. Phase N closes the gap between assumed and actual: verify the SDK state (V2-V-17), fix any gaps, add the declarative commands and settings surface, ship the local message dismissal gesture, and publish the extension authoring guide.
**Dependencies:** Phase M merged. All core extensions functional (chat, calls, settings). V2-V-17 report from Phase A in hand.

---

## 1. Phase outcome

When Phase N is done:

1. **The extension SDK is production-ready.** Every API described in Client Spec §26 (`defineExtension`, `ExtensionCtx`, slots, public events, lifecycle hooks, preferences, storage, fetch, sessions, commands, settings) exists and works. Gaps identified by V2-V-17 are closed.
2. **Extensions declare commands declaratively.** A `commands: [...]` field on the extension object registers commands that appear in the slash palette with correct grouping and source tags. Build-time validation catches collisions with core commands.
3. **Extensions declare settings declaratively.** A `settings: [...]` field on the extension object generates a settings UI in Settings → Extensions → [extension]. The field types (`text`, `secret`, `number`, `boolean`, `select`, `multiselect`, `room-select`, `user-select`, `time-range`, `duration`, `color`, `file`) render correctly using the existing `setting-field` dispatcher from V2-24.
4. **Local messages can be dismissed by gesture.** Swipe-left on mobile, hover action on desktop, long-press on both. Bulk clear ("Clear local messages in this room") in the room menu.
5. **The extension authoring guide is published.** `packages/app/docs/extensions.md` documents the complete SDK surface, the plugin context versus tree-scoped context distinction, the badge-as-plain-function correction, the `hostApi: '^1.0'` version requirement, the operator console pattern as the canonical example, and every build-time validation rule.
6. **The `atoll-chat extensions vocab` command works.** Running it emits the complete author-facing vocabulary: components, slots, public events, routes, session types, reserved keys, icons, platforms, surfaces.

**The SDK-completion work is conditional.** If V2-V-17 shows the SDK is complete (all exports, all context fields, all validation rules), Wave 1 is a light verification pass. If it shows gaps, Wave 1 becomes the biggest part of the phase.

---

## 2. Prerequisites

From Phase A:

- **V2-V-17** — extension SDK current state report. This is the gate. Its findings determine Wave 1's scope.

From Phases F, K, L:

- **V2-49** — Messenger shell (rail, extension registry integration)
- **V2-44, V2-45, V2-46** — Chat surface
- **V2-62, V2-72** — Calls and sessions (extension-owned session types)
- **V2-94, V2-95, V2-96, V2-97** — Settings shell and sections

These phases have been building against the SDK. If the SDK has gaps, those gaps have been worked around. Phase N closes them properly.

From Phase D:

- **V2-11** — Floating controller (for dropdowns in extension settings)
- **V2-15a-d** — All primitives

From external:

- `packages/bot/` — untouched, owned by bot team. Not our concern.
- If a separate `packages/extend/` exists (external SDK), that's owned by another team. We consume it, don't modify it.

**Coordination note:** if V2-V-17 reveals the SDK is incomplete AND the SDK is owned by another team, Wave 1 becomes a coordination task (propose additions, wait for them to land) rather than a build task. This affects phase duration significantly. The prerequisites include a conversation with the SDK owner team before Phase N starts.

---

## 3. Wave structure

**Wave 1** — SDK gap remediation (depends on V2-V-17, variable scope):

- **V2-201** Extension SDK audit and gap closure — size depends on V2-V-17 findings. Could be S (verify only), M (small additions), L (substantial gaps), or XL (SDK rebuild — would need to be split).

**Wave 2** — Declarative commands and settings (2 tasks, parallel, depend on V2-201):

- **V2-37** Extension command registration — M
- **V2-38** Extension declarative settings — M

**Wave 3** — Local message dismissal (1 task, independent):

- **V2-39** Local message dismissal and bulk clear — S

**Wave 4** — Documentation (1 task, depends on all above):

- **V2-43** Extension authoring guide publication — M

---

## 4. Wave 1 — SDK gap remediation

---

### V2-201 Extension SDK audit and gap closure

**Size:** S / M / L (see below)
**Spec reference:** Client Spec §26 (Extension System), V2-V-17 report

**This task's size is conditional on V2-V-17's findings.** The phase document describes three scenarios:

**Scenario A — SDK is complete (rare):**
The V2-V-17 report shows every export exists, every context field is populated, all validation rules work. This task becomes an S-sized "verify and document" pass. It confirms the surface, writes minimal test coverage, and closes.

**Scenario B — SDK is mostly complete with small gaps (likely):**
The V2-V-17 report shows 2–5 missing fields, 1–3 missing exports, or a subset of validation rules. This task becomes M-sized: add the missing pieces, extend the existing types, update the validator.

**Scenario C — SDK is skeleton-only or has substantial gaps (possible):**
The V2-V-17 report shows broad missing functionality. This task becomes L-sized: implement missing exports, wire context fields, complete validation. **If the scope is XL, split into multiple tasks** (V2-201a, V2-201b, etc.) before starting.

The implementer selects the size based on V2-V-17's report. If in doubt, size up — underestimating here cascades into Wave 2 and Phase P.

**Deliverables (adjust per scenario):**

If Scenario A:
- A verification re-run confirming all functionality
- A note in `client-verification.md` documenting the confirmed API surface

If Scenario B:
- Additions to the SDK implementing missing fields/exports/validators
- Unit tests covering the additions
- Update to `client-verification.md` documenting the complete surface

If Scenario C:
- Significant additions to the SDK
- Comprehensive tests
- Migration notes for any API changes
- Coordinate with the SDK owner team on merge timing

**Requirements (all scenarios):**

1. **Re-read the V2-V-17 report.** Understand exactly which SDK features are missing or incomplete. Document them as a worklist.

2. **For each gap, decide:**
   - Is this a client-side addition we can make? (Extend `@atoll/extend` usage in `packages/app`.)
   - Is this an SDK-side change that belongs to the SDK owner? (File a coordination task, wait or work around.)
   - Can we work around it? (Add a shim in `packages/app` that will be removed when the SDK catches up.)

3. **Implement client-side additions** in `packages/app/src/lib/extensions/`:
   - Missing context fields: extend the extension callback context in the extension plugin
   - Missing validation rules: add them to the build-time validator
   - Missing lifecycle hooks: wire them into the extension registry
   - Missing slot declarations: extend the slot system

4. **File coordination tasks** for SDK-side gaps. Document the interim workaround so the app functions while the SDK catches up.

5. **Update the extension plugin** to expose the complete `ExtensionCtx` per Client Spec §26.4:

   ```js
   interface ExtensionCtx {
     id: string
     $state: Readonly<GlobalState>
     capabilities: Capabilities
     platform: 'mobile' | 'tablet' | 'desktop'
     runtime: 'web' | 'capacitor' | 'tauri'

     state: Record<string, unknown>
     storage: StorageStore
     preferences: PreferencesStore

     surface: 'list' | 'detail' | null
     scope: Record<string, unknown> | null
     selection: { id: string; type: string } | null
     position: { index: number; total: number } | null

     navigate(route: string, params?: object): void
     back(): void
     present(opts: PresentOptions): void
     dismiss(): void

     toast(message: string, opts?: ToastOptions): void
     notify(message: string, opts?: NotifyOptions): void
     openExternal(url: string): void
     asset(path: string): string
     hasPermission(permission: string): boolean

     fetch(url: string, opts?: FetchOptions): Promise<Response>
     fetchUserUrl(url: string, opts?: FetchOptions): Promise<Response>

     t(key: string, vars?: Record<string, string | number>): string
     signal: AbortSignal

     // Plugin contexts — same shape components receive
     auth, storage, sync, preferences, i18n, icons, router, floating,
     lists, commands, kiko, bot, socket, crypto, call, session, chat,
     turn, push, notificationRouter
   }
   ```

6. **Validate the complete surface** by exercising every field and method in a test harness. Every callback receives `ctx` correctly. Every field is populated at the right invocation.

7. **Add the `platform` and `runtime` fields** if not present. These were confirmed as extension-context fields in the earlier rounds.

8. **Wire the `ExtensionCtx` into every callback:**
   - `rail.badge.compute(ctx)`
   - `rail.visible(ctx)`
   - `list.actions[].onSelect(ctx)`
   - `list.title(ctx)` / `detail.title(ctx)`
   - `slots[].visible(ctx)`
   - `emits[].handler(detail, ctx)` — note the two-arg form; verify it matches spec
   - `onRegister(ctx)` / `onActivate(ctx)` / `onDeactivate(ctx)`

9. **Build-time validation** — confirm all nine checks from Client Spec §26.13 work:
   1. Required fields present
   2. `id` format and uniqueness
   3. Route uniqueness
   4. Slot mount resolution
   5. Listener/emitter match
   6. Event schema match between emitter and receiver
   7. Component tag resolution
   8. Icon name validation
   9. Preference key declaration

   Add any missing checks.

10. **Vocabulary command** — verify `atoll-chat extensions vocab` works, or implement it. Should emit JSON or human-readable output covering: components, slots, public events, routes, session types, preferences, permissions, icons, platforms, surfaces, reserved keys.

**Constraints:**

- Do not modify the SDK package itself unless you own it. For SDK-owned gaps, file coordination tasks and work around.
- Do not break existing extensions. Core extensions (chat, calls, settings) work against the current SDK; extending the SDK must not break them.
- Do not skip any client-facing context field. Users of `ctx` in extensions expect every documented field.
- Do not ship workarounds without a TODO referencing the coordination task ID.

**Acceptance criteria:**

Depends on scenario:

**Scenario A:**
1. Re-verification confirms SDK is complete.
2. `client-verification.md` documents the confirmed API surface with example usages.

**Scenario B:**
1. Every gap from V2-V-17 is either closed or documented as a coordination item.
2. `ExtensionCtx` includes every field from the spec.
3. All callbacks receive `ctx` correctly.
4. All nine build-time validations run.
5. Vocabulary command works.
6. Core extensions still work with the extended SDK.
7. Existing tests pass.

**Scenario C:**
1. SDK surface is complete (or has documented gaps with workarounds).
2. Comprehensive test coverage of the extension system.
3. Core extensions verified against the completed SDK.
4. Coordination tasks filed for any SDK-side gaps.
5. Migration notes for any API changes to core extensions.

**Verification steps:**

```bash
pnpm test:batch extensions --grep "sdk"
# Integration test:
#   - load a test extension that uses every context field
#   - assert each field is populated
#   - exercise every callback
#   - assert build-time validation catches 9 classes of errors
#   - run vocabulary command, assert output matches spec
```

**Out of scope:**

- Building new extensions (extensions exist; this task fixes the SDK)
- Bot-specific context (v2)
- Kiko context (v2 — but the field exists in `ExtensionCtx` even if unused)

**Notes for future readers:**

The extension system has been running "against the spec" since Phase F, but the spec was written before the SDK existed. V2-V-17 was the reality check. Phase N is where reality catches up to spec.

If the SDK is owned by another team, the coordination work in this task is as important as the code work. File clear, well-scoped requests. Provide acceptance criteria. Wait.

The client-side workarounds (shims) are temporary. Document each one with a TODO referencing the coordination task. When the SDK catches up, the shim can be removed cleanly.

The vocabulary command is genuinely useful. Extension authors use it to know what components, slots, and events are available. Without it, they'd be reading source code. With it, they have a canonical reference.

---

## 5. Wave 2 — Declarative commands and settings

---

### V2-37 Extension command registration

**Size:** M
**Spec reference:** Client Spec §26.5 (Slash command registration), §12.9 (Slash palette grouping)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── extensions/
│   │       └── commands-validator.js     (build-time validation for extension commands)
│   └── plugins/
│       └── command-plugin.js             (updated to register extension commands)
```

**Requirements:**

1. **Extension command declaration** — extensions declare commands in their object:

   ```js
   export default defineExtension({
     id: 'com.example.roll',
     // ...other fields
     commands: [
       {
         name: 'roll',
         description: 'Roll dice',
         args: [
           { type: 'number', required: false, description: 'Number of dice' }
         ],
         handler: async (ctx, args) => {
           const count = args.get('count') ?? 1
           const rolls = Array.from({ length: count }, () => Math.ceil(Math.random() * 6))
           return {
             type: 'local_message',
             content: `Rolled: ${rolls.join(', ')}`
           }
         }
       }
     ]
   })
   ```

2. **Registration flow** — during `client.init`, the command plugin iterates over all registered extensions and calls `commands.register(source, decl)` for each declared command:

   ```js
   client: {
     init: async ({ commands, extensions }) => {
       for (const ext of extensions.getAll()) {
         if (!ext.commands) continue
         for (const cmd of ext.commands) {
           commands.register('ext', {
             ...cmd,
             source: 'ext',
             extensionId: ext.id
           })
         }
       }
     }
   }
   ```

   Registration happens once at boot. If an extension is added dynamically (not v1), the registration hook fires again.

3. **Build-time validation** (`commands-validator.js`):

   - **Name format:** `^[a-z][a-z0-9-]*$` (kebab-case, matching core commands)
   - **Name uniqueness:** not in core commands (`help`, `status`, `theme`, `leave`, `whoami`, `commands`)
   - **Name uniqueness:** not in another extension's commands
   - **Handler signature:** must be a function accepting `(ctx, args)`
   - **Arg shape:** each arg must have `type` in `['string', 'number', 'boolean', 'select']`
   - **Description:** must be a string (can be empty)

   Validation runs in the extension plugin's registration hooks. Errors surface through Coralite's build error channel with the extension ID and command name.

4. **Slash palette integration** — extension commands appear in the palette:

   - Grouped under "THIS ROOM'S EXTENSIONS" (per spec §12.9)
   - Each row shows `/<name>` and description
   - Source tag: "ext"
   - Arg hint if args exist: `<number>` or `[count]`

   The palette already handles grouping (from V2-13). V2-37 ensures the source label and sorting work for extension commands.

5. **Command execution** — extension commands execute through the standard registry:

   ```js
   const result = await commands.execute(name, ctx, args)
   ```

   The result is a `CommandResult` (`local_message`, `toast`, `panel`, or `none`). Handled identically to core commands.

6. **Args parsing** — the composer parses args from text after the command:

   ```
   /roll 3
   ```

   Parser extracts "3" as the first arg. Extension commands receive `args` as a map (`{ count: 3 }`).

   **Argument parsing for extension commands** — for v1, positional args:
   - Space-separated values after the command
   - Type coercion based on `arg.type` (string → string, number → parse number, boolean → true/false/"yes"/"no", select → must match options)
   - Missing required args → error message

   Named args (`/roll --count 3`) are v1.1.

7. **First-party test command** — add a `/roll` command to `core.chat` extension (per the plan's original intention):

   ```js
   // In core.chat extension
   commands: [
     {
       name: 'roll',
       description: 'Roll a six-sided die',
       args: [],
       handler: async () => ({
         type: 'local_message',
         content: `You rolled a ${Math.ceil(Math.random() * 6)}`
       })
     }
   ]
   ```

   This verifies the extension command pipeline works end-to-end.

8. **Error handling:**

   - Command throws → catch, log, show "Command failed" local message
   - Command times out (5s) → same
   - Args invalid → show error message with usage hint

9. **i18n keys:**
   - `command_ext_arg_invalid` — "Invalid argument: {message}"
   - `command_ext_failed` — "Command failed"
   - `command_ext_timeout` — "Command timed out"

**Constraints:**

- Do not allow extension commands to override core commands. Build fails if attempted.
- Do not allow extension commands to run in rooms the extension doesn't have access to (extensions are client-only; they see the same data the user sees).
- Do not block the boot on command registration errors — log and skip the failing command.
- Do not implement named args in v1 (positional only).

**Acceptance criteria:**

1. Extension declares `commands` and they appear in the palette.
2. `/roll` works in `core.chat`.
3. Extension commands show correct source tag ("ext").
4. Arg hints render correctly.
5. Arg parsing coerces types.
6. Missing required args show error.
7. Command throwing shows error message.
8. Build-time validation catches name collisions.
9. Build-time validation catches malformed handlers.
10. Passes `@axe-core/playwright` on palette.

**Verification steps:**

```bash
pnpm test:batch extensions --grep "commands"
# Unit test: validator
# Component test: extension command in palette
# Integration: /roll executes, returns local message
```

**Out of scope:**

- Named args (v1.1)
- Command subcommand navigation (extension commands are flat in v1)
- Command autocomplete beyond prefix filtering

**Notes for future readers:**

Extension commands use the same registry as core commands. The distinction is the `source` field — core commands have `source: 'core'`, extension commands have `source: 'ext'`. The palette groups by source.

The `/roll` command in `core.chat` is deliberately simple. It's a smoke test for the extension command pipeline, not a real feature. Real extension commands come from third-party extensions.

Arg parsing is deliberately minimal in v1. Positional only, type coercion, no defaults beyond what's in the arg declaration. Users learn the format from the palette's arg hint.

Timeout at 5s prevents a bad extension from hanging the UI. Extensions that need longer operations should return `type: 'none'` immediately and emit an event later. Documented in the authoring guide (V2-43).

---

### V2-38 Extension declarative settings

**Size:** M
**Spec reference:** Client Spec §26.9 (Preferences), §28.3 (Settings fields), §28.4 (Setting-to-command mapping)

**Deliverables:**

```
packages/app/
├── src/
│   ├── lib/
│   │   └── extensions/
│   │       ├── settings-validator.js    (build-time validation)
│   │       └── settings-runtime.js      (derived commands, field rendering)
│   ├── components/
│   │   └── settings/
│   │       └── extensions/
│   │           └── extension-settings-section.html
│   └── plugins/
│       └── extension-plugin.js          (updated to register derived commands)
```

**Requirements:**

1. **Extension settings declaration** — extensions declare settings in their object:

   ```js
   export default defineExtension({
     id: 'com.example.rss',
     settings: [
       {
         key: 'feedUrl',
         type: 'text',
         label: 'Feed URL',
         required: true,
         placeholder: 'https://example.com/feed.xml'
       },
       {
         key: 'refreshInterval',
         type: 'duration',
         label: 'Refresh interval',
         default: 3600
       },
       {
         key: 'showImages',
         type: 'boolean',
         label: 'Show images in previews',
         default: true
       },
       {
         key: 'defaultRoom',
         type: 'room-select',
         label: 'Default room for new items'
       }
     ]
   })
   ```

2. **Settings rendering** — extension settings appear in Settings → Extensions → [extension]. Uses the existing `<setting-field>` dispatcher (from V2-24) to render each field type:

   - `text` → `<ui-input type="text">`
   - `secret` → `<ui-input type="password">` with "Set" / "Replace" flow
   - `number` → `<ui-input type="number">`
   - `boolean` → `<ui-switch>`
   - `select` → `<ui-select>` with options from `options`
   - `multiselect` → `<ui-select multiple>` (or checklist)
   - `room-select` → `<ui-select>` with rooms from `store.rooms`
   - `user-select` → `<ui-select>` with users from `chat.getMentionUsers` or a broader list
   - `time-range` → `<ui-input type="time">` × 2
   - `duration` → `<ui-input type="number">` with unit picker (seconds/minutes/hours)
   - `color` → `<ui-input type="color">` or a color picker
   - `file` → `<ui-input type="file">` (room-scoped only per spec)

3. **Settings storage** — extension settings are stored via `preferences` with the `ext:<extensionId>:` prefix:

   - Text/number/boolean/select: standard preference write
   - Secret: stored in `secureStorage` (device-local, not synced)
   - File: uploaded as attachment, `file_id` stored in preferences

   The `settings-runtime.js` handles the storage abstraction so components don't need to know about the prefix or the storage mechanism per type.

4. **Derived commands** — each settings source generates one command with subcommands (per spec §28.4):

   For extension `com.example.rss` with settings `feedUrl`, `refreshInterval`, `showImages`, `defaultRoom`, a command `rss` is registered:

   - `/rss` — shows a card with all current settings
   - `/rss set feedUrl https://...` — sets feedUrl
   - `/rss get feedUrl` — reads feedUrl
   - `/rss reset` — resets all to defaults
   - `/rss reset feedUrl` — resets one

   The command name is derived from the extension ID (last segment, `rss` for `com.example.rss`). If it collides with an existing command, the extension ID segment is prefixed (`example-rss`).

5. **Build-time validation** (`settings-validator.js`):

   - **Key format:** `^[a-z][a-zA-Z0-9]*$` (camelCase, no underscores at start — reserved for `_runtime:`)
   - **Key uniqueness:** within the extension
   - **Type validity:** must be one of the 12 documented types
   - **`file` scope:** must be `scope: 'room'` (per spec §28.3)
   - **Required fields:**
     - `key` (string)
     - `type` (enum)
     - `label` (string)
   - **Options:** `select` and `multiselect` must have `options: string[]`
   - **Default:** if present, must match type
   - **Command name collision:** derived command name must not collide with core commands or other extension commands

   Validation runs at build time. Errors block the build.

6. **`<extension-settings-section>`** — the settings UI for one extension:

   ```html
   <template id="extension-settings-section">
     <div class="extension-settings">
       <header>
         <h2>{{ extensionName }}</h2>
         <p class="description">{{ extensionDescription }}</p>
       </header>
       <settings-section header="{{ settingsHeader }}">
         <div ref="fields"></div>
       </settings-section>
       <div class="actions">
         <ui-button ref="resetBtn" label="{{ resetLabel }}" variant="secondary"></ui-button>
         <ui-button ref="saveBtn" label="{{ saveLabel }}" variant="primary"></ui-button>
       </div>
     </div>
   </template>
   ```

   Fields rendered via `<setting-field>` dispatcher. The dispatcher reads `state.fieldDecl` and chooses the correct primitive.

   Save button writes all modified fields. Reset button clears all preferences.

7. **Secret settings** — secret settings use the write-only pattern:

   - Never readable after set
   - Display as "Set" / "Replace" states
   - Stored in `secureStorage` under `ext:<id>:<key>`
   - Never synced to other devices
   - Never cached in `store.settings`

8. **Integration with Settings shell** — the extensions section (V2-97) lists installed extensions. Tapping an extension navigates to its settings via `?rail=settings&detail=settings-section&id=ext:<extensionId>`.

   `<settings-detail>` dispatches on `route.id` starting with `ext:`:
   ```js
   if (route.id.startsWith('ext:')) {
     const extId = route.id.slice(4)
     return `<extension-settings-section extension-id="${extId}">`
   }
   ```

9. **i18n keys:**
   - `ext_settings_title` — "Settings"
   - `ext_settings_reset` — "Reset to defaults"
   - `ext_settings_save` — "Save"
   - `ext_settings_saved` — "Settings saved"
   - `ext_settings_error` — "Could not save settings"
   - `ext_settings_secret_set` — "Set"
   - `ext_settings_secret_replace` — "Replace"
   - `ext_settings_secret_hint` — "This setting cannot be viewed once set."

**Constraints:**

- Do not implement settings rendering for a new field type. Use the existing 12 from V2-24.
- Do not store secrets anywhere except `secureStorage`. No preferences, no `_meta`, no SQLite plaintext.
- Do not allow reserved keys (`_system:`, `_runtime:`) in extension settings. Validator rejects.
- Do not expose derived commands with args to the palette (they use subcommands, not positional args).
- Do not fail the whole build on extension settings errors for one extension. Report all errors; the developer fixes them.

**Acceptance criteria:**

1. Extension declares `settings` and they appear in the extension's settings section.
2. All 12 field types render correctly.
3. Values persist across reloads.
4. Secrets are write-only and stored securely.
5. Derived commands (`/rss`, `/rss set feedUrl ...`, etc.) work.
6. Reset clears values.
7. Save persists all changed fields.
8. Build-time validation catches malformed declarations.
9. Build-time validation catches command name collisions.
10. Passes `@axe-core/playwright`.
11. Screenshots of all field types.

**Verification steps:**

```bash
pnpm test:batch extensions --grep "settings"
# Component test: each field type renders
# Integration: declare settings, verify derived commands, set/get/reset
```

**Out of scope:**

- Custom settings UI components (declarative only in v1; the `component` escape hatch from Phase F is preserved but not implemented here)
- Settings sync across devices (secrets are device-local; other settings sync via preferences)
- Settings import/export

**Notes for future readers:**

The derived commands idea comes from the spec (§28.4). Every setting is also a command. This is intentional — it gives power users a fast path (`/rss set refreshInterval 300`) while giving regular users a UI.

The 12 field types match exactly what the bot settings UI (V2-24) uses. This is deliberate — bot settings and extension settings should look and behave identically. Users who configure one have learned the pattern for the other.

Secret handling is the most delicate part. The spec is strict: "Once set, a secret is never readable by any client." This means:
- The set flow stores in `secureStorage`
- The read flow returns a "Set" boolean, not the value
- The UI shows "Set" / "Replace" states
- No component ever sees the plaintext

File settings are room-scoped (per spec §28.3). Non-room-scoped file settings are rejected at build time. This prevents unbounded global file uploads.

The `_runtime:` reserved prefix is for internal extension state (cursors, timestamps). Extensions that try to use it get a build error. This keeps the namespace clean.

---

## 6. Wave 3 — Local message dismissal

---

### V2-39 Local message dismissal and bulk clear

**Size:** S
**Spec reference:** Client Spec §11.3 (Local message dismissal)

**Deliverables:**

```
packages/app/
├── src/
│   └── lib/
│       └── local-messages/
│           └── dismiss.js               (gesture handling + bulk clear)
```

**Requirements:**

1. **Dismiss individual local message** — three interaction methods per spec §11.3:

   **Swipe-left (mobile):**
   - Threshold: 80px horizontal
   - Visual feedback: message translates left with the swipe, fades
   - On release past threshold: dismiss
   - On release under threshold: snap back

   **Hover action (desktop):**
   - Hovering over a local message shows a small dismiss button
   - Click → dismiss

   **Long-press (both):**
   - 500ms hold → shows dismiss confirmation menu
   - Menu: "Dismiss" / "Cancel"
   - Select Dismiss → dismiss

2. **Bulk clear** — a room menu action per spec §11.3:

   In the room menu (accessed from the room settings or header menu), add:
   - "Clear local messages in this room"

   Clicking shows a confirmation: "This will remove all local messages from this room. This cannot be undone." → confirm → calls `localMessages.clear(roomId)`.

3. **Persistence** — dismissed messages are removed from `local_messages` table (or marked dismissed if soft-delete is preferred):

   **Option A (hard delete):** `DELETE FROM local_messages WHERE id = ?`
   **Option B (soft delete):** `UPDATE local_messages SET dismissed_at = ? WHERE id = ?`

   **Decision:** hard delete. Local messages are not server-backed; there's no recovery expected. Hard delete keeps the table small.

4. **No auto-expiry** — per spec, local messages persist until dismissed. The `dismissed_at` field in the schema exists but is unused in v1 (kept for potential future features).

   **Correction:** if we do hard delete, the `dismissed_at` field is unused. But keeping it doesn't hurt.

5. **Confirmation for bulk clear** — per spec, no confirmation is required for individual dismissals. Bulk clear shows a confirmation because it's destructive across the room.

6. **Local message re-add after dismiss** — if a command is re-run, a new local message is created (with a new ID). The dismissed message doesn't come back. This is correct behavior.

7. **Gesture implementation** — pointer events for swipe:

   ```js
   client({ refs, signal, localMessages, state }) {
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
       if (dy > Math.abs(dx)) { tracking = false; return }
       if (dx < 0) {
         refs('bubble').style.transform = `translateX(${Math.max(dx, -120)}px)`
       }
     }, { signal })

     refs('bubble').addEventListener('pointerup', (e) => {
       if (!tracking) return
       const dx = e.clientX - startX
       refs('bubble').style.transform = ''
       if (dx < -80) {
         localMessages.dismiss(state.messageId)
       }
       tracking = false
     }, { signal })
   }
   ```

8. **Add to room menu** — find the room menu component (created in V2-47d, the room settings drawer) and add the action. If the room menu isn't a discrete component, add the action to the room settings section (Media & Storage or a dedicated "Local data" section).

9. **Bulk clear action:**

   ```js
   async function bulkClear(roomId) {
     const confirmed = await showConfirmation({
       title: 'Clear local messages',
       body: 'This will remove all local messages from this room. This cannot be undone.',
       confirmLabel: 'Clear',
       variant: 'danger'
     })
     if (!confirmed) return
     await localMessages.clear(roomId)
     toast('Local messages cleared')
   }
   ```

10. **i18n keys:**
    - `local_msg_dismiss` — "Dismiss"
    - `local_msg_dismiss_cancel` — "Cancel"
    - `local_msg_bulk_clear` — "Clear local messages in this room"
    - `local_msg_bulk_confirm_title` — "Clear local messages"
    - `local_msg_bulk_confirm_body` — "This will remove all local messages from this room. This cannot be undone."
    - `local_msg_bulk_confirm_action` — "Clear"
    - `local_msg_bulk_cleared` — "Local messages cleared"

**Constraints:**

- Do not implement auto-expiry. Local messages persist until dismissed.
- Do not show a confirmation for individual dismissals. Only bulk clear needs confirmation.
- Do not interfere with normal message dismissal (tombstoned messages) — this is only for local messages.
- Do not allow dismissing another user's local messages (local messages are always own).

**Acceptance criteria:**

1. Swipe-left dismisses on mobile.
2. Hover shows dismiss button on desktop.
3. Long-press shows confirmation menu.
4. Bulk clear action in room menu.
5. Bulk clear confirms, then clears.
6. Dismissed messages don't reappear.
7. Passes `@axe-core/playwright`.
8. Screenshots at mobile, desktop.

**Verification steps:**

```bash
pnpm test:batch extensions --grep "local message dismissal"
# Playwright:
#   - send /help (creates local message)
#   - swipe-left → assert message gone
#   - hover → assert dismiss button
#   - bulk clear → assert all messages gone
```

**Out of scope:**

- Auto-expiry (not in spec)
- Local message search (search deferred to v1.1)
- Bulk dismiss without confirmation (v1.1 if users complain)

**Notes for future readers:**

Local messages are the app's "system voice." They're the output of commands, system notifications, and (v2) bot results. The ability to dismiss them is important — a user who has run `/status` 20 times doesn't want a wall of local messages cluttering their thread.

The three interaction methods (swipe, hover, long-press) cover all platforms and all user preferences. Mobile users expect swipe; desktop users expect hover; both support long-press as a fallback.

Bulk clear is essential for cleanup. A room with 50 local messages from testing becomes noise. Bulk clear lets users reset without individual dismissals.

Hard delete is the right choice for local messages. They're not server-backed; there's no expectation of recovery. Soft delete would just leave dead rows.

---

## 7. Wave 4 — Documentation

---

### V2-43 Extension authoring guide publication

**Size:** M
**Spec reference:** Client Spec §26 (Extension System) — the entire specification, translated into authoring guidance

**Deliverables:**

```
packages/app/docs/
├── extensions.md                        (the main authoring guide)
├── extensions/
│   ├── getting-started.md              (first extension tutorial)
│   ├── context.md                      (ExtensionCtx reference)
│   ├── surfaces.md                     (list, detail, rail, slots)
│   ├── events.md                       (emits, publicEvents, listens)
│   ├── commands.md                     (declarative commands)
│   ├── settings.md                     (declarative settings)
│   ├── sessions.md                     (session types)
│   ├── storage.md                      (ctx.storage)
│   ├── preferences.md                  (ctx.preferences)
│   ├── fetch.md                        (ctx.fetch with proxy/direct)
│   └── validation.md                   (build-time rules)
```

**Requirements:**

1. **`extensions.md`** — the main guide. Covers:

   - What an extension is (client-only UI, no server behavior)
   - The `defineExtension` object shape
   - Relationship to Coralite (extensions are plugins, from Coralite's perspective)
   - Build-time validation (list the 9 rules)
   - Version requirements (`hostApi: '^1.0'`, `apiVersion: '1.0.0'`)
   - Link to sub-guides for each topic

2. **`getting-started.md`** — a first extension tutorial:

   - "Build a hello-world extension" walkthrough
   - Minimal extension object
   - Add a rail entry
   - Add a list surface
   - Add a detail surface
   - Run the build
   - See the extension in the app

3. **`context.md`** — the complete `ExtensionCtx` reference:

   - Every field documented with type and purpose
   - Example usage for each field
   - Note on `$state` vs `state` distinction (read-only app store vs writable extension state)
   - Note on plugin contexts (available in every callback)
   - Note on `signal` (abort on deactivation)

4. **`surfaces.md`** — how to declare and use surfaces:

   - Rail entry (icon, order, badge, visibility)
   - List surface (route, title, component, actions, empty/loading/error)
   - Detail surface (panel vs overlay, back behavior, scope)
   - Badge as plain function (no `deps` array — signals handle tracking)

5. **`events.md`** — the event system:

   - Three mechanisms: `emits`, `publicEvents`, `listens`
   - Flat schemas only (no nested objects)
   - Schema match validation
   - Common public events (list from core.chat, core.media, etc.)

6. **`commands.md`** — declarative commands:

   - The `commands` array
   - Command name format
   - Arg declarations (positional only in v1)
   - Handler signature
   - Result types
   - Timeout behavior (5s)

7. **`settings.md`** — declarative settings:

   - The `settings` array
   - All 12 field types with examples
   - Secret handling (write-only)
   - Room-scoped file settings
   - Derived commands (auto-generated)
   - Reserved keys (`_runtime:`, `_system:`)

8. **`sessions.md`** — session types:

   - The `sessions` array
   - Session type structure
   - Metadata and signaling schemas
   - Integration with the session UI (V2-72)

9. **`storage.md`** — `ctx.storage`:

   - Device-local, encrypted
   - Not synced
   - 5MB quota
   - Cleared on "logout and clear data"

10. **`preferences.md`** — `ctx.preferences`:

    - Synced across devices
    - 64KB value limit
    - `ext:<id>:` prefix handled automatically
    - Subscribe to changes

11. **`fetch.md`** — network access:

    - `ctx.fetch(url, opts)` — proxy by default, SSRF-guarded
    - `ctx.fetchUserUrl(url, opts)` — proxy with user IP
    - `transport: 'proxy' | 'direct' | 'auto'`
    - Auth header rules (must use `direct`)
    - Origin consent flow

12. **`validation.md`** — the build-time validation rules:

    - All 9 checks
    - How to fix each error
    - Common mistakes
    - Corollary: what gets past validation

13. **Common patterns section** in `extensions.md`:

    - Conditional rail entry (operator console pattern)
    - Slot mounting
    - State persistence with `ctx.storage`
    - Cross-extension communication via public events
    - **The `hostApi: '^1.0'` clarification** (correct version, not `'^2.0'`)
    - **`consume` is a Coralite component block, not an extension-object field** (clarified)
    - **Plugin context reaches every block** (getters, style, slots, provide, client)

14. **Operaotor console example** — a full worked example that ties together:

    - Conditional rail entry
    - List surface with `lists.bind`
    - Detail surface with composer
    - Settings
    - Preferences
    - Events

    This can reference the engine team's operator console as the canonical example.

15. **Migration from the old spec** — for extensions written against an earlier SDK version:

    - Signature changes (style, slots)
    - `consume` clarification
    - `hostApi` version correction

16. **Publish** — the docs site generator (Coralite's docs pipeline or similar) builds from these files. Confirm they render correctly at `docs/index.html` or equivalent.

**Constraints:**

- Do not duplicate content. If two guides cover the same concept, link between them.
- Do not include internal SDK implementation details. Only the public surface.
- Do not commit to features that don't exist yet (bots, capsules, Kiko). Reference "v2" where relevant.
- Do not skip the "what gets past validation" section. Extension authors need to know the boundaries.

**Acceptance criteria:**

1. All guides exist and render.
2. Getting-started tutorial produces a working extension when followed verbatim.
3. Every `ExtensionCtx` field is documented.
4. All 9 validation rules are documented.
5. Operator console example is complete.
6. Migration notes for old spec are present.
7. Links between guides work.
8. Docs render at `docs/index.html` (or equivalent).

**Verification steps:**

```bash
# Follow the getting-started guide from scratch
# Assert: extension builds, appears in app, works
pnpm docs:build
# Open docs/index.html, verify all pages render
```

**Out of scope:**

- API reference auto-generation (manual docs in v1)
- Video tutorials
- Extension marketplace or discovery

**Notes for future readers:**

The authoring guide is where extensions become a platform, not just a feature. Without good docs, no one writes extensions. With good docs, extensions are how the app grows.

The operator console is the canonical example because it exercises every feature: conditional rail entry, list surface, detail surface with composer, settings, preferences, events. If the operator console works, the SDK is proven.

The "what gets past validation" section is deliberately critical. Extension authors often want to know "can I do X?" The validation rules say what's blocked; the docs also need to say what's allowed. Otherwise, authors over-constrain themselves.

The getting-started tutorial must work. If it doesn't, no one will trust the rest. Test it by following it literally, as a new user would.

---

## 8. Phase acceptance criteria

The phase is complete when:

1. All 4 base tasks (V2-37, V2-38, V2-39, V2-43) plus however many SDK gap tasks V2-V-17 revealed have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase N section documenting:
   - The complete `ExtensionCtx` surface
   - All 9 validation rules
   - The vocabulary command output
   - The declarative commands format
   - The declarative settings format (12 field types)
   - The secret handling pattern
   - The derived commands pattern
3. Feature checklist against Client Spec §26:
   - §26.1 Overview and Boundary ✅
   - §26.2 defineExtension ✅ (via V2-201 or existing SDK)
   - §26.3 Extension Object ✅
   - §26.4 Context (ExtensionCtx) ✅
   - §26.5 Surfaces and Routes ✅ (from earlier phases; verified in V2-201)
   - §26.6 Slots ✅ (from earlier phases; verified in V2-201)
   - §26.7 Events ✅ (from earlier phases; verified in V2-201)
   - §26.8 Sessions ✅ (from earlier phases; verified in V2-201)
   - §26.9 Preferences ✅ (from earlier phases; verified in V2-201)
   - §26.10 Storage ✅ (from earlier phases; verified in V2-201)
   - §26.11 Fetch ✅ (from earlier phases; verified in V2-201)
   - §26.12 Lifecycle ✅ (from earlier phases; verified in V2-201)
   - §26.13 Build-Time Validation ✅
   - §26.14 Naming Conventions ✅ (documented in V2-43)
   - §26.15 Vocabulary Command ✅
4. End-to-end tests pass:
   - Build a sample extension from the getting-started guide
   - Verify it appears in the rail
   - Verify commands work
   - Verify settings work
   - Verify `ctx` fields
5. All Playwright tests pass.
6. `pnpm --filter @atoll/app build` succeeds for all six platforms.
7. `@axe-core/playwright` passes on extension settings and command palette.
8. Documentation renders correctly.
9. No regressions to earlier phases.
10. Core extensions (chat, calls, settings) continue to work.
11. The `atoll-chat extensions vocab` command produces complete output.

---

## 9. What this unlocks

- **The extension platform is real.** Developers outside the core team can build extensions against a documented, validated SDK. The app becomes a platform, not just a product.
- **Phase O (Security)** — extensions can build on the security infrastructure (KT verification, safety numbers) if needed.
- **Phase P (Platform)** — extension systems that need native integration (biometrics, file pickers) use the platform plugin contexts.
- **Phase Q (Build pipelines)** — extension builds are part of the app build pipeline.
- **v2 extensions** — bots (v2) and capsules (v2) are extensions with additional SDK features. Their path is defined by the SDK completed in Phase N.
- **Third-party development** — external teams can now build extensions against a stable, documented SDK.

**The app becomes extensible in a genuine sense.** Every future feature that fits the "client-only UI capability" pattern can be an extension, not a core change.

---

## 10. Deferred from this phase

- **Extension installation UI** — v1.1. Extensions in v1 ship with the app bundle (registered at build time).
- **Extension permissions UI** — v1.1. The permissions modal exists (V2-97) but full grant flow is v1.1.
- **Extension marketplace** — not in spec.
- **Extension updates** — v1.1. Extensions in v1 are static once installed.
- **Extension hot reload** — dev-only tooling, not user-facing.
- **Extension isolation** (sandboxed execution) — v1.1. Extensions run in the same JS context as the app; policy-enforced by build-time validation.
- **Extension SDK for other languages** — not applicable (JS/TS only).
- **Rich extension error boundaries** — v1.1. Extensions that throw are caught and surfaced; granular isolation is v1.1.
- **Cross-extension state sharing beyond `publicEvents`** — not in spec.
- **Named command args** — v1.1 (positional only in v1).
- **Extension-provided custom components for settings** — v1.1. Declarative-only in v1.

---

**End of Phase N.**

---

## Ready for Phase O?

Say "yes" and I'll write `15-phase-o-security.md`. This phase builds the remaining security infrastructure: Key Transparency for user identity verification, safety numbers, blocked users enforcement, and emergency wipe. Roughly 3–4 tasks. When Phase O is done, every trust feature in the spec is functional.

## User

Yes

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-24 deleted; no bots; X25519 proxy.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- All 34 plugins are now registered at their canonical positions; `extensionPlugin` occupies
  position 33 and is validated by the V2-00g regression test.
- `@atoll/extend` is consumed, not modified. V2-V-17 found it usable with gaps: no
  `defineCommand`/`defineSetting`/`defineTrigger` exports and a `coralite@1.0.0-rc.5` peer dependency.
- `src/lib/extension-helpers.js` provides those three helpers locally with validation; they should be
  moved upstream by the SDK team. The peer-dependency bump to 1.5.0 is an SDK-team ask, not a local patch.
- No bots in v1. Extension proxy uses X25519 envelopes from Phase I.

### SDK gap resolution

V2-V-17's gaps are now closed upstream in `@atoll/extend`: `defineCommand`, `defineSetting` and
`defineTrigger` are exported from `src/definitions.js`, and the peer dependency is `coralite ^1.5.0`.
The app-side helper module was removed; tests import the helpers from `@atoll/extend` directly.
