# The Extension Context (`ctx`)

Every callback (`onRegister`, `onActivate`, `onDeactivate`, event handlers, command handlers, trigger handlers, `rail.visible`, badge functions) receives a fresh `ctx` object. The reference implementation is `packages/extend/src/ctx.js`.

## Fields

| Field | Type | Purpose |
|---|---|---|
| `id` | `string` | The extension id (`vendor.example`). |
| `$state` | `object \| undefined` | Read-only app store snapshot (rooms, user, settings). Use `storeActions` for writes. |
| `state` | `object` | Writable extension state. Persists for the lifetime of the extension, not across reloads. |
| `signal` | `AbortSignal` | Aborts when this invocation/extension is deactivated. Pass it to every listener. |
| `platform` | `'mobile' \| 'tablet' \| 'desktop'` | Current platform category. |
| `runtime` | `'web' \| 'capacitor' \| 'tauri'` | Current host runtime. |
| `surface` | `string \| null` | `'rail'`, `'list'`, `'detail'`, `'overlay'`, `'slot'` or `'command'` depending on the invocation. |
| `scope` | `object \| null` | Route scope (e.g. `{ roomId }`) for surfaces that declare one. |
| `selection` | `object \| null` | Selected item for detail/overlay invocations. |
| `position` | `object \| null` | Slot position metadata when mounted into a slot. |
| `onScopeChange(cb)` | `Function` | Subscribe to scope updates; returns an unsubscribe function. |
| `storage` | `object` | Device-local extension storage (requires `storage` permission). See [storage.md](storage.md). |
| `preferences` | `object` | Synced extension preferences. See [preferences.md](preferences.md). |
| `fetch` | `Function` | SSRF-guarded proxied fetch (requires `network`). See [fetch.md](fetch.md). |
| `fetchUserUrl` | `Function` | Proxied fetch that forwards the user's IP. |
| `capabilities` | `object \| undefined` | Server capabilities snapshot. |
| `navigate(route)` | `Function` | Navigate within the app router. |
| `back()` | `Function` | Go back one route. |
| `present(route)` | `Function` | Open an overlay route. |
| `dismiss()` | `Function` | Close the current overlay. |
| `toast(message)` | `Function` | Short transient message. |
| `notify(message, opts)` | `Function` | In-app notification banner. |
| `openExternal(url)` | `Function` | Open an http(s) URL in a new tab (other protocols are rejected). |
| `asset(path)` | `Function` | Resolve a bundled extension asset URL. |
| `hasPermission(name)` | `Function` | Whether the extension declares (and the host grants) a permission. |
| `emit(event, detail)` | `Function` | Emit a declared event. See [events.md](events.md). |
| `t(key, vars)` | `Function` | Translation lookup. |
| `sessions` | `object \| undefined` | Sandboxed session facade, only when the extension declares `sessions`. |
| `auth`, `chat`, `socket`, `crypto`, ... | plugin contexts | Raw core plugins, **only for first-party `core.*` extensions**. |

## `$state` vs `state`

- `ctx.$state` is the read-only app store (`rooms`, `user`, `settings`, ...). Mutating it does nothing.
- `ctx.state` is your extension's own writable scratch state. Anything you need after a reload belongs in `ctx.preferences` or `ctx.storage` instead.

```js
onActivate(ctx) {
  const rooms = ctx.$state?.rooms ?? []
  ctx.state.lastRoomCount = rooms.length
  ctx.state.sorted = [...rooms].sort((a, b) => a.name.localeCompare(b.name))
}
```

## Plugin contexts

The stable `ctx` API (plus `storage`, `preferences` and `sessions`) is the third-party contract. First-party `core.*` extensions additionally receive the raw core plugin contexts (`chat`, `call`, `p2p`, `push`, `settings`, ...) because they ship with the app; that access is not available to vendor extensions.

## The abort `signal`

Every callback gets a `signal` that aborts when the extension is deactivated or the surface unmounts. Always pass it to DOM listeners:

```js
onActivate(ctx) {
  window.addEventListener('resize', () => {}, { signal: ctx.signal })
}
```
