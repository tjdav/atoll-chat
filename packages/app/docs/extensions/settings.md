# Settings

The `settings` array declares user-visible configuration. Values live in the user's synced preferences (or secure storage for secrets), are rendered by the Settings extension, and can drive commands automatically.

## Field shape

```js
settings: [
  {
    key: 'greeting',           // camelCase, unique inside the extension
    type: 'text',              // one of the 12 types below
    label: 'Greeting',
    description: 'Shown in the hello command.',
    default: 'Hello',
    scope: 'user',             // 'user' (default) or 'room'
    hidden: false,             // true = synced but not shown in Settings
    required: false,
    options: [ /* for select/multiselect */ ],
    deriveCommand: true        // generate a /command for this setting
  }
]
```

## The 12 types

| Type | Value | Notes |
|---|---|---|
| `text` | string | Free text. |
| `secret` | string | Write-only; stored in secure storage, reads return `true`/`false`. |
| `number` | number | Numeric input. |
| `boolean` | boolean | Toggle. |
| `select` | string | Requires `options`. |
| `multiselect` | string[] | Requires `options`. |
| `room-select` | string | Room id picker. |
| `user-select` | string | User id picker. |
| `time-range` | `{ start, end }` | Start/end time. |
| `duration` | number | Seconds/minutes picker. |
| `color` | string | Colour value. |
| `file` | string | File reference; requires `scope: 'room'`. |

## Scopes

- `scope: 'user'` (default) - one value per account, synced across devices.
- `scope: 'room'` - one value per room; required for `file` settings.

## Secrets

`type: 'secret'` values are write-only:

- `ctx.preferences.get(key)` returns whether a value exists, not the value.
- Subscribing to a secret key throws.
- Room members with access can use the secret server-side through the relevant feature; the client never reads it back.

## Reserved keys

Extensions cannot use keys starting with `_`, nor the prefixes `_system:`, `_runtime:` or `app:`, nor the key `room_order`. These belong to the host.

## Derived commands

With `deriveCommand: true`, the host registers a slash command named after the setting so users can read/update it without opening Settings.

## Accessing values in code

```js
onActivate(ctx) {
  const greeting = await ctx.preferences.get('greeting')
  ctx.preferences.subscribe('greeting', (value) => { ctx.state.greeting = value }, ctx.signal)
}
```

See [preferences.md](preferences.md) for the full preferences API.
