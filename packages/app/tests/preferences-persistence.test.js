import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setSessionToken } from '../src/lib/auth/token-store.js'
import preferencesPlugin from '../src/plugins/preferences-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { createNodeDriver } from './helpers/sqlite.js'

const createContext = async ({ socket = null, capabilities = null } = {}) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  await storage.openSqlite('u1', { driver: createNodeDriver() })

  const key = crypto.getRandomValues(new Uint8Array(32))
  const secureStorage = {
    get: async (name) => (name === 'derived:preferences_key' ? Buffer.from(key).toString('base64url') : null)
  }
  const auth = { session: () => ({ user_id: 'u1' }), onSessionChange: () => {} }
  const open = async () => (await preferencesPlugin.client.context(testContext({})))(testContext({
    storage,
    secureStorage,
    auth,
    ...(socket ? { socket } : {}),
    ...(capabilities ? { capabilities } : {})
  }))
  return { storage, open }
}

test('preferences are stored encrypted and reload from SQLite', async () => {
  const { storage, open } = await createContext()
  const prefs = await open()
  await prefs.ready()

  prefs.set('app:theme', 'dark')
  prefs.set('ext:vendor.rss:token', { secret: 1 })
  await prefs.settled()

  const sqlite = await storage.openSqlite('u1')
  const row = await sqlite.repos.userPreferences.get('app:theme')
  assert.ok(row.value_encrypted instanceof Uint8Array)
  assert.equal(Buffer.from(row.value_encrypted).includes(Buffer.from('dark')), false, 'not plaintext')

  // A fresh plugin instance decrypts what was persisted.
  const reloaded = await open()
  await reloaded.ready()
  assert.equal(reloaded.get('app:theme'), 'dark')
  assert.deepEqual(reloaded.get('ext:vendor.rss:token'), { secret: 1 })

  reloaded.delete('app:theme')
  await reloaded.settled()
  assert.equal(await sqlite.repos.userPreferences.get('app:theme'), null)
})

test('set and delete resolve once the value is persisted', async () => {
  const { storage, open } = await createContext()
  const prefs = await open()
  await prefs.ready()

  await prefs.set('app:theme', 'dark')
  const sqlite = await storage.openSqlite('u1')
  assert.ok(await sqlite.repos.userPreferences.get('app:theme'), 'persisted before the promise resolved')

  assert.equal(await prefs.delete('app:theme'), true)
  assert.equal(await sqlite.repos.userPreferences.get('app:theme'), null)
  assert.equal(await prefs.delete('app:theme'), false)

  // Validation still fails synchronously, before anything is cached.
  assert.throws(() => prefs.set('_reserved', 1), /cannot start with _/)
  assert.equal(prefs.get('_reserved'), null)
})

test('subscribers receive values decrypted after the plugin loads', async () => {
  const { open } = await createContext()
  const first = await open()
  await first.ready()
  first.set('app:theme', 'dark')
  await first.settled()

  // Subscribing before the asynchronous load finishes must still get the value.
  const reloaded = await open()
  const seen = []
  reloaded.subscribe('app:theme', (value) => seen.push(value))
  await reloaded.ready()

  assert.deepEqual(seen, ['dark'])
})

test('without a preferences key nothing is persisted', async () => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  await storage.openSqlite('u2', { driver: createNodeDriver() })
  const prefs = (await preferencesPlugin.client.context(testContext({})))(testContext({
    storage,
    secureStorage: { get: async () => null },
    auth: { session: () => ({ user_id: 'u2' }), onSessionChange: () => {} }
  }))

  prefs.set('app:theme', 'light')
  await prefs.settled()
  const sqlite = await storage.openSqlite('u2')
  assert.deepEqual(await sqlite.repos.userPreferences.all(), [])
  assert.equal(prefs.get('app:theme'), 'light')
})

