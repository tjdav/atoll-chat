import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createMlsEngine,
  decryptPreferenceValue,
  deriveAesGcmKey,
  encryptPreferenceValue
} from '../src/lib/crypto/mls-engine.js'
import { createSockudoClient } from '../src/lib/realtime/sockudo-client.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import syncPlugin from '../src/plugins/sync-plugin.js'
import outboxPlugin from '../src/plugins/outbox-plugin.js'


test('ts-mls RFC 9420 engine creates group, adds member via Welcome, and encrypts/decrypts application messages', async () => {
  const alice = createMlsEngine()
  const bob = createMlsEngine()

  const kpAlice = await alice.generateKeyPackage('alice@atoll')
  const kpBob = await bob.generateKeyPackage('bob@atoll')

  const created = await alice.createGroup('room-mls-1', kpAlice)
  assert.equal(created.epoch, 0)

  const added = await alice.addMember('room-mls-1', kpBob.encodedKeyPackage)
  assert.equal(added.epoch, 1)
  assert.ok(added.welcome)

  const joined = await bob.joinFromWelcome('room-mls-1', {
    welcome: added.welcome,
    keyPackage: kpBob.keyPackage,
    privateKeyPackage: kpBob.privateKeyPackage,
    ratchetTree: added.ratchetTree
  })
  assert.equal(joined.epoch, 1)

  const sealed = await alice.encryptMessage('room-mls-1', 'Secret MLS message!')
  assert.equal(typeof sealed.ciphertext, 'string')

  const opened = await bob.decryptMessage('room-mls-1', sealed.ciphertext)
  assert.equal(opened.kind, 'applicationMessage')
  assert.equal(opened.plaintext, 'Secret MLS message!')
})

test('AES-256-GCM preferences encryption round-trips structured values', async () => {
  const key = await deriveAesGcmKey(crypto.getRandomValues(new Uint8Array(32)))
  const env = await encryptPreferenceValue({ theme: 'dark', compact: true }, key)
  assert.ok(env.iv && env.ciphertext)
  const decrypted = await decryptPreferenceValue(env, key)
  assert.deepEqual(decrypted, { theme: 'dark', compact: true })
})

test('Sockudo client authorizes private channels via /ws/auth, answers pings, and dispatches events', async () => {
  const sentFrames = []
  const authCalls = []
  let fakeWsInstance = null

  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 1
      this.listeners = new Map()
      fakeWsInstance = this
    }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(cb)
    }
    send(data) {
      sentFrames.push(JSON.parse(data))
    }
    close() {
      this.readyState = 3
    }
    emit(type, ev) {
      for (const cb of this.listeners.get(type) ?? []) cb(ev)
    }
  }

  const client = createSockudoClient({
    WebSocket: FakeWebSocket,
    fetch: async (url, init) => {
      authCalls.push({ url, body: JSON.parse(init.body) })
      return { ok: true, status: 200, json: async () => ({ auth: 'signed-token' }) }
    }
  })

  const received = []
  client.on('message.created', (payload) => received.push(payload))
  client.subscribeChannel('private-room-r1')
  client.connect({ url: 'wss://ws.atoll.test', appKey: 'app1', authEndpoint: '/ws/auth', getToken: () => 'tok' })

  // Simulate connection established
  fakeWsInstance.emit('message', {
    data: JSON.stringify({ event: 'pusher:connection_established', data: JSON.stringify({ socket_id: '123.456' }) })
  })
  await new Promise((r) => setTimeout(r, 10))

  assert.equal(client.socketId(), '123.456')
  assert.equal(authCalls.length, 1)
  assert.deepEqual(authCalls[0].body, { socket_id: '123.456', channel_name: 'private-room-r1' })
  assert.equal(sentFrames[0].event, 'pusher:subscribe')
  assert.equal(sentFrames[0].data.auth, 'signed-token')

  // Simulate ping -> pong
  fakeWsInstance.emit('message', { data: JSON.stringify({ event: 'pusher:ping', data: '{}' }) })
  assert.equal(sentFrames[1].event, 'pusher:pong')

  // Simulate incoming server event
  fakeWsInstance.emit('message', {
    data: JSON.stringify({ event: 'message.created', channel: 'private-room-r1', data: JSON.stringify({ id: 'm1' }) })
  })
  assert.equal(received.length, 1)
  assert.equal(received[0].id, 'm1')

  client.disconnect()
})

