# Extension Authoring Guide

Atoll Chat extensions are client-only UI and integration plugins. They run in the same web app as the shell, declare what they need up front, and are validated at build time. The Extension SDK is `@atoll/extend`.

## What an extension is

- **Client-only UI.** Extensions add rail entries, list/detail surfaces, overlays, slots, commands, settings and session types. They never own server behavior - the Rust server exposes plain HTTP endpoints that the app calls.
- **A Coralite plugin.** From the framework's perspective an extension is a plugin registered in the app's plugin list; its components are ordinary Coralite custom elements.
- **Declarative.** `defineExtension({...})` describes surfaces, events, commands and settings in one object. The host mounts and routes them; you usually do not write manual registration code.
- **Sandboxed.** Only the context (`ctx`) you receive is available: scoped storage/preferences, proxied fetch for declared domains, and gated core plugins for first-party `core.*` extensions.

## The `defineExtension` shape

```js
import { defineExtension } from '@atoll/extend'

export default defineExtension({
  id: 'vendor.example',          // required, lowercase dot-separated
  apiVersion: '1.0.0',           // required, semver
  hostApi: '^1.0',               // required, semver range
  label: 'Example',             // required when rail is declared
  permissions: ['storage', 'network'],
  domains: ['api.example.com', '*.example.org'],
  rail: { /* ... */ },
  list: { /* ... */ },
  detail: { /* ... */ },
  overlays: [ /* ... */ ],
  slots: [ /* ... */ ],
  emits: [ /* ... */ ],
  publicEvents: [ /* ... */ ],
  listens: [ /* ... */ ],
  triggers: [ /* ... */ ],
  commands: [ /* ... */ ],
  settings: [ /* ... */ ],
  sessions: [ /* ... */ ],
  assets: [ /* ... */ ],
  onRegister(ctx) {},
  onActivate(ctx) {},
  onDeactivate(ctx) {}
})
```

The full normalized field list is in `packages/extend/src/normalize.js`; each field is documented in the sub-guides below.

## Version requirements

- `apiVersion` is the SDK version you built against (`1.0.0` today).
- `hostApi` is the range of host versions you support (`^1.0`).
- The host rejects an extension whose `hostApi` does not match at load time.

## Build-time validation

`defineExtension` validates the object when the app builds (and in `pnpm --filter @atoll/extend test`). The checks cover ids, versions, permissions, domains, overlays, slots, events, listeners, triggers, commands, settings and sessions. [validation.md](extensions/validation.md) lists them with fixes.

## Naming conventions

- Extension id: `^[a-z0-9]+(\.[a-z0-9-]+)+$`, e.g. `vendor.my-ext`. The `core.` prefix is reserved for first-party extensions.
- Event names: `namespace:event-name` (`chat:message-sent`).
- Routes: lowercase kebab-case (`media-viewer`).
- Preference/setting keys: `^[a-z][a-zA-Z0-9]*$` (camelCase).

## Sub-guides

| Topic | Guide |
|---|---|
| First extension walkthrough | [extensions/getting-started.md](extensions/getting-started.md) |
| `ctx` reference | [extensions/context.md](extensions/context.md) |
| Rail, list, detail, overlays, slots | [extensions/surfaces.md](extensions/surfaces.md) |
| Events and triggers | [extensions/events.md](extensions/events.md) |
| Slash commands | [extensions/commands.md](extensions/commands.md) |
| Declarative settings | [extensions/settings.md](extensions/settings.md) |
| Session types | [extensions/sessions.md](extensions/sessions.md) |
| `ctx.storage` | [extensions/storage.md](extensions/storage.md) |
| `ctx.preferences` | [extensions/preferences.md](extensions/preferences.md) |
| `ctx.fetch` / `ctx.fetchUserUrl` | [extensions/fetch.md](extensions/fetch.md) |
| Validation rules | [extensions/validation.md](extensions/validation.md) |
