# Storage (`ctx.storage`)

Device-local, per-extension key/value storage for caches and non-synced data.

## Permission

```js
permissions: ['storage']
```

Without the permission every call throws.

## API

```js
await ctx.storage.set('draft', { text: 'hi' })
const draft = await ctx.storage.get('draft')
await ctx.storage.delete('draft')
await ctx.storage.clear()
```

- Keys are namespaced automatically with `ext:<extensionId>:`; never include the prefix yourself.
- Values are JSON-serializable; the byte size is measured on the serialized value.
- **Quota: 5 MB per extension** (configurable by the host). Exceeding it throws.
- The backing store is the per-user SQLite database (`ext_storage` table), encrypted at rest by the platform.

## Characteristics

- **Device-local.** Not synced across devices.
- **Not a preference.** Use `ctx.preferences` for anything the user expects to keep across devices.
- **Cleared** by the "Sign out and clear local data" action and the emergency wipe.
- Available after the storage plugin has opened the user database, i.e. inside `onActivate` and later callbacks - not before login.

## When to use which

| Need | Use |
|---|---|
| Drafts, caches, scroll positions | `ctx.storage` |
| User settings, toggles, secrets | `ctx.preferences` / declarative `settings` |
| App data (rooms, messages) | Core plugins only (first-party) |
