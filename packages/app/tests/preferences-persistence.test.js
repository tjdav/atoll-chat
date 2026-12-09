import assert from 'node:assert/strict'
import { test } from 'node:test'

import preferencesPlugin from '../src/plugins/preferences-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { createNodeDriver } from './helpers/sqlite.js'

const createContext = async () => {
  const storage = (await storagePlugin.client.context({}))({})
  await storage.openSqlite('u1', { driver: createNodeDriver() })

  const key = crypto.getRandomValues(new Uint8Array(32))
  const secureStorage = {
    get: async (name) => (name === 'derived:preferences_key' ? Buffer.from(key).toString('base64url') : null)
  }
  const auth = { session: () => ({ user_id: 'u1' }), onSessionChange: () => {} }
  const open = async () => (await preferencesPlugin.client.context({}))({ storage, secureStorage, auth })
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
  const storage = (await storagePlugin.client.context({}))({})
  await storage.openSqlite('u2', { driver: createNodeDriver() })
  const prefs = (await preferencesPlugin.client.context({}))({
    storage,
    secureStorage: { get: async () => null },
    auth: { session: () => ({ user_id: 'u2' }), onSessionChange: () => {} }
  })

  prefs.set('app:theme', 'light')
  await prefs.settled()
  const sqlite = await storage.openSqlite('u2')
  assert.deepEqual(await sqlite.repos.userPreferences.all(), [])
  assert.equal(prefs.get('app:theme'), 'light')
})
