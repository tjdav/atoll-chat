import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import cryptoPlugin from '../src/plugins/crypto-plugin.js'
import outboxPlugin from '../src/plugins/outbox-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { createNodeDriver } from './helpers/sqlite.js'

const plaintextCrypto = () => ({
  mls: () => ({
    hasGroup: () => true,
    decryptMessage: async (_roomId, wire) => {
      let base64 = String(wire).replace(/-/g, '+').replace(/_/g, '/')
      while (base64.length % 4 !== 0) base64 += '='
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      return { plaintext: new TextDecoder().decode(bytes) }
    },
    encryptMessage: async (_roomId, text) => ({ ciphertext: text, epoch: 1 })
  }),
  mlsSync: {
    ensureKeyPackages: async () => {},
    pollWelcomes: async () => [],
    restoreRoomGroup: async () => false,
    createRoomGroup: async () => false
  }
})

test('chat plugin persists rooms, messages, and local message dismiss / bulk clear in per-user storage', async () => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  await storage.openSqlite('u-chat', { driver: createNodeDriver() })
  const cryptoApi = (await cryptoPlugin.client.context(testContext({})))(testContext({}))
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage
  }))
  const socketHandlers = new Map()
  const triggered = []
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    trigger: (...args) => triggered.push(args),
    subscribeUser: () => {},
    connect: () => {}
  }
  const settingValues = new Map()
  const settings = { get: (key) => settingValues.get(key) }
  const preferenceValues = new Map()
  const preferences = {
    get: (key) => preferenceValues.get(key) ?? null,
    set: (key, value) => { preferenceValues.set(key, value); return value },
    delete: (key) => preferenceValues.delete(key),
    keys: () => [...preferenceValues.keys()],
    subscribe: () => () => {}
  }
  let routeCallback = null
  const router = {
    getRoute: () => ({ id: null }),
    subscribe: (callback) => {
      routeCallback = callback
      return () => { routeCallback = null }
    }
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    preferences,
    storage,
    crypto: cryptoApi,
    outbox,
    socket,
    settings,
    router
  }))

  const room = await chat.createRoom('Design Team')
  assert.equal(room.name, 'Design Team')

  // Local footprint summary reads the real SQLite session.
  const usage = await chat.storageUsage()
  assert.ok(usage.databaseBytes > 0)
  assert.ok(Number.isInteger(usage.cachedEntries))

  // Auto-download: a per-room choice wins over the global setting.
  assert.equal(chat.autoDownload(room.id, 'image'), false)
  preferences.set('app:autoDownloadPhotos', true)
  assert.equal(chat.autoDownload(room.id, 'image'), true)
  chat.setAutoDownload(room.id, 'image', false)
  assert.equal(chat.autoDownload(room.id, 'image'), false)
  const rooms = await chat.listRooms()
  assert.equal(rooms.length, 1)
  assert.equal(rooms[0].id, room.id)

  const sent = await chat.send(room.id, 'Hello MLS world!', { dispatch: false })
  assert.equal(sent.sendState, 'sending')
  const messages = await chat.listMessages(room.id)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].plaintext, 'Hello MLS world!')

  // Edit, react, and reply persistence
  const edited = await chat.updateMessage(room.id, sent.id, 'Hello edited world!')
  assert.equal(edited.edited, true)
  assert.equal(edited.plaintext, 'Hello edited world!')
  assert.equal((await chat.messageHistory(sent.id)).length, 1)

  // Unchanged text is not a new version.
  await chat.updateMessage(room.id, sent.id, 'Hello edited world!')
  assert.equal((await chat.messageHistory(sent.id)).length, 1)

  // An edit outside the 15-minute window is refused.
  const sqlite = await storage.openSqlite('u-chat')
  await sqlite.driver.run('UPDATE messages SET created_at = ? WHERE message_id = ?', [Date.now() - 20 * 60 * 1000, sent.id])
  assert.equal(await chat.updateMessage(room.id, sent.id, 'Too late'), null)
  assert.equal((await chat.messageHistory(sent.id)).length, 1)
  await sqlite.driver.run('UPDATE messages SET created_at = ? WHERE message_id = ?', [Date.now(), sent.id])

  // With a token but no MLS group the edit stays local: never plaintext.
  const originalFetch = globalThis.fetch
  let requests = 0
  globalThis.fetch = async () => { requests += 1; return { ok: true, status: 200, json: async () => ({}) } }
  setSessionToken('test-token')
  try {
    await chat.updateMessage(room.id, sent.id, 'Another edit')
    assert.equal(requests, 0)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
  }

  const reacted = await chat.toggleReaction(room.id, sent.id, '👍')
  assert.deepEqual(reacted.reactions, [{ emoji: '👍', count: 1, byMe: true, by: ['u-chat'] }])
  // The stored aggregation names who reacted.
  const stored = (await chat.listMessages(room.id)).find((message) => message.id === sent.id)
  assert.deepEqual(stored.reactions, [{ emoji: '👍', count: 1, byMe: true, by: ['u-chat'] }])
  const unReacted = await chat.toggleReaction(room.id, sent.id, '👍')
  assert.deepEqual(unReacted.reactions, [])

  const reply = await chat.send(room.id, 'Agreed!', {
    dispatch: false,
    replyTo: { id: sent.id, sender: 'You', plaintext: edited.plaintext }
  })
  assert.equal(reply.replyTo.id, sent.id)

  // V2-39: add local messages, dismiss one, bulk clear remaining
  const card = await chat.addLocal(room.id, 'Who am I', 'core.chat', {
    contentType: 'card',
    cardData: { kind: 'whoami', rows: [{ label: 'User ID', value: 'u-chat' }] }
  })
  assert.equal(card.contentType, 'card')
  const storedCard = (await chat.listLocal(room.id)).find((entry) => entry.id === card.id)
  assert.equal(storedCard.contentType, 'card')
  assert.deepEqual(storedCard.cardData, { kind: 'whoami', rows: [{ label: 'User ID', value: 'u-chat' }] })
  await chat.dismissLocal(card.id, room.id)

  const loc1 = await chat.addLocal(room.id, 'You rolled a 6', 'core.chat')
  const loc2 = await chat.addLocal(room.id, 'Status: ready', 'core.chat')
  const otherRoomLoc = await chat.addLocal('other-room', 'Keep me', 'core.chat')
  assert.equal((await chat.listLocal(room.id)).length, 2)

  await chat.dismissLocal(loc1.id, room.id)
  const afterDismiss = await chat.listLocal(room.id)
  assert.equal(afterDismiss.length, 1)
  assert.equal(afterDismiss[0].id, loc2.id)

  await chat.clearLocal(room.id)
  assert.equal((await chat.listLocal(room.id)).length, 0)
  // Other room's local messages untouched
  assert.equal((await chat.listLocal('other-room')).length, 1)
  assert.equal((await chat.listLocal('other-room'))[0].id, otherRoomLoc.id)

  // V2-114: outgoing client events and incoming per-room typing state.
  const stopRealtime = chat.startRealtime(new AbortController().signal)

  // A room deleted elsewhere disappears locally (with its messages).
  await socketHandlers.get('room.deleted')({ room_id: room.id })
  assert.equal((await chat.listRooms()).some((entry) => entry.id === room.id), false)
  const typingSeen = []
  chat.onTyping(({ roomId, users }) => typingSeen.push([roomId, [...users]]))

  assert.equal(chat.sendTyping(room.id, true), true)
  assert.deepEqual(triggered.at(-1), [
    'client-typing.start',
    { user_id: 'u-chat' },
    `private-room-${room.id}`
  ])

  socketHandlers.get('client-typing.start')({
    user_id: 'bob',
    channel: `private-room-${room.id}`
  })
  assert.deepEqual(chat.typingUsers(room.id), ['bob'])
  assert.deepEqual(typingSeen.at(-1), [room.id, ['bob']])

  socketHandlers.get('client-typing.stop')({
    user_id: 'bob',
    channel: `private-room-${room.id}`
  })
  assert.deepEqual(chat.typingUsers(room.id), [])

  // Read receipts: a read.count event updates the per-room aggregate.
  const readCountSeen = []
  chat.onReadCount((roomId) => readCountSeen.push(roomId))
  socketHandlers.get('read.count')({
    room_id: room.id,
    message_id: 'm1',
    epoch: 2,
    seq: 7,
    count: 3
  })
  assert.deepEqual(readCountSeen, [room.id])
  assert.deepEqual(chat.readCount(room.id), { messageId: 'm1', epoch: 2, seq: 7, count: 3 })
  assert.equal(chat.readCount('other-room'), null)

  // Opening a room purges messages whose expiry has passed.
  const expiring = await chat.send(room.id, 'this will expire', { dispatch: false })
  const expiringDb = await storage.openSqlite('u-chat')
  await expiringDb.driver.run('UPDATE messages SET expires_at = ? WHERE message_id = ?', [Date.now() - 1000, expiring.id])
  routeCallback({ id: room.id })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal((await chat.listMessages(room.id)).some((message) => message.id === expiring.id), false)

  // Two-client simulation (V2-114): Bob runs his own chat plugin instance
  // whose typing trigger is delivered to Alice's room channel handler.
  const bobSocket = {
    on: () => () => {},
    trigger: (event, payload, channel) => {
      socketHandlers.get(event)?.({ ...payload, channel })
    }
  }
  const bobChat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-bob' }) },
    preferences,
    storage,
    crypto: cryptoApi,
    outbox,
    socket: bobSocket,
    settings,
    router
  }))
  bobChat.sendTyping(room.id, true)
  assert.deepEqual(chat.typingUsers(room.id), ['u-bob'])
  bobChat.sendTyping(room.id, false)
  assert.deepEqual(chat.typingUsers(room.id), [])

  // The privacy setting suppresses both emission and display.
  settingValues.set('typingIndicators', false)
  assert.equal(chat.sendTyping(room.id, true), false)
  socketHandlers.get('client-typing.start')({
    user_id: 'carol',
    channel: `private-room-${room.id}`
  })
  assert.deepEqual(chat.typingUsers(room.id), [])
  stopRealtime()
})

