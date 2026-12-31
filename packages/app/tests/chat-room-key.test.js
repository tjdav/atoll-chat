import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import { decryptJson } from '../src/lib/crypto/rmk.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'

const exportKey = crypto.getRandomValues(new Uint8Array(64))
const exportKeyB64 = Buffer.from(exportKey).toString('base64url')

const createContext = async () => {
  const rooms = new Map()
  const roomSecrets = new Map()
  const messages = new Map()
  const prefs = new Map()
  const prefSubs = new Map()
  const preferences = {
    get: (key) => prefs.get(key) ?? null,
    set: async (key, value) => { prefs.set(key, value); return value },
    subscribe: (key, cb) => {
      if (!prefSubs.has(key)) prefSubs.set(key, new Set())
      prefSubs.get(key).add(cb)
      return () => prefSubs.get(key)?.delete(cb)
    }
  }
  const repo = (map, key) => ({
    all: async () => [...map.values()],
    get: async (id) => map.get(id) ?? null,
    upsert: async (row) => { map.set(row[key], row) },
    remove: async (id) => { map.delete(id) },
    clear: async () => map.clear()
  })
  const sqlite = {
    repos: {
      rooms: repo(rooms, 'room_id'),
      roomSecrets: repo(roomSecrets, 'room_id'),
      messages: repo(messages, 'message_id'),
      attachments: repo(new Map(), 'attachment_id'),
      reactions: repo(new Map(), 'reaction_id')
    },
    driver: {
      run: async (sql, params = []) => {
        if (sql.includes('UPDATE rooms SET name')) {
          const row = rooms.get(params[1])
          if (row) row.name = params[0]
        } else if (sql.includes('UPDATE rooms SET metadata_blob')) {
          const row = rooms.get(params[3])
          if (row) row.metadata_blob = params[0]
        } else if (sql.includes('UPDATE messages SET plaintext')) {
          const row = messages.get(params[1])
          if (row) row.plaintext = params[0]
        } else if (sql.includes('UPDATE messages SET decrypt_state')) {
          const row = messages.get(params[1])
          if (row) row.decrypt_state = params[0]
        } else if (sql.includes('UPDATE messages SET ciphertext')) {
          const row = messages.get(params[params.length - 1])
          if (row) row.ciphertext = params[0]
        }
        return { changes: 1 }
      },
      exec: async () => {},
      all: async () => [],
      transaction: async (fn) => fn()
    },
    meta: { get: async () => null, set: async () => {} }
  }
  const secureStorage = { get: async (key) => (key === 'derived:identity_private_key' ? exportKeyB64 : null) }
  const auth = (await (await import('../src/plugins/auth-plugin.js')).default.client.context(testContext({})))(testContext({ secureStorage }))
  return {
    rooms,
    roomSecrets,
    messages,
    prefs,
    preferences,
    instanceContext: {
      auth: { ...auth, session: () => ({ user_id: 'u1' }) },
      secureStorage,
      preferences,
      storage: {
        openSqlite: async () => sqlite,
        open: () => ({
          get: async () => null,
          put: async () => {},
          delete: async () => {}
        })
      },
      crypto: { mls: () => ({ hasGroup: () => true, encryptMessage: async (_room, text) => ({ ciphertext: btoa(text), epoch: 4 }) }) }
    }
  }
}

