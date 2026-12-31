import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import authPlugin from '../src/plugins/auth-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { encodeMessage } from '../src/lib/chat/message-envelope.js'
import { encryptRoomHistoryCopy, packRoomEnvelope } from '../src/lib/crypto/room-history.js'
import en from '../src/locales/en.js'
import { createNodeDriver } from './helpers/sqlite.js'

const exportKey = crypto.getRandomValues(new Uint8Array(64))

const createHarness = async ({ mls } = {}) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-me', { driver: createNodeDriver() })
  const values = new Map()
  const preferences = {
    get: (key) => values.get(key) ?? null,
    set: async (key, value) => { values.set(key, value); return value },
    delete: async (key) => { values.delete(key) },
    keys: () => [...values.keys()],
    subscribe: () => () => {}
  }
  const secureStorage = {
    get: async (key) => (
      key === 'derived:identity_private_key'
        ? Buffer.from(exportKey).toString('base64url')
        : null
    )
  }
  const auth = (await authPlugin.client.context(testContext({})))(testContext({ secureStorage }))
  const socketHandlers = new Map()
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    trigger: () => {},
    subscribeUser: () => {},
    connect: () => {},
    onReconnect: () => () => {}
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { ...auth, session: () => ({ user_id: 'u-me' }) },
    secureStorage,
    storage,
    preferences,
    socket,
    settings: { get: () => undefined },
    router: { getRoute: () => ({}), subscribe: () => () => {} },
    i18n: { t: (key) => en[key] ?? key },
    notificationRouter: { show: () => {}, route: () => ({}) },
    crypto: {
      mls: () => mls,
      mlsSync: {
        ensureKeyPackages: async () => {},
        pollWelcomes: async () => [],
        processPendingRemoves: async () => {},
        restoreRoomGroup: async () => true
      }
    }
  }))
  return {
    chat,
    db,
    preferences,
    socketHandlers,
    close: () => storage.close('u-me')
  }
}

const addServerRoom = async (db, roomId) => {
  await db.repos.rooms.upsert({
    room_id: roomId,
    name: 'Photo Room',
    created_at: 1000,
    updated_at: 1000,
    joined_at: 1000,
    server_room: 1
  })
}

const manifest = (suffix) => ({
  id: `att-${suffix}`,
  serverAttachmentId: `att-${suffix}`,
  name: `photo-${suffix}.webp`,
  mimeType: 'image/webp',
  size: 72238,
  paddedSize: 524288,
  inputKey: 'input-key-123',
  encrypted: true,
  thumbnailFileId: `thumb-${suffix}`,
  thumbnailSize: 2134,
  thumbnailPaddedSize: 65536,
  thumbnailKey: 'thumb-key-456',
  thumbnailMimeType: 'image/webp'
})

test('realtime photo message keeps its wire ciphertext and persists attachments after the message row', async () => {
  const rawPlaintext = encodeMessage('', {
    attachments: [manifest('live')],
    senderName: 'megafifi'
  })
  const mls = {
    hasGroup: () => true,
    decryptMessage: async () => ({ plaintext: rawPlaintext, epoch: 1 }),
    encryptMessage: async () => ({ ciphertext: new Uint8Array([9]), epoch: 1 })
  }
  const harness = await createHarness({ mls })
  const controller = new AbortController()
  setSessionToken(null)
  try {
    const roomId = 'room-realtime-photo'
    await addServerRoom(harness.db, roomId)
    harness.chat.startRealtime(controller.signal)
    const wire = Uint8Array.from([1, 2, 3, 4])
    await harness.socketHandlers.get('message.new')({
      room_id: roomId,
      message_id: 'm-live-photo',
      sender_id: 'u-megafifi',
      content_type: 'application',
      epoch: 5,
      seq: 4,
      ciphertext: Buffer.from(wire).toString('base64url'),
      created_at: new Date(5000).toISOString()
    })

    const row = await harness.db.repos.messages.get('m-live-photo')
    assert.equal(row.plaintext, '')
    assert.equal(row.sender_id, 'u-megafifi')
    assert.deepEqual([...row.ciphertext], [...wire])
    const attachments = await harness.db.repos.attachments.listByRoom(roomId)
    assert.equal(attachments.length, 1)
    assert.equal(attachments[0].message_id, 'm-live-photo')
    assert.equal(attachments[0].file_id, 'att-live')
    assert.equal(attachments[0].content_type, 'image/webp')
    assert.equal(attachments[0].file_name, 'photo-live.webp')

    // A reaction mirrors the row without wiping ciphertext or attachments.
    await harness.chat.toggleReaction(roomId, 'm-live-photo', '👍')
    const afterReaction = await harness.db.repos.messages.get('m-live-photo')
    assert.deepEqual([...afterReaction.ciphertext], [...wire])
    assert.equal((await harness.db.repos.attachments.listByRoom(roomId)).length, 1)
    const list = await harness.chat.listMessages(roomId)
    assert.equal(list[0].attachments.length, 1)
    assert.equal(list[0].attachments[0].name, 'photo-live.webp')
  } finally {
    controller.abort()
    await harness.close()
  }
})

test('one-time repair restores attachments for already decrypted photo rows', async () => {
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      decryptMessage: async () => { throw new Error('ratchet already consumed') },
      encryptMessage: async () => ({ ciphertext: new Uint8Array([1]), epoch: 1 })
    }
  })
  setSessionToken(null)
  try {
    const roomId = 'room-broken-photo'
    await addServerRoom(harness.db, roomId)
    const rmk = crypto.getRandomValues(new Uint8Array(32))
    await harness.preferences.set(
      `room:key:${roomId}`,
      Buffer.from(rmk).toString('base64url')
    )
    const rawPlaintext = encodeMessage('', {
      attachments: [manifest('broken')],
      senderName: 'megafifi'
    })
    const envelope = packRoomEnvelope(
      'legacy-mls-ciphertext',
      await encryptRoomHistoryCopy(rmk, rawPlaintext, roomId)
    )
    await harness.db.repos.messages.upsert({
      message_id: 'm-broken-photo',
      room_id: roomId,
      sender_id: 'u-megafifi',
      sender_type: 'user',
      epoch: 5,
      seq: 4,
      content_type: 'application',
      ciphertext: new Uint8Array(envelope),
      plaintext: '',
      decrypt_state: null,
      send_state: 'sent',
      created_at: 2000
    })

    const messages = await harness.chat.listMessages(roomId)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].attachments.length, 1)
    assert.equal(messages[0].attachments[0].name, 'photo-broken.webp')
    assert.equal(messages[0].attachments[0].mimeType, 'image/webp')
    const rows = await harness.db.repos.attachments.listByRoom(roomId)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].message_id, 'm-broken-photo')
    const marker = await harness.db.repos.processedEvents.get(`attachments-repair:v1:u-me:${roomId}`)
    assert.ok(marker, 'repair completion is recorded')

    // A second pass is a no-op and does not duplicate attachments.
    await harness.chat.listMessages(roomId)
    assert.equal((await harness.db.repos.attachments.listByRoom(roomId)).length, 1)
  } finally {
    await harness.close()
  }
})
