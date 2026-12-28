import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  STALE_BUILD_RELOAD_KEY,
  handleStaleChunkError,
  installStaleBuildHandling,
  isStaleChunkError
} from '../src/lib/stale-build.js'

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    peek: () => values
  }
}

function fakeScope() {
  const listeners = new Map()
  const events = []
  return {
    __events: events,
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    },
    dispatch: (type, event) => {
      events.push({ type, event })
      for (const listener of listeners.get(type) ?? []) listener(event)
    },
    location: { reload: () => { events.push({ type: 'reload' }) } }
  }
}

test('isStaleChunkError recognizes dynamic import/MIME failures and ignores ordinary network errors', () => {
  assert.equal(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/js/a.js')), true)
  assert.equal(isStaleChunkError(new TypeError('error loading dynamically imported module: https://x/a.js')), true)
  assert.equal(isStaleChunkError(new TypeError('Importing a module script failed.')), true)
  assert.equal(isStaleChunkError(new TypeError('Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of "text/html".')), true)
  assert.equal(isStaleChunkError(Object.assign(new Error('Loading chunk 7 failed.'), { name: 'ChunkLoadError' })), true)
  assert.equal(isStaleChunkError(new TypeError('Failed to fetch')), false)
  assert.equal(isStaleChunkError(new Error('Invalid username or recovery code')), false)
  assert.equal(isStaleChunkError(null), false)
})

test('handleStaleChunkError reloads once per tab and then requires manual reload', () => {
  const storage = fakeStorage()
  const scope = fakeScope()
  const err = new TypeError('Failed to fetch dynamically imported module: /assets/js/auth-client.js')

  assert.equal(handleStaleChunkError(err, { scope, storage }), 'reloading')
  assert.equal(storage.getItem(STALE_BUILD_RELOAD_KEY), '1')
  assert.equal(scope.__events.filter((e) => e.type === 'reload').length, 1)

  assert.equal(handleStaleChunkError(err, { scope, storage }), 'reload-required')
  assert.equal(scope.__events.filter((e) => e.type === 'reload').length, 1)

  assert.equal(handleStaleChunkError(new TypeError('Failed to fetch'), { scope, storage }), 'not-stale')
})

test('installStaleBuildHandling catches unhandled chunk rejections and plugin init errors once', () => {
  const scope = fakeScope()
  const storage = fakeStorage()
  scope.sessionStorage = storage
  scope.__atollStaleBuildHandled = false
  assert.equal(installStaleBuildHandling({ scope }), true)
  assert.equal(installStaleBuildHandling({ scope }), false)

  let prevented = false
  scope.dispatch('unhandledrejection', {
    reason: new TypeError('Failed to fetch dynamically imported module: /assets/js/auth-client.js'),
    preventDefault: () => { prevented = true }
  })
  assert.equal(prevented, true)
  assert.equal(storage.getItem(STALE_BUILD_RELOAD_KEY), '1')
  assert.equal(scope.__events.filter((e) => e.type === 'reload').length, 1)

  // Already reloaded once: a plugin init error must not reload again.
  scope.dispatch('coralite:plugin-init-error', {
    detail: { error: new TypeError('Failed to fetch dynamically imported module: /assets/js/other.js') },
    preventDefault: () => {}
  })
  assert.equal(scope.__events.filter((e) => e.type === 'reload').length, 1)
})