const createHarness = async ({ notifications = [], routed = [], i18n = null, settings = {}, crypto = null, capabilities = null } = {}) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-chat', { driver: createNodeDriver() })
  const cryptoApi = (await cryptoPlugin.client.context(testContext({})))(testContext({}))
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage
  }))
  const socketHandlers = new Map()
  const triggered = []
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    trigger: (...args) => triggered.push(args),
    subscribeUser: () => {},
    connect: () => {}
  }
  const preferenceValues = new Map()
  const preferences = {
    get: (key) => preferenceValues.get(key),
    set: (key, value) => preferenceValues.set(key, value),
    delete: (key) => preferenceValues.delete(key),
    keys: () => [...preferenceValues.keys()]
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage,
    crypto: crypto ?? cryptoApi,
    outbox,
    socket,
    settings: { get: (key) => settings[key] },
    preferences,
    capabilities,
    notificationRouter: {
      show: (notification) => notifications.push(notification),
      route: (notification, context) => {
        routed.push({ notification, context })
        return { action: 'banner' }
      }
    },
    i18n: i18n ?? { t: (key) => key }
  }))
  return { chat, db, socketHandlers, triggered, preferenceValues, routed, close: () => storage.close('u-chat') }
}

test('marking a room read from a notification advances to the newest message', async () => {
  const harness = await createHarness()
  try {
    const room = await harness.chat.createRoom('Notify Room')
    const first = await harness.chat.send(room.id, 'one', { dispatch: false })
    const second = await harness.chat.send(room.id, 'two', { dispatch: false })
    // Deterministic ordering: sends in the same millisecond would tie.
    await harness.db.driver.run('UPDATE messages SET created_at = ? WHERE message_id = ?', [1000, first.id])
    await harness.db.driver.run('UPDATE messages SET created_at = ? WHERE message_id = ?', [2000, second.id])

    assert.equal(await harness.chat.markRoomRead(room.id), true)
    assert.equal(await harness.chat.lastReadMessageId(room.id), second.id)

    // An empty room has nothing to mark.
    const empty = await harness.chat.createRoom('Empty Room')
    assert.equal(await harness.chat.markRoomRead(empty.id), false)
  } finally {
    await harness.close()
  }
})

