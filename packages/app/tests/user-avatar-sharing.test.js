import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { bytesToBase64Url, encryptAttachment } from '../src/lib/c2sp.js'
import { encodeMessage } from '../src/lib/chat/message-envelope.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { createNodeDriver } from './helpers/sqlite.js'

const b64urlText = (text) => Buffer.from(text, 'utf8').toString('base64url')

const createHarness = async ({ session }) => {
  let refreshProfileCalls = 0
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-me', { driver: createNodeDriver() })
  const socketHandlers = new Map()
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    subscribeUser: () => {},
    connect: () => {},
    trigger: () => {}
  }
  const preferences = {
    get: () => null,
    set: async () => {},
    delete: async () => {},
    keys: () => [],
    subscribe: () => () => {}
  }
  const cryptoApi = {
    mls: () => ({
      hasGroup: () => true,
      encryptMessage: async (_roomId, text) => ({ ciphertext: b64urlText(text), epoch: 1 }),
      decryptMessage: async (_roomId, wire) => ({
        plaintext: Buffer.from(String(wire), 'base64url').toString('utf8')
      })
    }),
    mlsSync: {
      ensureKeyPackages: async () => {},
      pollWelcomes: async () => [],
      processPendingRemoves: async () => {},
      restoreRoomGroup: async () => true
    }
  }
  const auth = {
    session: () => session,
    getToken: () => 'token',
    loadAvatar: async () => '',
    boot: async () => session,
    refreshProfile: async () => {
      refreshProfileCalls += 1
      return session
    },
    setSession: () => {}
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth,
    secureStorage: { get: async () => null },
    storage,
    preferences,
    socket,
    crypto: cryptoApi,
    settings: { get: () => undefined },
    router: { getRoute: () => ({}), subscribe: () => () => {} },
    i18n: { t: (key) => key },
    notificationRouter: { show: () => {}, route: () => ({}) }
  }))
  return { chat, db, socketHandlers, storage, refreshProfileCalls: () => refreshProfileCalls }
}

