# Events

Extensions participate in the app event bus through four declarations: `emits`, `publicEvents`, `listens` and `triggers`.

## `emits` - events your extension sends

```js
emits: [
  { event: 'hello:greeting', schema: { name: 'string', count: 'number' } }
]
```

- Event names must match `namespace:event-name` (lowercase, kebab-case).
- Emit them with `ctx.emit('hello:greeting', { name: 'Ada', count: 1 })`.
- Only declared events can be emitted; the runtime validates the payload against `schema`.

## `publicEvents` - events other extensions/the shell can request from you

```js
publicEvents: [
  {
    event: 'hello:status',
    schema: { online: 'boolean' },
    handler: (detail, ctx) => ({ online: true })
  }
]
```

A public event is a request/response contract: consumers emit it and your `handler` returns the result.

## `listens` - events your extension reacts to

```js
listens: [
  {
    event: 'chat:room-selected',
    handler: (detail, ctx) => {
      ctx.state.activeRoomId = detail.roomId
    }
  }
]
```

Handlers run with the extension context; `detail` is the event payload.

## `triggers` - persistent, filtered reactions

```js
triggers: [
  {
    id: 'hello-message-trigger',
    event: 'chat:message-received',
    filter: (detail) => detail.roomId === 'r1',
    handler: async (detail, ctx) => { /* ... */ }
  }
]
```

- `id` must be unique within the extension.
- `filter` is optional; only matching events reach the handler.
- Unlike `listens`, triggers are meant for long-running background reactions and are registered once per activation.

## Schema rules

Schemas are **flat** maps of key → type string:

```js
schema: { roomId: 'string', callId: 'string', mode: 'voice|video' }
```

- Allowed types: primitive names (`string`, `number`, `boolean`) or unions with `|` (`voice|video`).
- No nested objects or arrays in schemas.
- Every emitted/consumed payload is validated against the declared schema.

## Common core events

| Event | Payload |
|---|---|
| `chat:room-selected` | `{ roomId }` |
| `chat:message-sent` | `{ roomId, messageId }` |
| `chat:message-received` | `{ roomId, messageId }` |
| `calls:started` | `{ roomId, callId, mode }` |
| `calls:ended` | `{ roomId, callId }` |

Check each core extension's `index.js` for the authoritative list.