test('sync plugin fetches since_seq state rows and persists the cursor in SQLite', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const sqliteDb = new DatabaseSync(':memory:')
  let depth = 0
  const nodeDriver = {
    async exec (sql) { sqliteDb.exec(sql) },
    async all (sql, params = []) { return sqliteDb.prepare(sql).all(...params) },
    async run (sql, params = []) { return { changes: Number(sqliteDb.prepare(sql).run(...params).changes) } },
    async transaction (fn) {
      if (depth > 0) return fn()
      depth += 1
      sqliteDb.exec('BEGIN')
      try { const result = await fn(); sqliteDb.exec('COMMIT'); return result } catch (error) { sqliteDb.exec('ROLLBACK'); throw error } finally { depth -= 1 }
    },
    async close () { sqliteDb.close() }
  }

  const storageApi = (await storagePlugin.client.context({}))({})
  await storageApi.openSqlite('u1', { driver: nodeDriver })
  const syncApi = (await syncPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u1' }) },
    storage: storageApi
  })

  const origFetch = globalThis.fetch
  const requestedUrls = []
  globalThis.fetch = async (url) => {
    requestedUrls.push(url)
    return {
      ok: true,
      status: 200,
      json: async () => ({
        max_seq: 42,
        user_preferences: [{ key: 'app:theme', value: Buffer.from('sealed-theme').toString('base64url'), user_seq: 7 }],
        device_state: [
          { device_id: 'dev-1', encrypted_device_name: Buffer.from('sealed-name').toString('base64url'), user_seq: 3, updated_at: '2026-12-14T00:00:00Z' },
          { device_id: 'dev-2', encrypted_device_name: 'gone', user_seq: 4, updated_at: '2026-12-14T00:00:00Z', deleted_at: '2026-12-14T00:00:00Z' }
        ],
        read_state: [
          { room_id: 'room-1', last_read_message_id: 'msg-1', updated_at: '2026-12-14T00:00:00Z' },
          { room_id: 'room-2', last_read_message_id: null, updated_at: '2026-12-14T00:00:00Z', deleted_at: '2026-12-14T00:00:00Z' }
        ],
        starred_items: [
          { item_id: 'item-1', item_type: 'message', room_id: 'room-1', user_seq: 5, starred_at: '2026-12-14T00:00:00Z', deleted_at: null },
          { item_id: 'item-2', item_type: 'link', room_id: 'room-1', user_seq: 6, starred_at: '2026-12-14T00:00:00Z', deleted_at: '2026-12-14T01:00:00Z' }
        ],
        bot_settings: [
          { bot_id: 'bot-1', key: 'theme', is_secret: false, value_encrypted_client: Buffer.from('sealed-bot').toString('base64url'), user_seq: 8 },
          { bot_id: 'bot-1', key: 'token', is_secret: true, value_encrypted_client: null, user_seq: 9 }
        ]
      })
    }
  }

  try {
    const res = await syncApi.sync({ token: 'test-token' })
    assert.equal(requestedUrls[0], '/api/v1/users/me/sync?since_seq=0')
    assert.equal(res.cursor, 42)
    assert.equal(syncApi.cursor(), 42)

    const sqlite = await storageApi.openSqlite('u1')
    assert.equal((await sqlite.repos.readState.get('room-1')).last_read_message_id, 'msg-1')
    assert.equal(await sqlite.repos.readState.get('room-2'), null)
    const deviceRow = await sqlite.repos.deviceNames.get('dev-1')
    assert.equal(deviceRow.user_seq, 3)
    assert.equal(Buffer.from(deviceRow.encrypted_device_name).toString(), 'sealed-name')
    assert.equal(await sqlite.repos.deviceNames.get('dev-2'), null)
    const prefRow = await sqlite.repos.userPreferences.get('app:theme')
    assert.equal(prefRow.user_seq, 7)
    assert.equal(Buffer.from(prefRow.value_encrypted).toString(), 'sealed-theme')
    const starredRow = await sqlite.repos.starredItems.get('item-1', 'message')
    assert.equal(starredRow.room_id, 'room-1')
    assert.equal(starredRow.user_seq, 5)
    assert.equal(starredRow.deleted_at, null)
    const starredTombstone = await sqlite.repos.starredItems.get('item-2', 'link')
    assert.equal(starredTombstone.user_seq, 6)
    assert.ok(starredTombstone.deleted_at > 0)
    const botSetting = await sqlite.repos.botSettings.get('bot-1', 'theme')
    assert.equal(botSetting.is_secret, 0)
    assert.equal(botSetting.user_seq, 8)
    assert.equal(Buffer.from(botSetting.value_encrypted_client).toString(), 'sealed-bot')
    const secretBotSetting = await sqlite.repos.botSettings.get('bot-1', 'token')
    assert.equal(secretBotSetting.is_secret, 1)
    assert.equal(secretBotSetting.value_encrypted_client, null)
    assert.equal(await sqlite.meta.get('last_user_seq'), '42')

    // A full-resync request discards the cursor and refetches from zero.
    requestedUrls.length = 0
    globalThis.fetch = async (url) => {
      requestedUrls.push(url)
      const since = new URL(url, 'http://local').searchParams.get('since_seq')
      return {
        ok: true,
        status: 200,
        json: async () => (since === '42'
          ? { full_resync_required: true, max_seq: 50 }
          : {
              max_seq: 60,
              read_state: [{ room_id: 'room-3', last_read_message_id: 'msg-3', updated_at: '2026-12-15T00:00:00Z' }],
              starred_items: [
                { item_id: 'item-3', item_type: 'message', room_id: 'room-3', user_seq: 59, starred_at: '2026-12-15T00:00:00Z', deleted_at: null }
              ],
              bot_settings: [
                { bot_id: 'bot-1', key: 'locale', is_secret: false, value_encrypted_client: Buffer.from('sealed-locale').toString('base64url'), user_seq: 58 }
              ]
            })
      }
    }
    const resync = await syncApi.sync({ token: 'test-token' })
    assert.deepEqual(requestedUrls, [
      '/api/v1/users/me/sync?since_seq=42',
      '/api/v1/users/me/sync?since_seq=0'
    ])
    assert.equal(resync.cursor, 60)
    assert.equal((await sqlite.repos.readState.get('room-3')).last_read_message_id, 'msg-3')
    // A full resync replaces the forward-compat tables instead of keeping
    // settings the server no longer returns.
    assert.equal(await sqlite.repos.starredItems.get('item-1', 'message'), null)
    assert.equal((await sqlite.repos.starredItems.get('item-3', 'message')).user_seq, 59)
    assert.equal(await sqlite.repos.botSettings.get('bot-1', 'theme'), null)
    assert.equal((await sqlite.repos.botSettings.get('bot-1', 'locale')).user_seq, 58)

    // The server sync endpoint owns user-scoped state only: rooms and message
    // history are loaded through their own endpoints and must not be touched
    // even if a payload carries extra fields.
    await sqlite.repos.rooms.upsert({
      room_id: 'room-keep',
      name: 'Local',
      created_at: 1,
      updated_at: 1,
      server_room: 1
    })
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        max_seq: 61,
        rooms: [{ id: 'room-gone', name: 'Gone' }],
        messages: [{ id: 'msg-gone', room_id: 'room-gone', ciphertext: 'abc' }]
      })
    })
    await syncApi.sync({ token: 'test-token' })
    assert.equal((await sqlite.repos.rooms.get('room-keep')).name, 'Local')
    assert.equal(await sqlite.repos.rooms.get('room-gone'), null)
    assert.equal(await sqlite.repos.messages.get('msg-gone'), null)
  } finally {
    globalThis.fetch = origFetch
  }
})