test('room roles come from /rooms and locally created rooms are owner-owned', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') return { ok: true, json: async () => ({}) }
    return {
      ok: true,
      json: async () => ({
        rooms: [{ id: 'abcdefghijklmnopqrstuv', current_user_role: 'moderator', created_at: '2026-01-01T00:00:00Z' }]
      })
    }
  }
  try {
    assert.equal(harness.chat.roomRole('abcdefghijklmnopqrstuv'), null, 'server roles fail closed before a fetch')
    await harness.chat.listRooms()
    assert.equal(harness.chat.roomRole('abcdefghijklmnopqrstuv'), 'moderator')

    const local = await harness.chat.createRoom('Local room')
    assert.equal(local.id.startsWith('room-'), true)
    assert.equal(harness.chat.roomRole(local.id), 'owner')
    assert.equal(harness.chat.roomRole('default'), 'owner')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('listRooms notifies room listeners when only the server role changes', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  const controller = new AbortController()
  const roomId = 'abcdefghijklmnopqrstuv'
  let role = 'moderator'
  let changes = 0
  setSessionToken('token')
  const now = Date.now()
  await harness.db.driver.run(
    'INSERT INTO rooms (room_id, name, created_at, updated_at, joined_at, server_room, metadata_blob, metadata_version) VALUES (?, ?, ?, ?, ?, 1, ?, 1)',
    [roomId, 'Server Room', now, now, now, Uint8Array.from([1])]
  )
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') return { ok: true, json: async () => ({}) }
    return {
      ok: true,
      json: async () => ({
        rooms: [{
          id: roomId,
          name: 'Server Room',
          current_user_role: role,
          metadata: 'AQ',
          metadata_version: 1,
          created_at: '2026-01-01T00:00:00Z'
        }]
      })
    }
  }
  try {
    harness.chat.onRoomsChange(() => { changes += 1 }, controller.signal)
    await harness.chat.listRooms()
    assert.equal(harness.chat.roomRole(roomId), 'moderator')
    assert.equal(changes, 1)

    changes = 0
    role = 'admin'
    await harness.chat.listRooms()
    assert.equal(harness.chat.roomRole(roomId), 'admin')
    assert.equal(changes, 1)
  } finally {
    controller.abort()
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('listRooms marks server rooms missing from the authoritative list as left', async () => {
  const notifications = []
  const harness = await createHarness({ notifications })
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  try {
    // A server room cached earlier, and a locally created room that the server
    // has never heard of.
    await harness.db.driver.run(
      'INSERT INTO rooms (room_id, name, created_at, updated_at, server_room) VALUES (?, ?, ?, ?, 1)',
      ['abcdefghijklmnopqrstuv', 'Kicked room', 1, 1]
    )
    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) })
    const local = await harness.chat.createRoom('Local room')

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ rooms: [] }) })
    const rooms = await harness.chat.listRooms()
    assert.deepEqual(rooms.map((room) => room.id), [local.id])

    const kicked = await harness.db.repos.rooms.get('abcdefghijklmnopqrstuv')
    assert.ok(kicked.left_at, 'server room marked left')
    assert.equal(await harness.chat.roomRole('abcdefghijklmnopqrstuv'), null)
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].category, 'member-change')
    assert.equal(notifications[0].roomId, 'abcdefghijklmnopqrstuv')

    // Running again is idempotent: no extra banner, still hidden.
    assert.deepEqual((await harness.chat.listRooms()).map((room) => room.id), [local.id])
    assert.equal(notifications.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('a self removal marks the room left, banners and notifies membership listeners', async () => {
  const notifications = []
  const harness = await createHarness({ notifications })
  try {
    const room = await harness.chat.createRoom('Kick me')
    const events = []
    harness.chat.onMembershipChange((event) => events.push(event))

    const stop = harness.chat.startRealtime(new AbortController().signal)
    const handler = harness.socketHandlers.get('room.member_removed')
    assert.equal(typeof handler, 'function')

    // Other members leaving only notify listeners.
    await handler({ room_id: room.id, user_id: 'u-other' })
    assert.deepEqual(events.at(-1), { roomId: room.id, type: 'removed', userId: 'u-other' })
    assert.equal(notifications.length, 0)

    await handler({ room_id: room.id, user_id: 'u-chat' })
    assert.deepEqual(events.at(-1), { roomId: room.id, type: 'self-removed' })
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].category, 'member-change')
    assert.equal(await harness.chat.roomRole(room.id), 'owner')

    const row = await harness.db.repos.rooms.get(room.id)
    assert.ok(row.left_at, 'local history kept, room marked left')
    assert.deepEqual((await harness.chat.listRooms()).map((item) => item.id), [])
    stop()
  } finally {
    await harness.close()
  }
})