test('preferences mirror writes to and deletes from the server', async () => {
  setSessionToken('test-token')
  const requests = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    requests.push({
      url,
      method: init.method,
      auth: init.headers.authorization,
      body: init.body ? JSON.parse(init.body) : null
    })
    return { ok: true, status: 200 }
  }
  try {
    const { storage, open } = await createContext()
    const prefs = await open()
    await prefs.ready()

    prefs.set('app:theme', 'dark')
    await prefs.settled()
    const sqlite = await storage.openSqlite('u1')
    const row = await sqlite.repos.userPreferences.get('app:theme')
    assert.deepEqual(requests[0], {
      url: '/api/v1/users/me/preferences/app%3Atheme',
      method: 'PATCH',
      auth: 'Bearer test-token',
      body: { value: Buffer.from(row.value_encrypted).toString('base64url') }
    })

    prefs.delete('app:theme')
    await prefs.settled()
    assert.equal(requests[1].method, 'DELETE')
    assert.equal(requests[1].url, '/api/v1/users/me/preferences/app%3Atheme')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
})

test('reload applies rows written by another device and notifies subscribers', async () => {
  const { open } = await createContext()
  const prefs = await open()
  await prefs.ready()
  const seen = []
  prefs.subscribe('app:theme', (value) => seen.push(value))

  // A second instance stands in for the row a sync delta wrote.
  const other = await open()
  await other.ready()
  other.set('app:theme', 'light')
  await other.settled()

  assert.equal(await prefs.reload(), true)
  assert.deepEqual(seen, ['light'])
  assert.equal(prefs.get('app:theme'), 'light')
})

test('reload waits for pending local writes instead of dropping them', async () => {
  const { open } = await createContext()
  const prefs = await open()
  await prefs.ready()
  const seen = []
  prefs.subscribe('app:theme', (value) => seen.push(value))

  prefs.set('app:theme', 'dark')
  assert.equal(await prefs.reload(), true)
  assert.equal(prefs.get('app:theme'), 'dark')
  assert.equal(seen.at(-1), 'dark')
  await prefs.settled()
  assert.equal(prefs.get('app:theme'), 'dark')
})

test('a preference.updated event refetches the key and notifies subscribers', async () => {
  setSessionToken('test-token')
  const events = {}
  const socket = { on: (name, callback) => { events[name] = callback } }
  const originalFetch = globalThis.fetch
  try {
    const { storage, open } = await createContext({ socket })
    // Seed a real encrypted row so the refetched value decrypts.
    const seed = await open()
    await seed.ready()
    seed.set('app:theme', 'light')
    await seed.settled()
    const sqlite = await storage.openSqlite('u1')
    const row = await sqlite.repos.userPreferences.get('app:theme')

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        key: 'app:theme',
        value: Buffer.from(row.value_encrypted).toString('base64url'),
        user_seq: 9
      })
    })

    const prefs = await open()
    await prefs.ready()
    prefs.delete('app:theme')
    await prefs.settled()
    assert.equal(prefs.get('app:theme'), null)

    const seen = []
    prefs.subscribe('app:theme', (value) => seen.push(value))
    await events['preference.updated']({ key: 'app:theme' })
    assert.deepEqual(seen, ['light'])
    assert.equal(prefs.get('app:theme'), 'light')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
})

test('oversized preferences are rejected before they are stored', async () => {
  const { open } = await createContext()
  const prefs = await open()
  await prefs.ready()
  assert.throws(() => prefs.set('app:huge', 'x'.repeat(200_000)), /exceeds/)
  assert.equal(prefs.get('app:huge'), null)
})

test('the server capability lowers the encrypted size limit', async () => {
  const { open } = await createContext({
    capabilities: { get: async () => ({ preferences_max_encrypted_bytes: 64 }) }
  })
  const prefs = await open()
  await prefs.ready()
  assert.equal(prefs.maxBytes(), 64)
  assert.throws(() => prefs.set('app:big', 'x'.repeat(50)), /64-byte limit/)
  prefs.set('app:small', 'ok')
  assert.equal(prefs.get('app:small'), 'ok')
})
