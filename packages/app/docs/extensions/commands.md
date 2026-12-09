# Commands

Extensions can register slash commands that appear in the composer's `/` palette.

## Declaration

```js
commands: [
  {
    name: 'hello',
    description: 'Say hello',
    args: [
      { name: 'who', type: 'string', required: false }
    ],
    handler: async (args, ctx) => {
      ctx.toast(`Hello ${args.who ?? 'world'}`)
      return { type: 'none' }
    }
  }
]
```

## Rules

- `name` must match `^[a-z][a-z0-9-]*$`.
- Names colliding with core commands (`help`, `status`, `theme`, `leave`, `whoami`, `commands`) are rejected.
- Names must be unique within the extension and across loaded extensions.
- `description` is a string shown in the palette.
- `args` are positional (v1 has no flags). Each arg declares `name`, `type` (`string`, `number`, `boolean`, `select`) and optional `required`/`options`.
- `select` args must declare a non-empty `options` array.

## Handler

```js
handler: async (args, ctx) => { /* ... */ }
```

- `args` is an array of parsed positional values (strings unless typed).
- `ctx` is the extension context.
- Return a result object:
  - `{ type: 'none' }` - nothing to show.
  - `{ type: 'message', content: '...' }` - post a local message into the room.
  - `{ type: 'toast', content: '...' }` - transient notice.
- The handler has a **5 second timeout**; after that the command is considered failed. For longer work return `{ type: 'none' }` immediately and emit an event when the work finishes.

## Derived commands

Declarative settings with `deriveCommand: true` (see [settings.md](settings.md)) automatically generate a command to get/set the value, so users can change settings from the palette without extra code.
