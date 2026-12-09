# Session Types

Extensions can declare realtime session types (voice rooms, watch parties, ...). The session plugin creates, joins, rosters and signals them; the extension declares the shape.

## Declaration

```js
sessions: [
  {
    type: 'voice',                // lowercase kebab-case
    maxParticipants: 12,
    maxPerRoom: 10,
    heartbeatInterval: 15,        // seconds
    metadata: {                   // flat schema, string values only
      schema_version: 'number',
      name: 'string',
      icon: 'string',
      description: 'string'
    },
    signaling: {                  // per-message-type flat schemas
      offer: { sdp: 'string' },
      answer: { sdp: 'string' },
      candidate: { candidate: 'string' }
    }
  }
]
```

## Rules

- `type` must be lowercase kebab-case and unique across loaded extensions.
- `metadata` and `signaling` schemas are flat maps of key → `'string'`/`'number'`/`'boolean'`; metadata values are validated as strings on the wire.
- Declaring `sessions` gives your extension `ctx.sessions`, a sandboxed facade for:

```js
const session = await ctx.sessions.create('voice', { roomId, metadata: { name: 'Standup' } })
await ctx.sessions.join(roomId, session.id)
ctx.sessions.list(roomId)
await ctx.sessions.leave(roomId, session.id)
```

The installed session types are also configured on the server (`SESSION_TYPES_CONFIG_PATH`); an extension type only works when the server advertises it.

## Integration with the session UI

The hangouts extension is the reference implementation (`packages/app/src/extensions/hangouts`): it declares the `voice` type and its components render the roster, join/leave controls and the call strip. See `packages/app/src/plugins/session-plugin.js` for the runtime API.