test('per-room privacy overrides gate typing indicators and read receipts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settings = { typingIndicators: false, readReceipts: true }
  const harness = await createHarness({ settings })
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const room = await harness.chat.createRoom('Privacy Room')
    harness.chat.startRealtime(new AbortController().signal)

    // Global switching: typing indicators off, read receipts on.
    assert.equal(harness.chat.typingIndicators(room.id), false)
    assert.equal(harness.chat.sendTyping(room.id, true), false)
    assert.equal(harness.chat.readReceipts(room.id), true)

    // A room override can turn typing back on despite the global setting.
    harness.chat.setRoomTypingIndicators(room.id, true)
    assert.equal(harness.chat.typingIndicators(room.id), true)
    assert.equal(harness.chat.sendTyping(room.id, true), true)
    assert.deepEqual(harness.triggered.at(-1), [
      'client-typing.start',
      { user_id: 'u-chat' },
      `private-room-${room.id}`
    ])

    // Read receipts: the server hears about reads only when enabled.
    globalThis.fetch = originalFetch
    const posts = []
    globalThis.fetch = async (url, options = {}) => {
      posts.push({ url: String(url), options })
      return { ok: true, status: 200, json: async () => ({}) }
    }
    await harness.chat.readState(room.id, 'm1')
    t.mock.timers.tick(30_000)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(posts.filter((call) => call.url.includes('/users/me/read-state')).length, 1)

    harness.chat.setRoomReadReceipts(room.id, false)
    assert.equal(harness.chat.readReceipts(room.id), false)
    await harness.chat.readState(room.id, 'm2')
    t.mock.timers.tick(30_000)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(posts.filter((call) => call.url.includes('/users/me/read-state')).length, 1)

    // Local read state still advanced for the divider/badges.
    assert.equal(await harness.chat.lastReadMessageId(room.id), 'm2')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('room limits are cached from /rooms and retention updates PATCH the room', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  const calls = []
  const roomId = 'abcdefghijklmnopqrstuv'
  try {
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), options })
      if (options.method === 'PATCH') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            room_id: roomId,
            metadata_version: 1,
            retention_days: 30,
            effective_message_retention_days: 30
          })
        }
      }
      if (String(url).includes('/retention/preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ messages_affected: 4, attachments_affected: 2 })
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          rooms: [{
            id: roomId,
            current_user_role: 'owner',
            retention_days: 0,
            effective_message_retention_days: 0,
            max_file_size_bytes: 1048576,
            effective_max_file_size_bytes: 1048576
          }]
        })
      }
    }

    await harness.chat.listRooms()
    assert.deepEqual(harness.chat.roomLimits(roomId), {
      retentionDays: 0,
      effectiveRetentionDays: 0,
      maxFileSizeBytes: 1048576,
      effectiveMaxFileSizeBytes: 1048576
    })

    const preview = await harness.chat.roomRetentionPreview(roomId, 30)
    assert.equal(preview.messages_affected, 4)
    const previewCall = calls.find((call) => call.url.includes('/retention/preview'))
    assert.equal(previewCall.options.method, 'POST')
    assert.equal(JSON.parse(previewCall.options.body).retention_days, 30)

    const result = await harness.chat.updateRoomRetention(roomId, 30)
    assert.deepEqual(result, { retentionDays: 30, effectiveRetentionDays: 30 })
    const patch = calls.find((call) => call.options.method === 'PATCH')
    assert.equal(patch.url, `/api/v1/rooms/${roomId}`)
    assert.deepEqual(JSON.parse(patch.options.body), { retention_days: 30 })
    assert.equal(harness.chat.roomLimits(roomId).retentionDays, 30)

    // null resets to the server default.
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), options })
      return {
        ok: true,
        status: 200,
        json: async () => ({ retention_days: null, effective_message_retention_days: 90 })
      }
    }
    const reset = await harness.chat.updateRoomRetention(roomId, null)
    assert.deepEqual(reset, { retentionDays: null, effectiveRetentionDays: 90 })
    const resetPatch = calls.at(-1)
    assert.deepEqual(JSON.parse(resetPatch.options.body), { retention_days: null })

    // A forbidden response surfaces its status and error code.
    globalThis.fetch = async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: 'forbidden' })
    })
    await assert.rejects(harness.chat.updateRoomRetention(roomId, 30), (error) => {
      assert.equal(error.status, 403)
      assert.equal(error.code, 'forbidden')
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('composer drafts are stored per room and cleared when empty', async () => {
  const harness = await createHarness()
  try {
    assert.equal(await harness.chat.getDraft('room-a'), null)
    const roomEvents = []
    const draftEvents = []
    harness.chat.onRoomsChange(() => roomEvents.push('rooms'))
    harness.chat.onDraftChange((event) => draftEvents.push(event))

    await harness.chat.saveDraft('room-a', 'hello draft')
    await harness.chat.saveDraft('room-a', 'hello draft')
    await harness.chat.saveDraft('room-b', 'other draft', 'message-1')

    const a = await harness.chat.getDraft('room-a')
    assert.equal(a.text, 'hello draft')
    assert.equal(a.replyTo, null)
    const b = await harness.chat.getDraft('room-b')
    assert.equal(b.text, 'other draft')
    assert.equal(b.replyTo, 'message-1')
    assert.deepEqual(roomEvents, [], 'draft saves never broadcast full room changes')
    assert.deepEqual(draftEvents.map((event) => [event.roomId, event.draft?.text ?? null]), [
      ['room-a', 'hello draft'],
      ['room-b', 'other draft']
    ])

    await harness.chat.clearDraft('room-a')
    await harness.chat.clearDraft('room-a')
    assert.equal(await harness.chat.getDraft('room-a'), null)
    assert.equal(draftEvents.filter((event) => event.roomId === 'room-a').length, 2)

    // Saving blank text without a reply removes the row instead of storing "".
    await harness.chat.saveDraft('room-b', '   ', null)
    assert.equal(await harness.chat.getDraft('room-b'), null)
    assert.equal(draftEvents.at(-1).draft, null)
    const beforeEmpty = draftEvents.length
    await harness.chat.saveDraft('room-empty', '   ', null)
    assert.equal(draftEvents.length, beforeEmpty, 'empty drafts on rooms without a row are no-ops')
    assert.deepEqual(roomEvents, [])
  } finally {
    await harness.close()
  }
})

test('delete for everyone keeps an in-place tombstone; delete for me removes it', async () => {
  const harness = await createHarness()
  try {
    const room = await harness.chat.createRoom('Tombstones')
    const sent = await harness.chat.send(room.id, 'this will be deleted', { dispatch: false })

    await harness.chat.deleteMessage(room.id, sent.id)
    const row = await harness.db.repos.messages.get(sent.id)
    assert.ok(row?.deleted_at, 'row kept with deleted_at')
    assert.equal(row.plaintext, null, 'content cleared')

    const messages = await harness.chat.listMessages(room.id)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].deleted, true)
    assert.equal(messages[0].plaintext, '')

    // A local delete-for-me removes the row entirely (no tombstone).
    await harness.chat.deleteForMe(sent.id)
    assert.equal(await harness.db.repos.messages.get(sent.id), null)
  } finally {
    await harness.close()
  }
})

