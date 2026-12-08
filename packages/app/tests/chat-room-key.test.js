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
        } else if (sql.includes('UPDATE messages SET plaintext')) {
          const row = messages.get(params[1])
          if (row) row.plaintext = params[0]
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
  const auth = (await (await import('../src/plugins/auth-plugin.js')).default.client.context({}))({ secureStorage })
  return {
    rooms,
    roomSecrets,
    messages,
    instanceContext: {
      auth: { ...auth, session: () => ({ user_id: 'u1' }) },
      secureStorage,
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
  const chat = (await chatPlugin.client.context({}))(instanceContext)
  const room = await chat.createRoom('Ops')

  const posts = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/messages')) posts.push({ url, body: JSON.parse(init.body) })
    return { ok: true, json: async () => ({ devices: [{ client_id: 'c1' }] }) }
  }
  setSessionToken('token')
  try {
    assert.equal(await chat.shareRoomKey(room.id), true)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }

  assert.equal(posts.length, 1)
  assert.equal(posts[0].body.sender_client_id, 'c1')
  assert.equal(posts[0].body.epoch, 4)
  const payload = JSON.parse(atob(posts[0].body.ciphertext))
  assert.equal(payload.type, 'room-key')
  assert.ok(payload.rmk)
  assert.ok(roomSecrets.get(room.id))
})

test('an incoming room-key message is stored, not rendered', async () => {
  const { roomSecrets, messages, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context({}))(instanceContext)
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
  await handlers['message.new']({
    room_id: room.id,
    message_id: 'server-m1',
    plaintext: text,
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
  const chat = (await chatPlugin.client.context({}))(instanceContext)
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

  const chat = (await chatPlugin.client.context({}))(instanceContext)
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