test('shareRoomKey posts the RMK encrypted under MLS', async () => {
  const { roomSecrets, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chat.createRoom('Ops')

  const posts = []
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (key === 'atoll_client_id' ? 'c1' : null),
    setItem: () => {}
  }
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/messages')) posts.push({ url, body: JSON.parse(init.body) })
    return { ok: true, json: async () => ({ devices: [{ client_id: 'c1' }] }) }
  }
  setSessionToken('token')
  try {
    assert.equal(await chat.shareRoomKey(room.id), true)
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage
    setSessionToken(null)
  }

  assert.equal(posts.length, 1)
  assert.equal(posts[0].body.sender_client_id, 'c1')
  assert.equal(posts[0].body.epoch, 4)
  const { decodeRoomEnvelope, decryptRoomHistoryCopy } = await import('../src/lib/crypto/room-history.js')
  const envelope = decodeRoomEnvelope(posts[0].body.ciphertext)
  assert.ok(envelope, 'outbound ciphertext is a portable envelope')
  const payload = JSON.parse(atob(envelope.mls))
  assert.equal(payload.type, 'room-key')
  assert.ok(payload.rmk)
  assert.ok(roomSecrets.get(room.id))
  const secret = roomSecrets.get(room.id)
  const sealed = JSON.parse(Buffer.from(secret.rmk_encrypted).toString())
  const rmk = await decryptJson(instanceContext.auth.roomSecretsKey(exportKey), sealed)
  const historyText = await decryptRoomHistoryCopy(
    Uint8Array.from(Buffer.from(rmk, 'base64url')),
    envelope.history,
    room.id
  )
  assert.equal(JSON.parse(historyText).rmk, payload.rmk)
})

test('send uses the current device client id', async () => {
  const { rooms, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chat.createRoom('Send Ops')
  rooms.get(room.id).server_room = 1
  const posts = []
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (key === 'atoll_client_id' ? 'current-client' : null),
    setItem: () => {}
  }
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/messages') && init.method === 'POST') {
      posts.push(JSON.parse(init.body))
      return { ok: true, json: async () => ({ message_id: 'srv-1' }) }
    }
    return { ok: true, json: async () => ({ devices: [{ client_id: 'old-device' }], keys: [] }) }
  }
  setSessionToken('token')
  try {
    await chat.send(room.id, 'client id check')
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage
    setSessionToken(null)
  }
  assert.equal(posts.length, 1)
  assert.equal(posts[0].sender_client_id, 'current-client')
  assert.equal(posts[0].content_type, 'application')
})

