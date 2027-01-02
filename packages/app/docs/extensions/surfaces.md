# Surfaces

An extension can contribute a rail entry, a list, a detail view, overlays and slot content.

## Rail

```js
rail: {
  icon: { name: 'gallery' },        // required
  order: 20,                       // required, lower comes first
  placement: 'top',                // 'top' (default) or 'bottom' desktop rail group
  badge: (ctx) => ctx.$state?.unread ?? null,  // plain function, returns string/number/null
  visible: (ctx) => ctx.$state?.user != null,   // optional predicate
  mobile: { placement: 'bottom', order: 2 }     // 'bottom' or 'more' (default 'more')
}
```

- `label` is required on the extension when `rail` is declared.
- `badge` takes a plain function - there is no `deps` array; the host re-evaluates it when state changes.

## List surface

```js
list: {
  route: 'media',
  title: 'Media',
  component: 'media-grid-view',
  surfaces: ['panel'],             // default ['panel']
  defaultSurface: 'panel',
  back: 'auto',
  scope: { roomId: 'string' },
  actions: [ /* toolbar actions */ ],
  slots: { /* named slot fillers */ },
  empty: { /* empty-state config */ },
  loading: { /* loading-state config */ },
  error: { /* error-state config */ }
}
```

- `component` must be a valid hyphenated custom element name.
- `scope` declares the route parameters the surface expects (`{ roomId: 'string' }`). They are exposed as `ctx.scope` and update via `ctx.onScopeChange`.

## Detail surface

Same shape as `list`, with a detail `route` and an `id` in the route. Details can render as a panel or an overlay:

```js
detail: {
  route: 'media-viewer',
  title: 'Media viewer',
  component: 'media-viewer-panel',
  surfaces: ['panel', 'overlay'],
  defaultSurface: 'panel',
  back: 'auto'
}
```

## Overlays

```js
overlays: [
  { route: 'hello-sheet', title: 'Hello', component: 'hello-sheet', surfaces: ['overlay'], scope: { roomId: 'string' } }
]
```

Overlay routes are opened with `ctx.present({ route: 'hello-sheet' })` and closed with `ctx.dismiss()`.

## Slots

Slots mount a component into a named host slot (`<slot-host name="chat.composer.above">`):

```js
slots: [
  {
    slot: 'chat.composerToolbar',
    component: 'hello-toolbar',
    order: 10,
    visible: (ctx) => ctx.scope?.roomId != null
  }
]
```

- `slot` format is `<shortId>.<slotName>`; the extension id namespace is implied.
- `order` controls placement among other fillers.
- `visible` is an optional predicate.

## Scope lifecycle

1. The router resolves the surface and builds a scope object from the route (`params` + `id`).
2. The host mounts the component and registers the scope.
3. On navigation, `extensions.updateScope(el, scope)` notifies `ctx.onScopeChange` listeners in `onActivate`/`onDeactivate` code.

Components read the same route with `router.getRoute()` when they need it inside their own `client()`.
