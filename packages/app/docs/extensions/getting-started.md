# Getting Started

Build a minimal extension with a rail entry, a list surface and a detail surface.

## 1. Create the extension

```
packages/app/src/extensions/hello/
├── index.js
└── components/
    ├── hello-list-view.html
    └── hello-detail-view.html
```

```js
// index.js
import { defineExtension } from '@atoll/extend'

export default defineExtension({
  id: 'vendor.hello',
  apiVersion: '1.0.0',
  hostApi: '^1.0',
  label: 'Hello',
  rail: {
    icon: { name: 'cup-hot' },
    order: 90
  },
  list: {
    route: 'hello',
    title: 'Hello',
    component: 'hello-list-view'
  },
  detail: {
    route: 'hello-detail',
    title: 'Hello detail',
    component: 'hello-detail-view'
  }
})
```

## 2. Add a list component

```html
<template id="hello-list-view">
  <section aria-label="Hello list">
    <h2>{{ title }}</h2>
    <button type="button" ref="openBtn">Open detail</button>
  </section>
</template>

<script type="module">
  export function server() {
    return { title: 'Hello' }
  }

  export function client({ router, refs, signal }) {
    refs('openBtn').addEventListener('click', () => {
      router.navigate({ rail: 'vendor.hello', list: 'hello', detail: 'hello-detail', id: 'greeting' })
    }, { signal })
  }
</script>
```

## 3. Add a detail component

```html
<template id="hello-detail-view">
  <section aria-label="Hello detail">
    <h2>Greeting</h2>
    <p>Hello from an extension.</p>
  </section>
</template>
```

## 4. Register the extension

Add it to the app's extension registry (see `packages/app/src/extensions/index.js`):

```js
import hello from './hello/index.js'

export const extensions = [
  // ...
  hello
]
```

## 5. Build and run

```bash
pnpm --filter @atoll/app dev
```

Open the app, find **Hello** in the rail (or under **More** on mobile) and click it. The list renders; the button opens the detail surface.

## 6. Verify before committing

```bash
pnpm --filter @atoll/extend test
pnpm --filter @atoll/app test:unit
CI=true pnpm --filter @atoll/app check
```

Next: read [context.md](context.md) for everything `ctx` offers, and [surfaces.md](surfaces.md) for the full surface options.