test('leaving keeps local history while deleting drops it, and failures keep the room', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  try {
    const events = []
    harness.chat.onMembershipChange((event) => events.push(event))

    globalThis.fetch = async (_url, options = {}) => ({
      ok: true,
      status: options.method === 'DELETE' ? 204 : 200,
      json: async () => ({ outcome: 'left' })
    })

    const left = await harness.chat.createRoom('Keep me')
    const leaveResult = await harness.chat.leaveRoom(left.id)
    assert.equal(leaveResult.ok, true)
    assert.equal(leaveResult.outcome, 'left')
    assert.ok((await harness.db.repos.rooms.get(left.id)).left_at, 'room marked left, row kept')
    assert.deepEqual(await harness.chat.listRooms(), [])
    assert.deepEqual(events.at(-1), { roomId: left.id, type: 'left' })

    const deleted = await harness.chat.createRoom('Delete me')
    const deleteResult = await harness.chat.deleteRoom(deleted.id)
    assert.equal(deleteResult.ok, true)
    assert.equal(await harness.db.repos.rooms.get(deleted.id), null)
    assert.deepEqual(events.at(-1), { roomId: deleted.id, type: 'deleted' })

    // A rejected server call never hides the room.
    globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) })
    const kept = await harness.chat.createRoom('Stay')
    const failed = await harness.chat.leaveRoom(kept.id)
    assert.deepEqual([failed.ok, failed.status], [false, 403])
    assert.equal((await harness.db.repos.rooms.get(kept.id)).left_at, null)
    assert.equal((await harness.chat.listRooms()).length, 1)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('auto-download preferences and room storage usage are per room', async () => {
  const harness = await createHarness()
  const { blobCache } = await import('../src/lib/blob-cache.js')
  try {
    const room = await harness.chat.createRoom('Media Room')
    const other = await harness.chat.createRoom('Other Room')

    assert.equal(harness.chat.autoDownload(room.id, 'image'), false)
    harness.chat.setAutoDownload(room.id, 'image', true)
    harness.chat.setAutoDownload(room.id, 'video', true)
    harness.chat.setAutoDownload(room.id, 'document', true)
    assert.equal(harness.chat.autoDownload(room.id, 'image'), true)
    assert.equal(harness.chat.autoDownload(room.id, 'video'), true)
    assert.equal(harness.chat.autoDownload(room.id, 'audio'), true, 'audio shares the documents group')
    assert.equal(harness.chat.autoDownload(other.id, 'image'), false)
    // The stored group names are accepted too (the settings UI uses them).
    assert.equal(harness.chat.autoDownload(room.id, 'photos'), true)
    harness.chat.setAutoDownload(room.id, 'image', false)
    assert.equal(harness.chat.autoDownload(room.id, 'image'), false)

    const sent = await harness.chat.send(room.id, 'attachment', { dispatch: false })
    await harness.db.repos.attachments.upsert({
      attachment_id: 'a1',
      message_id: sent.id,
      room_id: room.id,
      file_id: 'f1',
      file_size: 2048,
      padded_size: 4096,
      content_type: 'image/png'
    })
    blobCache.put('a1', new Uint8Array(100), 'image/png')

    const usage = await harness.chat.roomStorageUsage(room.id)
    assert.equal(usage.attachmentCount, 1)
    assert.equal(usage.attachmentBytes, 2048)
    assert.equal(usage.cachedEntries, 1)
    assert.equal(usage.cachedBytes, 100)

    // Another room sees nothing.
    assert.equal((await harness.chat.roomStorageUsage(other.id)).attachmentCount, 0)

    const cleared = await harness.chat.clearRoomCache(room.id)
    assert.equal(cleared.cleared, 1)
    assert.equal(blobCache.get('a1'), null)
    assert.equal((await harness.chat.roomStorageUsage(room.id)).cachedEntries, 0)
    // The stored attachment row is untouched.
    assert.equal((await harness.chat.roomStorageUsage(room.id)).attachmentCount, 1)
  } finally {
    await harness.close()
  }
})