test('an incoming room-key message is stored, not rendered', async () => {
  const { roomSecrets, messages, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chat.createRoom('Ops')

  const handlers = {}
  instanceContext.socket = {
    on: (event, cb) => { handlers[event] = cb; return () => {} },
    subscribeUser: () => {},
    connect: () => {}
  }
  instanceContext.sync = { sync: async () => {} }
  instanceContext.outbox = { flush: async () => {} }
  instanceContext.crypto.mlsSync = {
    ensureKeyPackages: async () => {},
    pollWelcomes: async () => []
  }

  chat.startRealtime()
  const rmk = crypto.getRandomValues(new Uint8Array(32))
  const text = JSON.stringify({ type: 'room-key', version: 1, rmk: Buffer.from(rmk).toString('base64url') })
  instanceContext.crypto.mls = () => ({
    hasGroup: () => true,
    decryptMessage: async () => ({ plaintext: text })
  })
  await handlers['message.new']({
    room_id: room.id,
    message_id: 'server-m1',
    ciphertext: Buffer.from([1, 2, 3]).toString('base64url'),
    sender_id: 'u2'
  })

  assert.equal(messages.size, 0, 'room-key messages are not chat bubbles')
  const stored = roomSecrets.get(room.id)
  const sealed = JSON.parse(Buffer.from(stored.rmk_encrypted).toString())
  const recovered = await decryptJson(instanceContext.auth.roomSecretsKey(exportKey), sealed)
  assert.equal(recovered, Buffer.from(rmk).toString('base64url'))
})

test('a room-key message in history is consumed, hidden and restores the room name', async () => {
  const { rooms, roomSecrets, messages, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chat.createRoom('Secret Room')

  // The RMK carried by the protocol message is the room's own key.
  const secret = roomSecrets.get(room.id)
  const sealed = JSON.parse(Buffer.from(secret.rmk_encrypted).toString())
  const rmkB64 = await decryptJson(instanceContext.auth.roomSecretsKey(exportKey), sealed)

  instanceContext.crypto = {
    mls: () => ({
      hasGroup: () => true,
      decryptMessage: async () => ({
        plaintext: JSON.stringify({ type: 'room-key', version: 1, rmk: rmkB64 })
      })
    })
  }

  // Local display name was lost (fresh joiner) - it must come back.
  rooms.get(room.id).name = null
  messages.set('m1', {
    message_id: 'm1',
    room_id: room.id,
    sender_id: 'u2',
    ciphertext: new Uint8Array([1, 2, 3]),
    plaintext: null,
    created_at: 2
  })

  const list = await chat.listMessages(room.id)
  assert.equal(list.some((message) => message.id === 'm1'), false, 'room-key is not a bubble')
  assert.equal(messages.get('m1').plaintext, '')
  assert.equal(rooms.get(room.id).name, 'Secret Room')
})

test('a joined room syncs and decrypts its history and metadata before it is opened', async () => {
  const { rooms, roomSecrets, messages, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chat.createRoom('Welcome Room')

  // The RMK carried by the room-key message is the room's own key.
  const secret = roomSecrets.get(room.id)
  const sealed = JSON.parse(Buffer.from(secret.rmk_encrypted).toString())
  const rmkB64 = await decryptJson(instanceContext.auth.roomSecretsKey(exportKey), sealed)
  const metadataBlob = rooms.get(room.id).metadata_blob

  // Fresh joiner: the room row exists without a decrypted name or metadata.
  rooms.get(room.id).name = null
  rooms.get(room.id).metadata_blob = null

  const handlers = {}
  instanceContext.socket = {
    on: (event, cb) => { handlers[event] = cb; return () => {} },
    subscribeUser: () => {},
    connect: () => {}
  }
  instanceContext.sync = { sync: async () => {} }
  instanceContext.outbox = { flush: async () => {} }
  instanceContext.crypto = {
    mls: () => ({
      hasGroup: () => true,
      decryptMessage: async () => ({
        plaintext: JSON.stringify({ type: 'room-key', version: 1, rmk: rmkB64 })
      })
    }),
    mlsSync: {
      ensureKeyPackages: async () => {},
      pollWelcomes: async () => [{ roomId: room.id, epoch: 2 }]
    }
  }

  let releaseFetch
  const fetchGate = new Promise((resolve) => { releaseFetch = resolve })
  const originalFetch = globalThis.fetch
  const requests = []
  setSessionToken('token')
  globalThis.fetch = async (url) => {
    requests.push(String(url))
    if (String(url).includes('/messages')) {
      await fetchGate
      return {
        ok: true,
        json: async () => ({
          messages: [{
            id: 'rk-1',
            ciphertext: Buffer.from([1, 2, 3]).toString('base64url'),
            sender_id: 'u-owner',
            created_at: '2026-01-01T00:00:00Z'
          }],
          has_more: false
        })
      }
    }
    if (String(url) === `/api/v1/rooms/${room.id}`) {
      return {
        ok: true,
        json: async () => ({
          id: room.id,
          metadata: Buffer.from(metadataBlob).toString('base64url'),
          metadata_version: 1
        })
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const stop = chat.startRealtime()
  try {
    for (let i = 0; i < 100 && !chat.isRoomSyncing(room.id); i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    assert.equal(chat.isRoomSyncing(room.id), true, 'welcome sync is in progress')
    assert.equal(rooms.get(room.id).name, null, 'name is unknown until the sync completes')

    releaseFetch()
    for (let i = 0; i < 100 && (chat.isRoomSyncing(room.id) || rooms.get(room.id).name !== 'Welcome Room'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(chat.isRoomSyncing(room.id), false)
    assert.equal(rooms.get(room.id).name, 'Welcome Room')
    assert.equal(messages.get('rk-1').content_type, 'room-key')
    assert.ok(requests.some((url) => url.includes(`/api/v1/rooms/${room.id}/messages`)))
    assert.ok(requests.includes(`/api/v1/rooms/${room.id}`))

    // The protocol message never renders as a chat bubble, even though it is
    // already decrypted and cached before the room is opened.
    assert.deepEqual(await chat.listMessages(room.id), [])
  } finally {
    releaseFetch()
    stop()
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
})

test('welcomes are polled at boot, on the ping event, and stop after teardown', async () => {
  const { instanceContext } = await createContext()
  const handlers = {}
  let polls = 0
  instanceContext.socket = {
    on: (event, cb) => {
      handlers[event] = cb
      return () => { delete handlers[event] }
    },
    subscribeUser: () => {},
    connect: () => {}
  }
  instanceContext.sync = { sync: async () => {} }
  instanceContext.outbox = { flush: async () => {} }
  instanceContext.crypto = {
    mlsSync: {
      ensureKeyPackages: async () => {},
      pollWelcomes: async () => { polls += 1; return [] }
    }
  }

  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const stop = chat.startRealtime()
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(polls >= 1, 'boot poll')

  const afterBoot = polls
  handlers['mls.welcome_ready']()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(polls, afterBoot + 1, 'event poll')

  stop()
  assert.equal(handlers['mls.welcome_ready'], undefined, 'unsubscribed')
})


test('a room RMK is backed up and hydrated on another device from preferences', async () => {
  const { rooms, prefs, instanceContext } = await createContext()
  const chatA = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chatA.createRoom('Backed Up Room')
  const backupKey = `room:key:${room.id}`
  assert.ok(prefs.get(backupKey), 'room creation writes the encrypted preference backup')
  const metadataBlob = rooms.get(room.id).metadata_blob

  const other = await createContext()
  const chatB = (await chatPlugin.client.context(testContext({})))(testContext(other.instanceContext))
  await other.preferences.set(backupKey, prefs.get(backupKey))
  other.rooms.set(room.id, {
    room_id: room.id,
    name: null,
    metadata_blob: metadataBlob,
    metadata_version: 1,
    server_room: 1
  })

  const metadata = await chatB.roomMetadata(room.id)
  assert.equal(metadata?.name, 'Backed Up Room')
  assert.ok(other.roomSecrets.get(room.id), 'local room secret is hydrated')
})

test('a second device decrypts wrapped history without MLS state using the RMK backup', async () => {
  const { rooms, prefs, instanceContext } = await createContext()
  const chatA = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chatA.createRoom('Portable Room')
  const metadataBlob = rooms.get(room.id).metadata_blob
  const backupKey = `room:key:${room.id}`
  const { encryptRoomHistoryCopy, packRoomEnvelope } = await import('../src/lib/crypto/room-history.js')
  const rmk = Uint8Array.from(Buffer.from(prefs.get(backupKey), 'base64url'))
  const plaintext = 'hello from the other device'
  const envelope = packRoomEnvelope(
    Buffer.from('legacy-mls-ciphertext').toString('base64'),
    await encryptRoomHistoryCopy(rmk, plaintext, room.id)
  )

  const other = await createContext()
  await other.preferences.set(backupKey, prefs.get(backupKey))
  other.rooms.set(room.id, {
    room_id: room.id,
    name: null,
    metadata_blob: metadataBlob,
    metadata_version: 1,
    server_room: 1
  })
  other.messages.set('m-portable', {
    message_id: 'm-portable',
    room_id: room.id,
    sender_id: 'u2',
    ciphertext: new Uint8Array(envelope),
    plaintext: null,
    content_type: 'application',
    created_at: 1
  })
  const chatB = (await chatPlugin.client.context(testContext({})))(testContext(other.instanceContext))
  const list = await chatB.listMessages(room.id)
  assert.equal(list.length, 1)
  assert.equal(list[0].plaintext, plaintext)
  assert.equal(list[0].state, 'ready')
})

test('MLS-only history rows without an MLS group are marked as history', async () => {
  const { prefs, instanceContext } = await createContext()
  const chatA = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const room = await chatA.createRoom('Legacy Room')
  const backupKey = `room:key:${room.id}`
  const other = await createContext()
  await other.preferences.set(backupKey, prefs.get(backupKey))
  other.rooms.set(room.id, { room_id: room.id, name: null, server_room: 1, joined_at: 100 })
  other.messages.set('m-legacy', {
    message_id: 'm-legacy',
    room_id: room.id,
    sender_id: 'u2',
    ciphertext: Uint8Array.from([1, 2, 3]),
    plaintext: null,
    content_type: 'application',
    created_at: 1
  })
  const chatB = (await chatPlugin.client.context(testContext({})))(testContext(other.instanceContext))
  const list = await chatB.listMessages(room.id)
  assert.equal(list.length, 1)
  assert.equal(list[0].state, 'history')
  assert.equal(list[0].plaintext, '')
})
