import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import authPlugin from '../src/plugins/auth-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import en from '../src/locales/en.js'
import fr from '../src/locales/fr.js'
import { createNodeDriver } from './helpers/sqlite.js'

const exportKey = crypto.getRandomValues(new Uint8Array(64))

const createHarness = async ({ mls } = {}) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-load', { driver: createNodeDriver() })
  const prefs = new Map()
  const preferences = {
    get: (key) => prefs.get(key) ?? null,
    set: async (key, value) => { prefs.set(key, value); return value },
    delete: async (key) => { prefs.delete(key) },
    keys: () => [...prefs.keys()],
    subscribe: () => () => {}
  }
  const secureStorage = {
    get: async (key) => (key === 'derived:identity_private_key'
      ? Buffer.from(exportKey).toString('base64url')
      : null)
  }
  const auth = (await authPlugin.client.context(testContext({})))(testContext({ secureStorage }))
  const mlsEngine = mls ?? {
    hasGroup: () => true,
    decryptMessage: async (_roomId, bytes) => ({ plaintext: new TextDecoder().decode(bytes) }),
    encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { ...auth, session: () => ({ user_id: 'u-load' }) },
    secureStorage,
    storage,
    preferences,
    socket: { on: () => () => {}, trigger: () => {}, subscribeUser: () => {}, connect: () => {} },
    crypto: { mls: () => mlsEngine, mlsSync: { restoreRoomGroup: async () => true } },
    settings: { get: () => undefined },
    router: { getRoute: () => ({}), subscribe: () => () => {} },
    i18n: { t: (key) => key }
  }))
  return { chat, db, preferences, close: () => storage.close('u-load') }
}

const addRoom = (db, roomId, extra = {}) => db.repos.rooms.upsert({
  room_id: roomId,
  name: roomId,
  created_at: 1,
  updated_at: 1,
  joined_at: 1,
  server_room: 0,
  ...extra
})

test('listCachedRooms returns local rooms immediately without a network fetch', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let fetches = 0
  globalThis.fetch = async () => { fetches += 1; throw new Error('offline') }
  setSessionToken('token')
  try {
    await addRoom(harness.db, 'r1', { name: 'One' })
    await addRoom(harness.db, 'r2', { name: 'Two' })
    const rooms = await harness.chat.listCachedRooms()
    assert.deepEqual(rooms.map((room) => room.name), ['One', 'Two'])
    assert.equal(fetches, 0, 'listCachedRooms never touches the network')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('roomOverviews batches summaries and reads only room-scoped tables', async () => {
  const harness = await createHarness()
  try {
    await addRoom(harness.db, 'r1', { name: 'One' })
    await addRoom(harness.db, 'r2', { name: 'Two' })
    await harness.db.repos.messages.upsert({
      message_id: 'm1', room_id: 'r1', sender_id: 'u2', sender_type: 'user',
      epoch: 1, seq: 1, content_type: 'application', ciphertext: new Uint8Array(),
      plaintext: 'hello from r1', created_at: 10, send_state: 'sent'
    })
    await harness.db.repos.messages.upsert({
      message_id: 'm2', room_id: 'r2', sender_id: 'u-load', sender_type: 'user',
      epoch: 1, seq: 1, content_type: 'application', ciphertext: new Uint8Array(),
      plaintext: 'mine in r2', created_at: 20, send_state: 'sent'
    })
    await harness.db.repos.readState.upsert({ room_id: 'r1', last_read_message_id: null, updated_at: 1 })
    await harness.db.repos.drafts.upsert({ room_id: 'r1', text: 'draft text', reply_to: null, updated_at: 1 })

    let allMessageScans = 0
    let batchSummaryCalls = 0
    const originalAll = harness.db.repos.messages.all
    const originalBatch = harness.db.repos.messages.listSummariesForRooms
    harness.db.repos.messages.all = async (...args) => { allMessageScans += 1; return originalAll(...args) }
    harness.db.repos.messages.listSummariesForRooms = async (...args) => {
      batchSummaryCalls += 1
      return originalBatch(...args)
    }

    const overviews = await harness.chat.roomOverviews(['r1', 'r2'])
    assert.equal(batchSummaryCalls, 1)
    assert.equal(allMessageScans, 0, 'overview does not scan messages.all')
    assert.equal(overviews.r1.summary.preview, 'hello from r1')
    assert.equal(overviews.r1.summary.unread, 1)
    assert.equal(overviews.r1.draft.text, 'draft text')
    assert.equal(overviews.r2.summary.preview, 'mine in r2')
    assert.equal(overviews.r2.summary.unread, 0)
  } finally {
    await harness.close()
  }
})

test('listMessageWindow decrypts the newest 50 rows before older history', async () => {
  let decryptCalls = 0
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      decryptMessage: async (_roomId, bytes) => {
        decryptCalls += 1
        return { plaintext: new TextDecoder().decode(bytes) }
      },
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    }
  })
  try {
    await addRoom(harness.db, 'r1')
    for (let i = 1; i <= 60; i += 1) {
      await harness.db.repos.messages.upsert({
        message_id: `m${String(i).padStart(2, '0')}`,
        room_id: 'r1',
        sender_id: 'u2',
        sender_type: 'user',
        epoch: 1,
        seq: i,
        content_type: 'application',
        ciphertext: new TextEncoder().encode(`message ${i}`),
        plaintext: null,
        decrypt_state: null,
        created_at: i,
        send_state: 'sent'
      })
    }

    const recent = await harness.chat.listMessageWindow('r1', { limit: 50 })
    assert.equal(recent.messages.length, 50)
    assert.equal(recent.messages[0].plaintext, 'message 11')
    assert.equal(recent.messages.at(-1).plaintext, 'message 60')
    assert.equal(recent.hasMore, true)
    assert.equal(decryptCalls, 50, 'older 10 rows stay encrypted initially')
    assert.equal((await harness.db.repos.messages.get('m01')).plaintext, null)

    const all = await harness.chat.listMessageWindow('r1', { limit: 60 })
    assert.equal(all.messages.length, 60)
    assert.equal(all.messages[0].plaintext, 'message 1')
    assert.equal(all.hasMore, false)
    assert.equal(decryptCalls, 60, 'only the remaining rows were decrypted on load older')
  } finally {
    await harness.close()
  }
})