test('an outbox replay unwraps its envelope instead of storing it raw', async () => {
  const harness = await createHarness()
  try {
    const room = await harness.chat.createRoom('Replay Room')
    const { encodeMessage } = await import('../src/lib/chat/message-envelope.js')
    const envelope = encodeMessage('hello replay', {
      linkPreview: { url: 'https://example.com/a', title: 'A' },
      mentions: [],
      expiresAt: Date.now() + 60_000
    })
    const sent = await harness.chat.send(room.id, envelope, { dispatch: false })
    assert.equal(sent.plaintext, 'hello replay')
    assert.equal(sent.linkPreview?.title, 'A')
    assert.ok(sent.expiresAt > Date.now(), 'expiry preserved from the envelope')
    const [stored] = await harness.chat.listMessages(room.id)
    assert.equal(stored.plaintext, 'hello replay')
  } finally {
    await harness.close()
  }
})

test('room moderation override wins over the instance mode', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  const roomId = 'abcdefghijklmnopqrstuv'
  try {
    let override = null
    globalThis.fetch = async (url, options = {}) => {
      if (options.method === 'PATCH') {
        const body = JSON.parse(options.body)
        override = body.moderation_override
        return { ok: true, status: 200, json: async () => ({ moderation_override: override }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          rooms: [{ id: roomId, current_user_role: 'owner', moderation_override: override }]
        })
      }
    }

    await harness.chat.listRooms()
    assert.equal(harness.chat.roomModerationOverride(roomId), null)

    // Without an override the instance capability decides.
    assert.equal(await harness.chat.effectiveModerationMode(roomId), 'messenger')

    assert.equal(await harness.chat.updateRoomModeration(roomId, 'discord'), 'discord')
    assert.equal(harness.chat.roomModerationOverride(roomId), 'discord')
    assert.equal(await harness.chat.effectiveModerationMode(roomId), 'discord')

    // Clearing it restores inheritance.
    assert.equal(await harness.chat.updateRoomModeration(roomId, null), null)
    assert.equal(await harness.chat.effectiveModerationMode(roomId), 'messenger')

    // A forbidden response surfaces the status.
    globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) })
    await assert.rejects(harness.chat.updateRoomModeration(roomId, 'discord'), (error) => {
      assert.equal(error.status, 403)
      assert.equal(error.code, 'forbidden')
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('sender names learned from encrypted messages are cached per peer', async () => {
  const harness = await createHarness({ crypto: plaintextCrypto() })
  try {
    const room = await harness.chat.createRoom('Names')
    const stop = harness.chat.startRealtime(new AbortController().signal)
    const { encodeMessage } = await import('../src/lib/chat/message-envelope.js')

    // A plaintext envelope (no MLS group in this harness) carrying a name.
    const wire = encodeMessage('hi from alice', { senderName: 'Alice' })
    await harness.socketHandlers.get('message.new')({
      room_id: room.id,
      message_id: 'm-name-1',
      sender_id: 'u-alice',
      ciphertext: Buffer.from(wire).toString('base64')
    })

    assert.deepEqual(await harness.chat.listPeerNames(), { 'u-alice': 'Alice' })
    const row = await harness.db.repos.users.get('u-alice')
    assert.equal(row.display_name, 'Alice')

    // Messages without a name keep the cached one.
    await harness.socketHandlers.get('message.new')({
      room_id: room.id,
      message_id: 'm-name-2',
      sender_id: 'u-alice',
      ciphertext: Buffer.from('no envelope here').toString('base64')
    })
    assert.deepEqual(await harness.chat.listPeerNames(), { 'u-alice': 'Alice' })
    stop()
  } finally {
    await harness.close()
  }
})

test('messages from another own device display as You while same-client echoes are skipped', async () => {
  const hadLocalStorage = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage')
  const previousLocalStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (key === 'atoll_client_id' ? 'phone-device' : null),
      setItem: () => {},
      removeItem: () => {}
    }
  })
  const harness = await createHarness({ crypto: plaintextCrypto() })
  try {
    const room = await harness.chat.createRoom('Multi Device')
    const stop = harness.chat.startRealtime(new AbortController().signal)
    const seen = []
    harness.chat.onMessage((message) => seen.push(message))
    const onMessage = harness.socketHandlers.get('message.new')
    const { encodeMessage } = await import('../src/lib/chat/message-envelope.js')
    const wire = encodeMessage('from another device', { senderName: 'Thomas' })

    await onMessage({
      room_id: room.id,
      message_id: 'm-own-web',
      sender_id: 'u-chat',
      sender_client_id: 'web-device',
      epoch: 4,
      seq: 17,
      content_type: 'application',
      ciphertext: Buffer.from(wire).toString('base64'),
      created_at: new Date().toISOString()
    })

    const rows = await harness.chat.listMessages(room.id)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].plaintext, 'from another device')
    assert.equal(rows[0].sender, 'You')
    assert.equal(seen.find((message) => message.id === 'm-own-web')?.sender, 'You')
    assert.equal(harness.routed.length, 0, 'own messages never trigger peer notifications')

    // Same-client echo arrives before the local send response owns the row.
    await onMessage({
      room_id: room.id,
      message_id: 'm-own-phone',
      sender_id: 'u-chat',
      sender_client_id: 'phone-device',
      epoch: 4,
      seq: 18,
      content_type: 'application',
      ciphertext: Buffer.from(encodeMessage('from this phone')).toString('base64'),
      created_at: new Date().toISOString()
    })
    assert.equal((await harness.chat.listMessages(room.id)).length, 1)
    assert.equal(harness.routed.length, 0)
    stop()
  } finally {
    await harness.close()
    if (hadLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: previousLocalStorage })
    } else {
      delete globalThis.localStorage
    }
  }
})

