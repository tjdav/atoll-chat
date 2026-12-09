# Preferences (`ctx.preferences`)

Synced, per-extension key/value preferences backed by the `user_preferences` table and encrypted with the user's `preferences_key`.

## API

```js
await ctx.preferences.set('greeting', 'Hello')
const greeting = await ctx.preferences.get('greeting')
await ctx.preferences.delete('greeting')
const unsub = ctx.preferences.subscribe('greeting', (value) => {}, { signal: ctx.signal })
```

- Keys are namespaced with `ext:<extensionId>:` automatically.
- Values are JSON-serializable.
- **Per-value limit: 64 KB** (configurable).
- `subscribe` accepts `{ signal }` (or an `AbortSignal`) and returns an unsubscribe function.

## Key rules

Keys must be camelCase (`^[a-z][a-zA-Z0-9]*$`) and must not:

- start with `_`
- use the prefixes `_system:`, `_runtime:` or `app:`
- be `room_order`

These are reserved for the host.

## Secrets

Keys declared as `type: 'secret'` settings are stored in secure storage instead:

- `get` returns whether a value exists (never the value).
- `subscribe` throws.
- `delete` removes it.

## Sync

Preferences sync through the server (encrypted client-side), so the same value is available on every device. Offline writes are merged when the session syncs. Secret values are device-local.

## Declarative settings

Most extensions should declare `settings` (see [settings.md](settings.md)) and let the Settings UI render them; `ctx.preferences` is for reading/subscribing from code.