test('outbox plugin flushes succeeded items and retains failed entries with incremented retryCount', async () => {
  const rows = new Map()
  const storageApi = {
    openSqlite: async () => ({
      repos: {
        outbox: {
          all: async () => [...rows.values()],
          upsert: async (row) => { rows.set(row.outbox_id, row) },
          remove: async (key) => { rows.delete(key) },
          clear: async () => rows.clear()
        }
      }
    })
  }
  const outboxApi = (await outboxPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u1' }) },
    storage: storageApi
  })

  outboxApi.enqueue({ id: 'o1', roomId: 'r1', text: 'first' })
  outboxApi.enqueue({ id: 'o2', roomId: 'r1', text: 'second' })
  assert.equal(outboxApi.pending(), 2)

  const res = await outboxApi.flush(async (entry) => {
    if (entry.id === 'o2') throw new Error('offline')
  })
  assert.deepEqual(res, { sent: 1, failed: 1, skipped: 0 })
  assert.equal(outboxApi.pending(), 1)
  assert.equal(outboxApi.list()[0].id, 'o2')
  assert.equal(outboxApi.list()[0].retryCount, 1)
})

test('Sockudo client reports reconnects and stops at maxReconnectAttempts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const instances = []

  class FakeWebSocket {
    constructor (url) {
      this.url = url
      this.readyState = 1
      this.listeners = new Map()
      instances.push(this)
    }

    addEventListener (type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(cb)
    }

    send () {}
    close () { this.readyState = 3 }
    emit (type, event) { for (const cb of this.listeners.get(type) ?? []) cb(event) }
  }

  const client = createSockudoClient({
    WebSocket: FakeWebSocket,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    maxReconnectAttempts: 2
  })
  const reconnects = []
  client.on('socket:reconnect', (payload) => reconnects.push(payload))
  client.connect({ url: 'wss://ws.atoll.test', appKey: 'app1' })

  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const establish = (ws) => ws.emit('message', {
    data: JSON.stringify({ event: 'pusher:connection_established', data: JSON.stringify({ socket_id: '1.1' }) })
  })

  establish(instances[0])
  await flush()
  assert.equal(reconnects.length, 0)

  instances[0].emit('close', {})
  t.mock.timers.tick(1000)
  establish(instances[1])
  await flush()
  assert.equal(reconnects.length, 1)
  assert.deepEqual(reconnects[0], { socketId: '1.1' })

  instances[1].emit('close', {})
  t.mock.timers.tick(2000)
  instances[2].emit('close', {})
  t.mock.timers.tick(4000)
  assert.equal(instances.length, 3)

  client.disconnect()
})

