import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import cryptoPlugin from '../src/plugins/crypto-plugin.js'
import outboxPlugin from '../src/plugins/outbox-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { createNodeDriver } from './helpers/sqlite.js'

test('chat plugin persists rooms, messages, and local message dismiss / bulk clear in per-user storage', async () => {
  const storage = (await storagePlugin.client.context({}))({})
  await storage.openSqlite('u-chat', { driver: createNodeDriver() })
  const cryptoApi = (await cryptoPlugin.client.context({}))({})
  const outbox = (await outboxPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage
  })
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
  const chat = (await chatPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage,
    crypto: cryptoApi,
    outbox,
    socket,
    settings
  })

  const room = await chat.createRoom('Design Team')
  assert.equal(room.name, 'Design Team')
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

  const reacted = await chat.toggleReaction(room.id, sent.id, '👍')
  assert.deepEqual(reacted.reactions, [{ emoji: '👍', count: 1, byMe: true }])
  const unReacted = await chat.toggleReaction(room.id, sent.id, '👍')
  assert.deepEqual(unReacted.reactions, [])

  const reply = await chat.send(room.id, 'Agreed!', {
    dispatch: false,
    replyTo: { id: sent.id, sender: 'You', plaintext: edited.plaintext }
  })
  assert.equal(reply.replyTo.id, sent.id)

  // V2-39: add local messages, dismiss one, bulk clear remaining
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

const createHarness = async ({ notifications = [], i18n = null } = {}) => {
  const storage = (await storagePlugin.client.context({}))({})
  const db = await storage.openSqlite('u-chat', { driver: createNodeDriver() })
  const cryptoApi = (await cryptoPlugin.client.context({}))({})
  const outbox = (await outboxPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage
  })
  const socketHandlers = new Map()
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    trigger: () => {},
    subscribeUser: () => {},
    connect: () => {}
  }
  const chat = (await chatPlugin.client.context({}))({
    auth: { session: () => ({ user_id: 'u-chat' }) },
    storage,
    crypto: cryptoApi,
    outbox,
    socket,
    settings: { get: () => undefined },
    notificationRouter: { show: (notification) => notifications.push(notification) },
    i18n: i18n ?? { t: (key) => key }
  })
  return { chat, db, socketHandlers, close: () => storage.close('u-chat') }
}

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
