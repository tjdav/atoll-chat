import assert from 'node:assert/strict'
import { test } from 'node:test'

import { actions } from '../src/lib/store/actions.js'
import { createStorePersistence } from '../src/lib/store/persistence.js'
import { selectors } from '../src/lib/store/selectors.js'

/** Minimal stand-in for the Coralite global store: per-key subscribe + notify. */
const createFakeStore = (initial = {}) => {
  const values = { ...initial }
  const subscribers = new Map()
  const store = {
    subscribe(key, callback) {
      if (!subscribers.has(key)) subscribers.set(key, new Set())
      subscribers.get(key).add(callback)
      return () => subscribers.get(key)?.delete(callback)
    }
  }
  for (const key of Object.keys(initial)) {
    Object.defineProperty(store, key, {
      enumerable: true,
      get: () => values[key],
      set: (value) => {
        values[key] = value
        for (const callback of subscribers.get(key) ?? []) callback(value)
      }
    })
  }
  return store
}

test('store actions write identity and composer state', () => {
  const store = createFakeStore({ user: null, composerEdit: null, composerReply: null, composerInsert: null })
  actions.setUser(store, { id: 'u1', displayName: 'Ada' })
  assert.equal(selectors.currentUser(store).displayName, 'Ada')
  assert.equal(selectors.isAuthenticated(store), true)

  actions.clearUser(store)
  assert.equal(store.user, null)
  assert.equal(selectors.isAuthenticated(store), false)

  actions.setComposerReply(store, { id: 'm1' })
  actions.setComposerEdit(store, { id: 'm2' })
  assert.equal(selectors.composerReply(store).id, 'm1')
  assert.equal(selectors.composerEdit(store).id, 'm2')
  actions.clearComposer(store)
  assert.equal(store.composerReply, null)
  assert.equal(store.composerEdit, null)

  actions.insertIntoComposer(store, { text: 'hello' })
  assert.equal(store.composerInsert.text, 'hello')
  assert.equal(typeof store.composerInsert.ts, 'number')
})

test('store actions append local messages without mutating the old array', () => {
  const store = createFakeStore({ localMessages: [] })
  const before = store.localMessages
  actions.addLocalMessage(store, { roomId: 'r1', content: 'one' })
  actions.addLocalMessage(store, { roomId: 'r2', content: 'two' })
  assert.notEqual(store.localMessages, before)
  assert.equal(before.length, 0)
  assert.equal(selectors.localMessages(store).length, 2)
  assert.deepEqual(selectors.localMessages(store, 'r1').map((entry) => entry.content), ['one'])
})

test('store persistence restores saved values and persists subscribed keys', async () => {
  const saved = new Map([['store:user', JSON.stringify({ id: 'u1' })]])
  const storage = {
    get: async (key) => saved.get(key) ?? null,
    set: (key, value) => saved.set(key, value)
  }
  const scheduled = []
  const store = createFakeStore({ user: null, composerReply: null })
  const persistence = createStorePersistence({
    store,
    storage,
    keys: ['user'],
    debounceMs: 10,
    schedule: (fn) => { scheduled.push(fn); return scheduled.length },
    cancel: () => {}
  })

  await persistence.restore()
  assert.deepEqual(store.user, { id: 'u1' })

  const cleanup = persistence.subscribe()
  store.user = { id: 'u2' }
  store.composerReply = { id: 'm1' } // not persisted
  assert.equal(scheduled.length, 1)
  scheduled[0]()
  assert.deepEqual(JSON.parse(saved.get('store:user')), { id: 'u2' })
  assert.equal(saved.has('store:composerReply'), false)

  cleanup()
  store.user = { id: 'u3' }
  assert.equal(scheduled.length, 1)
})

test('store persistence ignores corrupt saved values', async () => {
  const store = createFakeStore({ user: null })
  const persistence = createStorePersistence({
    store,
    storage: { get: async () => 'not-json', set: () => {} },
    keys: ['user']
  })
  await persistence.restore()
  assert.equal(store.user, null)
})