test('provisional peer usernames fill blank profiles and real shared names take precedence', async () => {
  const harness = await createHarness({ crypto: plaintextCrypto() })
  try {
    const profileEvents = []
    harness.chat.onPeerProfileChange((userId) => profileEvents.push(userId))
    assert.equal(await harness.chat.rememberPeerName('u-peer', 'Grandalf'), true)
    assert.deepEqual(await harness.chat.listPeerNames(), { 'u-peer': 'Grandalf' })
    assert.equal(await harness.chat.rememberPeerName('u-peer', 'Another Name'), false)
    assert.deepEqual(await harness.chat.listPeerNames(), { 'u-peer': 'Grandalf' })
    assert.deepEqual(profileEvents, ['u-peer'])

    const room = await harness.chat.createRoom('Peer Names')
    const stop = harness.chat.startRealtime(new AbortController().signal)
    const { encodeMessage } = await import('../src/lib/chat/message-envelope.js')
    const onMessage = harness.socketHandlers.get('message.new')
    await onMessage({
      room_id: room.id,
      message_id: 'm-peer-profile',
      sender_id: 'u-peer',
      content_type: 'application',
      ciphertext: Buffer.from(encodeMessage('', {
        senderName: 'Real Name',
        profileUpdate: true
      })).toString('base64'),
      created_at: new Date().toISOString()
    })
    assert.deepEqual(await harness.chat.listPeerNames(), { 'u-peer': 'Real Name' })
    assert.deepEqual(profileEvents, ['u-peer', 'u-peer'])
    stop()
  } finally {
    await harness.close()
  }
})

test('server-room messages without an MLS group stay pending and never expose raw ciphertext', async () => {
  const harness = await createHarness()
  try {
    const roomId = 'server-room-undecryptable'
    await harness.db.repos.rooms.upsert({
      room_id: roomId,
      name: null,
      created_at: 1,
      updated_at: 1,
      joined_at: 1,
      server_room: 1
    })
    const stop = harness.chat.startRealtime(new AbortController().signal)
    const binary = Uint8Array.from([0xff, 0xfe, 0x80, 0x00, 0x01, 0xc3, 0x28])
    await harness.socketHandlers.get('message.new')({
      room_id: roomId,
      message_id: 'm-garbled',
      sender_id: 'u-bob',
      ciphertext: Buffer.from(binary).toString('base64')
    })

    const row = await harness.db.repos.messages.get('m-garbled')
    assert.equal(row.plaintext, null)
    assert.deepEqual([...row.ciphertext], [...binary])
    const messages = await harness.chat.listMessages(roomId)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].plaintext, '')
    assert.equal(messages[0].state, 'pending')
    stop()
  } finally {
    await harness.close()
  }
})

