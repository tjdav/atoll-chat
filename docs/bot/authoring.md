# Authoring Capsules and Recipes

This guide is for recipe authors and Capsule owners. Normative details live in
[`../specs/bot-spec-v1.md`](../specs/bot-spec-v1.md),
[`../specs/bobtail-spec-v1.md`](../specs/bobtail-spec-v1.md), and the JSON schemas under
`docs/specs/schemas/` (`capsule-manifest.schema.json`, `recipe.schema.json`,
`bot-ast.schema.json`, `primitive.schema.json`, `state-payload.schema.json`,
`asset-slot.schema.json`, `capsule-event.schema.json`, `command-payload.schema.json`,
`command-result.schema.json`).

## Capsule manifest

A versioned manifest is immutable once created. Visible metadata stored by the server includes:

- name, handle, description/icon metadata and version;
- surface declarations (`id`, `kind`, `scope`, optional `slot`, `label`, `role`, `exact anchor`);
- public command, settings, action and asset-slot declarations (schema only — never values);
- capability ceiling and dependency closure;
- network allowlist and recipe provenance;
- generated UI component tag and source;
- the encrypted bot bundle (`ast`, config, initial state, migrations) in `bot.encrypted`.

The server validates the manifest JSON schema and capability closure but treats the bot bundle
and UI source as opaque for content privacy. Only the runtime holds the bot command private key
needed to decrypt the bundle.

### Generated UI rules

Generated Coralite UI is mounted through the Capsule host, not through `innerHTML`, `eval` or an
iframe. It is restricted to the allowlisted primitives and safe event bridge:

- no direct network/DOM/storage APIs, dynamic imports, `eval`, inline handlers or inline styles;
- templates use flat `{{ token }}` placeholders with logic in synchronous getters;
- actions are declared in the manifest and emitted through the Capsule action bridge — the host
  validates the action name/args schema, encrypts them to the bot command key and posts a durable
  command;
- surface state comes from encrypted snapshots (shared + per-user overlay) and updates only when
  the sequence advances;
- `atoll://` asset references are resolved by the client asset layer into object URLs, never by
  generated code directly.

Recipes with `ui.mode = "generated"` can declare a deterministic declarative `ui.template`
(`class`, optional `title`/`initialText`, and a bounded tree of allowlisted structural or `ui-*`
nodes). The engine renders that tree into the generated Coralite component, validates template
attributes/actions against the exposed commands, and only then runs the static + reviewer gates.
Recipes without `ui.template` use the deterministic fallback template.

Client-side validation lives in `packages/app/src/lib/bot/capsule-ui.js` and
`capsule-host.js`; Worker/runtime-side validation mirrors schemas in `bot-proto` and
`bobtail-engine`. Before mounting, the host loads the Coralite `ui-*` primitive components used
by the validated template so generated controls keep their semantic buttons/inputs, styles and
keyboard behavior.

### Surfaces

Supported kinds are `modal`, `floating`, `sheet`, `popover`, `rail`, `list`, `detail`, and
`slot`. Supported scopes are `room`, `session`, and `user` (the latter is an installation property
inside a room, not a room-less invocation). Room metadata can disable surfaces per room; recipes
can constrain roles; the client filters the catalog and presents runtime states.

Floating surfaces persist their position per `(room, bot, surface)` through preferences. Session
surfaces show a session hint when state requires participation. Asset slots with `session` scope
offer session selectors derived from room sessions. Slot-kind surfaces declare a shell slot target
such as `chat.headerActions` and dock into matching `slot-host`s for the active room. `rail`,
`list`, and `detail` surfaces open from the room surface catalog into native shell docks: a rail
panel beside the rail, the list pane, or the detail pane, with close/Escape restoring the shell.
`modal`, `floating`, `sheet`, and `popover` surfaces open through the room surface catalog overlay.

### Settings

Settings declarations use scope `user`, `room`, or `bot` and flag `secret` when write-only.
Non-secrets are double-encrypted (client-readable copy + bot command copy); secrets are stored
only bot-encrypted and clients display Set/Replace state. Write permissions are enforced by the
server: `user` by that user, `room` by room owner/admin, `bot` by Capsule owner. Room setting
client copies derive their symmetric key from the room key material via
`room-setting-client-v1`; user copies use the user encryption key; bot-scope copies use the
owner's user key and the bot command key.

### State, timers, and migrations

State scopes include `bot`, `room`, `user`, `session`, and `user-room`. Requests support CAS
(`if_version`), atomic transactions, TTL/expiry, prefix listing and schema migrations. The AST
declares namespace schema versions and migrations; the runtime runs migration steps and calls
the server migration endpoint atomically, restoring a snapshot on failure. A failed migration
blocking an upgrade leaves the runtime pinned to the previous version. Server cleanup removes
expired state/commands/messages/surfaces and old event/audit data according to retention.

### Assets

Asset slots declare type, scope, required/multiple flags, accepted MIME types and max bytes. The
client encrypts asset bytes with a random AES-256-GCM content key, wraps the key to the room
publisher key (room/session scope) or recipient user key (user scope), uploads ciphertext through
the server and binds the asset to a version slot. Rebinding/rewrap is data-only and requires no
new Capsule version.

### Capabilities and grants

Capabilities are explicit and dependency-closed (for example `post_attachment` requires
`post_message`; reaction/edit/delete require `read_content`). Room owners/admins select the
approved subset from the recipe/Capsule ceiling; ordinary members cannot install bots. Room
grants gate all room-scoped bot operations; cross-bot state isolation is enforced server-side.

## Recommended authoring workflow

1. Start from a recipe via the builder (`/api/v1/capsules/build/match` → `compose`).
2. Inspect the composition and dry-run preview; preview artifacts are ephemeral.
3. Confirm deployment with the desired name/handle; handle changes and capability changes follow
   versioning rules.
4. Grant the Capsule to a room with the minimum needed capabilities.
5. Iterate on a new immutable version; use migrations for schema changes and expect room
   re-approval whenever capability requirements expand.
