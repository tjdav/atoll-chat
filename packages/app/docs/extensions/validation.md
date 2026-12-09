# Validation

`defineExtension` validates the object immediately (at build time and in unit tests). Errors include the JSON path (`$.commands[0].name: ...`) and a suggested fix. The implementation is `packages/extend/src/validate.js`.

## The rule groups

1. **Identity and versions** - `id` matches `^[a-z0-9]+(\.[a-z0-9-]+)+$` and does not use the reserved `core.` prefix; `apiVersion` is semver; `hostApi` is a valid range; `preferences` (deprecated) is rejected in favour of `settings`.
2. **Core surface shape** - `rail` requires `label`; `rail.icon.name` is non-empty; `rail.order` is finite; `rail.visible` is a function; `list`/`detail`/`overlays` are plain objects.
3. **Permissions** - every entry is in `['network', 'storage']`.
4. **Domains** - valid hostnames or `*.` wildcards.
5. **Overlays** - plain objects, unique routes within the extension.
6. **Slots** - `<shortId>.<slotName>` format, non-reserved slot, hyphenated component tag, finite `order`, function-or-null `visible`.
7. **Events** - `emits`/`publicEvents`/`listens` use `namespace:event-name`, flat schemas with primitive/union types, function handlers.
8. **Triggers** - non-empty unique ids, valid event names, function filter/handler.
9. **Commands** - valid kebab-case names, no core collisions, no duplicates, function handlers, string descriptions, positional args with known types (`string`, `number`, `boolean`, `select`) and options for `select`.
10. **Settings and sessions** - camelCase unique keys, known types and scopes, `file` requires `room` scope, session types are lowercase kebab-case with flat string metadata/signaling schemas.

(The implementation groups settings and sessions with the rest of the surface checks; the count above is for orientation.)

## Common mistakes

| Error | Fix |
|---|---|
| `id prefix 'core.' is reserved` | Use a vendor prefix: `vendor.my-ext`. |
| `unknown permission 'camera'` | Only `network` and `storage` exist; use a native bridge via the host instead. |
| `invalid event name` | Use `namespace:event-name`, lowercase kebab-case. |
| `command collides with a core command` | Rename it (`/hello`, not `/help`). |
| `session metadata values must be strings` | Metadata schemas are flat; values arrive as strings. |
| `preferences is deprecated` | Move keys into `settings` (`hidden: true` for non-UI keys). |

## What passes validation but can still fail at runtime

- Fetching an undeclared domain (checked when `ctx.fetch` is called).
- A missing permission (checked on use).
- Preferences over 64 KB or storage over 5 MB.
- Session types the server does not advertise.

Run the SDK tests after changing an extension:

```bash
pnpm --filter @atoll/extend test
```