test('pausing a socket drops it and resumes with the last configuration', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const instances = []

  class FakeWebSocket {
    constructor (url) {
      this.url = url
      this.readyState = 1
      this.listeners = new Map()
      instances.push(this)
    }

    addEventListener (type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(cb)
    }

    send () {}
    close () { this.readyState = 3 }
    emit (type, event) { for (const cb of this.listeners.get(type) ?? []) cb(event) }
  }

  const client = createSockudoClient({
    WebSocket: FakeWebSocket,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) })
  })
  client.connect({ url: 'wss://ws.atoll.test', appKey: 'app1' })
  assert.equal(instances.length, 1)

  client.pause()
  assert.equal(client.paused(), true)
  assert.equal(client.connected(), false)

  // A close while paused never schedules a reconnect.
  instances[0].emit('close', {})
  t.mock.timers.tick(60_000)
  assert.equal(instances.length, 1)

  client.resume()
  assert.equal(client.paused(), false)
  assert.equal(instances.length, 2)
  assert.equal(instances[1].url, instances[0].url)
  client.disconnect()
})

test('a socket without a transport does not report itself connected', () => {
  const original = globalThis.WebSocket
  delete globalThis.WebSocket
  try {
    const client = createSockudoClient({})
    client.connect({ url: 'wss://ws.atoll.test' })
    assert.equal(client.connected(), false)
  } finally {
    if (original !== undefined) globalThis.WebSocket = original
  }
})
