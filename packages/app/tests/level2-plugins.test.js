import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import commandPlugin from '../src/plugins/command-plugin.js'
import outboxPlugin from '../src/plugins/outbox-plugin.js'
import preferencesPlugin from '../src/plugins/preferences-plugin.js'
import socketPlugin from '../src/plugins/socket-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import syncPlugin from '../src/plugins/sync-plugin.js'
import { createNodeDriver } from './helpers/sqlite.js'

test('preferences reject underscore-prefixed keys', async () => {
  const api = (await preferencesPlugin.client.context(testContext({})))(testContext({}))
  assert.throws(() => api.set('_system:thing', 1), /cannot start with _/)
  api.set('app:theme', 'auto')
  assert.equal(api.get('app:theme'), 'auto')
})

test('socket trigger applies the client- prefix', async () => {
  const api = (await socketPlugin.client.context(testContext({})))(testContext({}))
  const seen = []
  api.on('client-typing', (payload) => seen.push(payload))
  api.trigger('typing', { active: true })
  assert.deepEqual(seen, [{ active: true }])
})

test('outbox messages enter the queued state', async () => {
  const rows = new Map()
  const repo = {
    all: async () => [...rows.values()],
    upsert: async (row) => { rows.set(row.outbox_id, row) },
    remove: async (key) => { rows.delete(key) }
  }
  const api = (await outboxPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    storage: { openSqlite: async () => ({ repos: { outbox: repo } }) }
  }))
  const entry = await api.enqueue({ id: 'm1', roomId: 'r1', payload: { text: 'hi' } })
  assert.equal(api.pending(), 1)
  assert.equal(entry.state, 'queued')
})

test('command registry exposes core commands', () => {
  const api = commandPlugin.client.context(testContext({}))(testContext({}))
  assert.ok(api.list().some((command) => command.name === 'help'))
})

test('command registration rejects duplicates and keeps the original', () => {
  const api = commandPlugin.client.context(testContext({}))(testContext({}))
  const original = api.get('help')
  assert.equal(api.register({ name: 'Help', handler: () => ({ type: 'none' }) }), false)
  assert.equal(api.get('help').handler, original.handler)

  assert.equal(api.register({ name: '  Ping  ', source: 'ext', handler: () => ({ type: 'local_message', content: 'pong' }) }), true)
  assert.equal(api.get('ping').name, 'ping')
  assert.equal(api.register({ name: 'ping', handler: () => ({ type: 'none' }) }), false)
  assert.equal(api.list({ source: 'ext' }).filter((c) => c.name === 'ping').length, 1)

  assert.throws(() => api.register({ name: '   ' }), /non-empty name/)
})

test('status shows room-scoped MLS fields and dashes without a room', async () => {
  const api = commandPlugin.client.context(testContext({}))(testContext({
    crypto: { mls: () => ({ getEpoch: async (roomId) => (roomId === 'r1' ? 7 : null) }) },
    auth: { getToken: () => 'tok' }
  }))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const adds = String(url).endsWith('/pending-adds')
    return {
      ok: true,
      json: async () => (adds ? { pending_adds: [{}, {}] } : { removes: [{}] })
    }
  }
  try {
    const noRoom = await api.execute('status', [], {})
    const noRoomRows = noRoom.cardData.rows
    assert.equal(noRoomRows.find((row) => row.label === 'Chat version').value, '—')
    assert.equal(noRoomRows.find((row) => row.label === 'Pending removals').value, '—')

    const withRoom = await api.execute('status', [], { roomId: 'r1' })
    const rows = withRoom.cardData.rows
    assert.equal(rows.find((row) => row.label === 'Chat').value, 'r1')
    assert.equal(rows.find((row) => row.label === 'Chat version').value, '7')
    assert.equal(rows.find((row) => row.label === 'Pending invites').value, '2')
    assert.equal(rows.find((row) => row.label === 'Pending removals').value, '1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('command history records executed lines, newest first', async () => {
  const api = commandPlugin.client.context(testContext({}))(testContext({}))
  assert.deepEqual(api.history(), [])
  await api.execute('status', [], {})
  await api.execute('theme', ['dark'], {})
  assert.deepEqual(api.history(), ['/theme dark', '/status'])

  // Consecutive duplicates collapse; the cap keeps the newest.
  await api.execute('theme', ['dark'], {})
  assert.deepEqual(api.history(), ['/theme dark', '/status'])
  for (let index = 0; index < 60; index += 1) api.recordHistory(`/roll ${index}`)
  assert.equal(api.history().length, 50)
  assert.equal(api.history()[0], '/roll 59')
})

test('chat send returns a sending state', async () => {
  const api = (await chatPlugin.client.context(testContext({})))(testContext({}))
  const message = await api.send('r1', 'hello')
  assert.equal(message.sendState, 'sending')
})

test('chat message listeners clean up on abort', async () => {
  const api = (await chatPlugin.client.context(testContext({})))(testContext({}))
  const controller = new AbortController()
  const seen = []
  api.onMessage((message) => seen.push(message), controller.signal)
  controller.abort()
  assert.equal(typeof api.onMessage, 'function')
  assert.deepEqual(seen, [])
})

test('sync skips the network without a session token', async () => {
  const api = (await syncPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => null },
    secureStorage: { get: async () => null }
  }))
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return new Response('{}', { status: 200 })
  }
  try {
    const result = await api.sync()
    assert.equal(calls, 0)
    assert.equal(result.synced, false)
    assert.equal(api.status(), 'idle')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('sync applies the server room order to local storage', async () => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const sqlite = await storage.openSqlite('u-sync', { driver: createNodeDriver() })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      room_order: { room_ids: ['r2', 'r1'], user_seq: 4 },
      max_seq: 4
    })
  })
  try {
    const api = (await syncPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u-sync' }) },
      secureStorage: { get: async () => null },
      storage
    }))
    const result = await api.sync({ token: 'token' })
    assert.ok(result.delta, 'delta returned')
    const rows = (await sqlite.repos.roomOrder.all()).sort((a, b) => a.position - b.position)
    assert.deepEqual(rows.map((row) => [row.room_id, row.position]), [['r2', 0], ['r1', 1]])

    // A delta without room_order leaves the local order untouched.
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ max_seq: 5 }) })
    await api.sync({ token: 'token' })
    assert.equal((await sqlite.repos.roomOrder.all()).length, 2)
  } finally {
    globalThis.fetch = originalFetch
    await storage.close('u-sync')
  }
})