test('room order is pushed to the server and applied from sync events', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  const calls = []
  try {
    const first = await harness.chat.createRoom('First')
    const second = await harness.chat.createRoom('Second')

    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), options })
      return { ok: true, status: 200, json: async () => ({ room_ids: [second.id, first.id], user_seq: 3 }) }
    }

    await harness.chat.reorderRooms([second.id, first.id])
    const patch = calls.find((call) => call.options.method === 'PATCH')
    assert.equal(patch.url, '/api/v1/users/me/room-order')
    assert.deepEqual(JSON.parse(patch.options.body).room_ids, [second.id, first.id])

    const localOrder = async () => (await harness.db.repos.roomOrder.all())
      .sort((a, b) => a.position - b.position)
      .map((row) => row.room_id)
    assert.deepEqual(await localOrder(), [second.id, first.id])

    // Another device's reorder arrives over the user channel.
    const stop = harness.chat.startRealtime(new AbortController().signal)
    await harness.socketHandlers.get('room_order.sync')({ room_ids: [first.id, second.id] })
    assert.deepEqual(await localOrder(), [first.id, second.id])
    // Stale rows for rooms no longer in the list are dropped.
    await harness.socketHandlers.get('room_order.sync')({ room_ids: [second.id] })
    assert.deepEqual(await localOrder(), [second.id])
    stop()
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('decrypted messages route notifications with a mention override', async () => {
  const harness = await createHarness({ crypto: plaintextCrypto() })
  try {
    const room = await harness.chat.createRoom('Notify Room')
    harness.chat.setRoomMuted(room.id, true)
    const stop = harness.chat.startRealtime(new AbortController().signal)
    const { encodeMessage } = await import('../src/lib/chat/message-envelope.js')

    // A plain message from another sender: routed as a message (the router
    // will suppress it because the room is muted).
    await harness.socketHandlers.get('message.new')({
      room_id: room.id,
      message_id: 'n-1',
      sender_id: 'u-bob',
      ciphertext: Buffer.from(encodeMessage('hello all', { senderName: 'Bob' })).toString('base64')
    })
    const plain = harness.routed.at(-1)
    assert.equal(plain.notification.category, 'message')
    assert.equal(plain.notification.title, 'Bob')
    assert.equal(plain.notification.body, 'hello all')
    assert.deepEqual(plain.context.mutedRooms, [room.id])
    assert.equal(plain.context.ownUserId, 'u-chat')

    // A mention of the local user upgrades the category.
    await harness.socketHandlers.get('message.new')({
      room_id: room.id,
      message_id: 'n-2',
      sender_id: 'u-bob',
      ciphertext: Buffer.from(encodeMessage('hey @you', {
        mentions: [{ user_id: 'u-chat', offset: 4, length: 4 }]
      })).toString('base64')
    })
    const mention = harness.routed.at(-1)
    assert.equal(mention.notification.category, 'mention')

    // Message previews are a privacy setting with a per-room override.
    harness.preferenceValues.set('app:messagePreviews', false)
    await harness.socketHandlers.get('message.new')({
      room_id: room.id,
      message_id: 'n-3',
      sender_id: 'u-bob',
      ciphertext: Buffer.from(encodeMessage('hidden text', { senderName: 'Bob' })).toString('base64')
    })
    const hidden = harness.routed.at(-1)
    assert.equal(hidden.notification.title, 'Bob')
    assert.equal(hidden.notification.body, '')

    harness.preferenceValues.set(`room:previews:${room.id}`, true)
    await harness.socketHandlers.get('message.new')({
      room_id: room.id,
      message_id: 'n-4',
      sender_id: 'u-bob',
      ciphertext: Buffer.from(encodeMessage('shown again', { senderName: 'Bob' })).toString('base64')
    })
    assert.equal(harness.routed.at(-1).notification.body, 'shown again')
    stop()
  } finally {
    await harness.close()
  }
})

test('local rooms skip server history and failed history fetches back off', async () => {
  const harness = await createHarness()
  const originalFetch = globalThis.fetch
  let calls = []
  let nextStatus = 404
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return { ok: false, status: nextStatus, json: async () => ({}) }
  }
  try {
    setSessionToken('test-token')

    // A room that could not be created on the server stays local and never
    // asks the server for history (which would 404 and retrigger renders).
    const local = await harness.chat.createRoom('Local Room')
    calls = []
    assert.deepEqual(await harness.chat.listMessages(local.id), [])
    assert.deepEqual(calls, [])
    // Repeated opens stay quiet.
    await harness.chat.listMessages(local.id)
    assert.deepEqual(calls, [])

    // A local-only room never dispatches send/edit/reaction requests to the
    // server even when a session token is present.
    const localMessage = await harness.chat.send(local.id, 'stays local')
    await harness.chat.updateMessage(local.id, localMessage.id, 'edited locally')
    await harness.chat.toggleReaction(local.id, localMessage.id, '👍')
    assert.deepEqual(calls, [])
    const localRows = await harness.chat.listMessages(local.id)
    assert.equal(localRows.length, 1)
    assert.equal(localRows[0].plaintext, 'edited locally')
    assert.deepEqual(localRows[0].reactions, [{ emoji: '👍', count: 1, byMe: true, by: ['u-chat'] }])

    // A server-backed room whose history fetch fails does not re-fetch on
    // every render: 404 marks it handled, other errors use a cooldown.
    const gone = await harness.chat.createRoom('Gone Room')
    await harness.db.driver.run('UPDATE rooms SET server_room = 1 WHERE room_id = ?', [gone.id])
    calls = []
    nextStatus = 404
    await harness.chat.listMessages(gone.id)
    assert.equal(calls.length, 1)
    assert.match(calls[0], /\/messages/)
    await harness.chat.listMessages(gone.id)
    assert.equal(calls.length, 1)

    const failing = await harness.chat.createRoom('Failing Room')
    await harness.db.driver.run('UPDATE rooms SET server_room = 1 WHERE room_id = ?', [failing.id])
    calls = []
    nextStatus = 500
    await harness.chat.listMessages(failing.id)
    assert.equal(calls.length, 1)
    await harness.chat.listMessages(failing.id)
    assert.equal(calls.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('link previews are only fetched through the proxy when enabled', async () => {
  let enabled = false
  const capabilities = {
    get: async () => ({
      extension_proxy_key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
      link_preview_proxy_enabled: enabled
    })
  }
  const harness = await createHarness({ capabilities })
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return { ok: false, status: 502, json: async () => ({}) }
  }
  try {
    setSessionToken('test-token')
    const room = await harness.chat.createRoom('Preview Room')
    calls.length = 0

    const disabled = await harness.chat.send(room.id, 'Check https://example.com/a', { dispatch: false })
    assert.equal(calls.length, 0)
    assert.equal(disabled.linkPreview?.fallback, true)
    assert.equal(disabled.linkPreview?.title, 'example.com')

    enabled = true
    const attempted = await harness.chat.send(room.id, 'Check https://example.com/b', { dispatch: false })
    assert.equal(calls.length, 1)
    assert.equal(calls[0], '/api/v1/link-preview/proxy')
    assert.equal(attempted.linkPreview?.fallback, true)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})