test('peer avatar manifests are decrypted, cached, updated and cleared from encrypted events', async () => {
  setSessionToken('token')
  const plain = new Uint8Array([1, 2, 3, 4, 5, 6])
  const encrypted = await encryptAttachment(plain, { purpose: 'user-avatar', roomId: '' })
  const avatarMeta = {
    id: 'att-peer-avatar',
    serverAttachmentId: 'att-peer-avatar',
    inputKey: bytesToBase64Url(encrypted.inputKey),
    originalPlaintextSize: encrypted.originalPlaintextSize,
    mimeType: 'image/avif',
    purpose: 'user-avatar',
    roomId: ''
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes('/attachments/att-peer-avatar')) {
      return {
        ok: true,
        arrayBuffer: async () => encrypted.ciphertext.buffer.slice(
          encrypted.ciphertext.byteOffset,
          encrypted.ciphertext.byteOffset + encrypted.ciphertext.byteLength
        )
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const session = { user_id: 'u-me', display_name: 'Me', avatarFileId: null, avatarMeta: null }
  const { chat, db, socketHandlers, storage } = await createHarness({ session })
  const dispose = chat.startRealtime(new AbortController().signal)
  await new Promise((resolve) => setTimeout(resolve, 0))
  await db.repos.rooms.upsert({
    room_id: 'room-1',
    name: 'Room',
    created_at: 1000,
    updated_at: 1000,
    joined_at: 1000,
    server_room: 1
  })
  const changed = []
  chat.onUserAvatarChange((userId) => changed.push(userId))
  try {
    const onMessage = socketHandlers.get('message.new')
    const wire = encodeMessage('', {
      senderName: 'Alice',
      senderAvatar: avatarMeta,
      profileUpdate: true
    })
    await onMessage({
      id: 'profile-1',
      room_id: 'room-1',
      sender_id: 'u-alice',
      content_type: 'application',
      ciphertext: b64urlText(wire),
      epoch: 1,
      created_at: new Date().toISOString()
    })
    assert.deepEqual(changed, ['u-alice'])
    const row = await db.repos.users.get('u-alice')
    assert.equal(row.display_name, 'Alice')
    assert.equal(row.avatar_file_id, 'att-peer-avatar')
    assert.match(await chat.userAvatar('u-alice'), /^blob:/)
    const stored = await db.repos.messages.get('profile-1')
    assert.equal(stored.content_type, 'profile')

    // A removal update clears the cache and falls back to initials.
    const cleared = encodeMessage('', { senderName: 'Alice', senderAvatar: null, profileUpdate: true })
    await onMessage({
      id: 'profile-2',
      room_id: 'room-1',
      sender_id: 'u-alice',
      content_type: 'application',
      ciphertext: b64urlText(cleared),
      epoch: 2,
      created_at: new Date().toISOString()
    })
    assert.deepEqual(changed, ['u-alice', 'u-alice'])
    assert.equal((await db.repos.users.get('u-alice')).avatar_file_id, null)
    assert.equal(await chat.userAvatar('u-alice'), '')
  } finally {
    dispose?.()
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await storage.close('u-me')
  }
})

test('shareProfile posts a silent encrypted profile update once per signature', async () => {
  setSessionToken('token')
  const requests = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null })
    return {
      ok: true,
      status: 200,
      json: async () => ({ message_id: 'm-profile' })
    }
  }
  const meta = {
    id: 'att-self',
    serverAttachmentId: 'att-self',
    inputKey: 'input-key',
    originalPlaintextSize: 1234,
    mimeType: 'image/avif',
    purpose: 'user-avatar',
    roomId: ''
  }
  const session = {
    user_id: 'u-me',
    display_name: 'Me',
    avatarFileId: 'att-self',
    avatarMeta: meta
  }
  const { chat, db, storage } = await createHarness({ session })
  try {
    await db.repos.rooms.upsert({
      room_id: 'room-1',
      name: 'Room',
      created_at: 1000,
      updated_at: 1000,
      joined_at: 1000,
      server_room: 1
    })
    assert.equal(await chat.shareProfile(), 1)
    const sent = requests.find((entry) => entry.url.includes('/rooms/room-1/messages'))
    assert.ok(sent)
    assert.equal(sent.body.silent, true)
    const plain = Buffer.from(sent.body.ciphertext, 'base64url').toString('utf8')
    assert.ok(plain.includes('"profile_update":true'))
    assert.ok(plain.includes('att-self'))
    assert.equal(await chat.shareProfile(), 0)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await storage.close('u-me')
  }
})

test('room default avatars exclude the current user from the member composite', async () => {
  setSessionToken('token')
  const originalFetch = globalThis.fetch
  let members = []
  globalThis.fetch = async (url) => {
    if (String(url).includes('/members')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ members, next_cursor: null })
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const session = { user_id: 'u-me', display_name: 'Me', avatarFileId: null, avatarMeta: null }
  const { chat, storage } = await createHarness({ session })
  try {
    // Only the current user: no composite, so room-name initials are used.
    members = [{ type: 'user', user_id: 'u-me', display_name: 'Me' }]
    assert.equal(await chat.roomDefaultAvatar('room-self-only', { schema_version: 1 }), '')

    // Self + peer: only the peer tile is drawn.
    members = [
      { type: 'user', user_id: 'u-me', display_name: 'Me' },
      { type: 'user', user_id: 'u-peer', display_name: 'Peer Person' }
    ]
    const src = await chat.roomDefaultAvatar('room-group', { schema_version: 1 })
    assert.match(src, /^data:image\/svg\+xml;base64,/)
    const svg = Buffer.from(src.split(',')[1], 'base64').toString('utf8')
    assert.match(svg, />PP</)
    assert.doesNotMatch(svg, />ME</)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await storage.close('u-me')
  }
})

test('user.updated refreshes the current profile for other signed-in devices', async () => {
  setSessionToken('token')
  const session = { user_id: 'u-me', display_name: 'Me', avatarFileId: null, avatarMeta: null }
  const { chat, socketHandlers, storage, refreshProfileCalls } = await createHarness({ session })
  const dispose = chat.startRealtime(new AbortController().signal)
  try {
    await socketHandlers.get('user.updated')({ user_id: 'u-me', profile_version: 2 })
    assert.equal(refreshProfileCalls(), 1)
  } finally {
    dispose?.()
    setSessionToken(null)
    await storage.close('u-me')
  }
})