test('room metadata and RMK are reused from the session cache', async () => {
  const harness = await createHarness()
  try {
    const room = await harness.chat.createRoom('Cache Room')
    let secretReads = 0
    const originalGet = harness.db.repos.roomSecrets.get
    harness.db.repos.roomSecrets.get = async (...args) => {
      secretReads += 1
      return originalGet(...args)
    }
    const first = await harness.chat.roomMetadata(room.id)
    const second = await harness.chat.roomMetadata(room.id)
    assert.equal(first.name, 'Cache Room')
    assert.equal(second.name, 'Cache Room')
    assert.equal(secretReads, 1, 'second metadata read comes from the cache')
  } finally {
    await harness.close()
  }
})


test('decryptRoomPreview decrypts only the latest message and clears previewPending', async () => {
  let decryptCalls = 0
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      decryptMessage: async (_roomId, bytes) => {
        decryptCalls += 1
        return { plaintext: new TextDecoder().decode(bytes) }
      },
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    }
  })
  try {
    await addRoom(harness.db, 'r1')
    for (let i = 1; i <= 3; i += 1) {
      await harness.db.repos.messages.upsert({
        message_id: `m${i}`,
        room_id: 'r1',
        sender_id: 'u2',
        sender_type: 'user',
        epoch: 1,
        seq: i,
        content_type: 'application',
        ciphertext: new TextEncoder().encode(`preview ${i}`),
        plaintext: null,
        decrypt_state: null,
        created_at: i,
        send_state: 'sent'
      })
    }
    const before = await harness.chat.roomOverviews(['r1'])
    assert.equal(before.r1.previewPending, true)
    assert.equal(await harness.chat.decryptRoomPreview('r1'), true)
    assert.equal(decryptCalls, 1)
    assert.equal((await harness.db.repos.messages.get('m3')).plaintext, 'preview 3')
    assert.equal((await harness.db.repos.messages.get('m2')).plaintext, null)
    const after = await harness.chat.roomOverviews(['r1'])
    assert.equal(after.r1.previewPending, false)
    assert.equal(after.r1.summary.preview, 'preview 3')
  } finally {
    await harness.close()
  }
})

test('catchUpRoom fetches missed messages after the local cursor and throttles repeats', async () => {
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      decryptMessage: async (_roomId, bytes) => ({ plaintext: new TextDecoder().decode(bytes) }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 4 })
    }
  })
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  const roomId = 'r-catch-up'
  const requests = []
  try {
    await addRoom(harness.db, roomId, { server_room: 1 })
    await harness.db.repos.messages.upsert({
      message_id: 'm-old',
      room_id: roomId,
      sender_id: 'u-other',
      sender_type: 'user',
      epoch: 4,
      seq: 16,
      content_type: 'application',
      ciphertext: new TextEncoder().encode('old'),
      plaintext: 'old',
      decrypt_state: null,
      created_at: 1000,
      send_state: 'sent'
    })
    globalThis.fetch = async (url) => {
      requests.push(String(url))
      return {
        ok: true,
        status: 200,
        json: async () => ({
          messages: [{
            id: 'm-missed',
            room_id: roomId,
            sender_id: 'u-load',
            sender_type: 'user',
            epoch: 4,
            seq: 17,
            content_type: 'application',
            ciphertext: Buffer.from('missed from web').toString('base64url'),
            created_at: new Date(2000).toISOString()
          }],
          has_more: false,
          next_cursor: null
        })
      }
    }
    const roomEvents = []
    harness.chat.onRoomsChange(() => roomEvents.push('changed'))
    assert.equal(await harness.chat.catchUpRoom(roomId, { force: true }), true)
    assert.equal(requests.length, 1)
    assert.match(requests[0], /since_epoch=4&since_seq=16/)
    const missed = await harness.db.repos.messages.get('m-missed')
    assert.equal(missed.plaintext, 'missed from web')
    assert.equal(missed.epoch, 4)
    assert.equal(missed.seq, 17)
    assert.ok(roomEvents.length > 0)

    assert.equal(await harness.chat.catchUpRoom(roomId), false)
    assert.equal(requests.length, 1, 'room-open refreshes inside the throttle do not refetch')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('loading and decrypting placeholders have English and French copy', () => {
  for (const key of ['chat.loadingChats', 'chat.decryptingMessages', 'chat.decryptingPreview']) {
    assert.equal(typeof en[key], 'string')
    assert.equal(typeof fr[key], 'string')
  }
  assert.match(en['chat.loadingChats'], /Loading chats/)
  assert.match(en['chat.decryptingMessages'], /Decrypting messages/)
  assert.match(fr['chat.decryptingMessages'], /Déchiffrement/)
})
