import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import { encodeMessage } from '../src/lib/chat/message-envelope.js'
import en from '../src/locales/en.js'
import fr from '../src/locales/fr.js'
import { createNodeDriver } from './helpers/sqlite.js'

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const waitFor = async (condition, { timeout = 4000, interval = 25 } = {}) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await condition()) return true
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  return false
}

const createRecoveryHarness = async ({ mlsState, lifecycle = null, i18n = null } = {}) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-recover', { driver: createNodeDriver() })
  const state = mlsState ?? { hasGroup: false, plaintext: '', decrypts: 0, welcomeReady: false }
  const mls = {
    hasGroup: () => state.hasGroup,
    decryptMessage: async () => {
      state.decrypts += 1
      if (!state.hasGroup) throw new Error('no group')
      return { plaintext: state.plaintext }
    },
    encryptMessage: async () => ({ ciphertext: new Uint8Array([1, 2, 3]), epoch: 1 })
  }
  const cryptoApi = {
    mls: () => mls,
    mlsSync: {
      ensureKeyPackages: async () => {},
      pollWelcomes: async () => {
        if (state.welcomeReady) state.hasGroup = true
        return []
      },
      restoreRoomGroup: async () => {
        state.restoreCount = (state.restoreCount ?? 0) + 1
        return false
      },
      createRoomGroup: async () => false
    }
  }
  const socketHandlers = new Map()
  const reconnectHandlers = []
  const socket = {
    on: (event, callback) => {
      socketHandlers.set(event, callback)
      return () => socketHandlers.delete(event)
    },
    trigger: () => {},
    subscribeUser: () => {},
    connect: () => {},
    onReconnect: (callback) => {
      reconnectHandlers.push(callback)
      return () => {}
    }
  }
  const preferenceValues = new Map()
  const preferences = {
    get: (key) => preferenceValues.get(key),
    set: (key, value) => preferenceValues.set(key, value),
    delete: (key) => preferenceValues.delete(key),
    keys: () => [...preferenceValues.keys()],
    subscribe: () => () => {}
  }
  const routed = []
  const notifications = []
  const chatI18n = i18n ?? { t: (key) => en[key] ?? key }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-recover' }) },
    storage,
    crypto: cryptoApi,
    socket,
    settings: { get: () => undefined },
    preferences,
    lifecycle,
    router: {
      getRoute: () => ({}),
      subscribe: () => () => {}
    },
    i18n: chatI18n,
    notificationRouter: {
      show: (notification) => notifications.push(notification),
      route: (notification, context) => {
        routed.push({ notification, context })
        return { action: 'banner' }
      }
    }
  }))
  return {
    chat,
    db,
    state,
    socketHandlers,
    reconnectHandlers,
    routed,
    notifications,
    close: () => storage.close('u-recover')
  }
}

const addServerRoom = async (db, roomId, { joinedAt = 1000 } = {}) => {
  await db.repos.rooms.upsert({
    room_id: roomId,
    name: 'Recovery',
    created_at: 1000,
    updated_at: 1000,
    joined_at: joinedAt,
    server_room: 1
  })
}

test('a message arriving before the chat is ready is stored raw, pending, and opens automatically', async () => {
  const harness = await createRecoveryHarness()
  const originalFetch = globalThis.fetch
  let stopRealtime = null
  try {
    const roomId = 'room-recovery-race'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    stopRealtime = harness.chat.startRealtime(new AbortController().signal)

    const wire = Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03])
    const wireB64 = Buffer.from(wire).toString('base64url')
    await harness.socketHandlers.get('message.new')({
      room_id: roomId,
      message_id: 'm-recovery-race',
      sender_id: 'u-bob',
      ciphertext: wireB64,
      created_at: new Date(5000).toISOString()
    })

    const stored = await harness.db.repos.messages.get('m-recovery-race')
    assert.equal(stored.plaintext, null, 'never stores fallback text as plaintext')
    assert.equal(stored.content_type, 'application')
    assert.equal(stored.decrypt_state, 'pending')
    assert.deepEqual([...stored.ciphertext], [...wire], 'raw ciphertext is preserved')

    // The immediate notification never leaks a sender id or error text.
    const pendingNotification = harness.routed.at(-1).notification
    assert.equal(pendingNotification.title, 'Atoll Chat')
    assert.equal(pendingNotification.body, 'New message')

    const pendingList = await harness.chat.listMessages(roomId)
    assert.equal(pendingList.length, 1)
    assert.equal(pendingList[0].plaintext, '')
    assert.equal(pendingList[0].state, 'pending')

    assert.equal(await harness.chat.roomStatus(roomId), 'pending')
    assert.equal(harness.chat.roomStatusNow(roomId), 'pending')
    assert.equal(harness.chat.messageStatus('m-recovery-race'), 'pending')
    assert.equal((await harness.chat.roomSummary(roomId)).preview, 'Getting chat ready…')

    // The chat becomes ready while the user keeps it open: the bounded
    // foreground retry decrypts the message without any user action.
    harness.state.hasGroup = true
    harness.state.plaintext = encodeMessage('Now it opens')
    const opened = await waitFor(async () => {
      const list = await harness.chat.listMessages(roomId)
      return list[0]?.plaintext === 'Now it opens'
    })
    assert.equal(opened, true, 'pending message heals automatically')

    const healed = await harness.db.repos.messages.get('m-recovery-race')
    assert.equal(healed.plaintext, 'Now it opens')
    assert.equal(healed.decrypt_state, null)
    assert.deepEqual([...healed.ciphertext], [...wire], 'raw ciphertext is not overwritten')
    const list = await harness.chat.listMessages(roomId)
    assert.equal(list[0].state, 'ready')
    assert.equal(harness.chat.messageStatus('m-recovery-race'), 'ready')
    await harness.chat.roomStatus(roomId)
    assert.equal(harness.chat.roomStatusNow(roomId), 'ready')
  } finally {
    stopRealtime?.()
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('pending message retries batch per room, back off, and skip decrypt work without a group', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  const harness = await createRecoveryHarness()
  const originalFetch = globalThis.fetch
  let stopRealtime = null
  try {
    const roomId = 'room-retry-batch'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })
    stopRealtime = harness.chat.startRealtime(new AbortController().signal)

    const ids = ['m-retry-1', 'm-retry-2', 'm-retry-3']
    for (const messageId of ids) {
      await harness.socketHandlers.get('message.new')({
        room_id: roomId,
        message_id: messageId,
        sender_id: 'u-bob',
        ciphertext: Buffer.from([4, 5, 6]).toString('base64url'),
        created_at: new Date(1_000_000).toISOString()
      })
      assert.equal(harness.chat.messageStatus(messageId), 'pending')
    }
    harness.state.restoreCount = 0
    harness.state.decrypts = 0

    // All three pending messages share one room-level restore/retry pass.
    t.mock.timers.tick(1_000)
    await flush()
    assert.equal(harness.state.restoreCount, 1, 'one shared restore for the room')
    assert.equal(harness.state.decrypts, 0, 'no decrypt attempts while the group is missing')
    for (const messageId of ids) assert.equal(harness.chat.messageStatus(messageId), 'pending')

    // Backoff prevents the next tick from retrying immediately.
    t.mock.timers.tick(1_000)
    await flush()
    assert.equal(harness.state.restoreCount, 1, 'retry is deferred by backoff')
    t.mock.timers.tick(1_000)
    await flush()
    assert.equal(harness.state.restoreCount, 2, 'second retry runs after the backoff')

    // Once the group appears, one batch pass opens every pending message.
    harness.state.hasGroup = true
    harness.state.plaintext = encodeMessage('Opened together')
    t.mock.timers.tick(4_000)
    await flush()
    const list = await harness.chat.listMessages(roomId)
    assert.equal(list.length, 3)
    for (const message of list) {
      assert.equal(message.plaintext, 'Opened together')
      assert.equal(message.state, 'ready')
    }
    for (const messageId of ids) assert.equal(harness.chat.messageStatus(messageId), 'ready')
  } finally {
    stopRealtime?.()
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('history sync fills a missing wire for a pending row and opens it', async () => {
  const state = { hasGroup: true, plaintext: encodeMessage('Recovered from history'), decrypts: 0 }
  const harness = await createRecoveryHarness({ mlsState: state })
  const originalFetch = globalThis.fetch
  try {
    const roomId = 'room-recovery-legacy-sync'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    await harness.db.repos.messages.upsert({
      message_id: 'm-recovery-legacy-sync',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 0,
      seq: 0,
      content_type: 'application',
      ciphertext: new Uint8Array(),
      plaintext: null,
      decrypt_state: 'pending',
      created_at: 2000,
      send_state: 'sent'
    })
    const wire = Uint8Array.from([9, 8, 7, 6, 5, 4])
    const wireB64 = Buffer.from(wire).toString('base64url')
    setSessionToken('token')
    globalThis.fetch = async (url) => {
      if (String(url).includes('/messages?limit=100')) {
        return {
          ok: true,
          json: async () => ({
            messages: [{
              id: 'm-recovery-legacy-sync',
              room_id: roomId,
              sender_id: 'u-bob',
              epoch: 4,
              seq: 9,
              content_type: 'application',
              ciphertext: wireB64,
              created_at: new Date(2000).toISOString()
            }],
            has_more: false
          })
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    const list = await harness.chat.listMessages(roomId)
    assert.equal(list.length, 1)
    assert.equal(list[0].plaintext, 'Recovered from history')
    assert.equal(list[0].state, 'ready')
    const row = await harness.db.repos.messages.get('m-recovery-legacy-sync')
    assert.equal(row.plaintext, 'Recovered from history')
    assert.equal(row.content_type, 'application')
    assert.equal(row.decrypt_state, null)
    assert.deepEqual([...row.ciphertext], [...wire])
    assert.equal(row.epoch, 4)
    assert.equal(row.seq, 9)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('history sync preserves reply_to on inserted and updated rows', async () => {
  const state = { hasGroup: true, plaintext: encodeMessage('Reply body'), decrypts: 0 }
  const harness = await createRecoveryHarness({ mlsState: state })
  const originalFetch = globalThis.fetch
  try {
    const roomId = 'room-recovery-reply-to'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    await harness.db.repos.messages.upsert({
      message_id: 'm-reply',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 0,
      seq: 1,
      content_type: 'application',
      ciphertext: new Uint8Array([1]),
      plaintext: 'Reply body',
      reply_to: null,
      created_at: 2000,
      send_state: 'sent'
    })
    const wire = Uint8Array.from([3, 1, 4, 1, 5])
    const wireB64 = Buffer.from(wire).toString('base64url')
    setSessionToken('token')
    globalThis.fetch = async (url) => {
      if (String(url).includes('/messages?limit=100')) {
        return {
          ok: true,
          json: async () => ({
            messages: [
              {
                id: 'm-target',
                room_id: roomId,
                sender_id: 'u-alice',
                epoch: 0,
                seq: 0,
                content_type: 'application',
                ciphertext: wireB64,
                reply_to: null,
                created_at: new Date(1000).toISOString()
              },
              {
                id: 'm-reply',
                room_id: roomId,
                sender_id: 'u-bob',
                epoch: 0,
                seq: 1,
                content_type: 'application',
                ciphertext: wireB64,
                reply_to: 'm-target',
                created_at: new Date(2000).toISOString()
              },
              {
                id: 'm-followup',
                room_id: roomId,
                sender_id: 'u-bob',
                epoch: 0,
                seq: 2,
                content_type: 'application',
                ciphertext: wireB64,
                reply_to: 'm-reply',
                created_at: new Date(3000).toISOString()
              }
            ],
            has_more: false
          })
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    const list = await harness.chat.listMessages(roomId)
    assert.equal(list.length, 3)
    const updated = await harness.db.repos.messages.get('m-reply')
    assert.equal(updated.reply_to, 'm-target')
    const inserted = await harness.db.repos.messages.get('m-followup')
    assert.equal(inserted.reply_to, 'm-reply')
    assert.equal(list.find((message) => message.id === 'm-reply').replyTo.id, 'm-target')
    assert.equal(list.find((message) => message.id === 'm-followup').replyTo.id, 'm-reply')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('a pending row with an empty wire recovers through the ciphertext endpoint', async () => {
  const state = { hasGroup: true, plaintext: encodeMessage('Repaired message'), decrypts: 0 }
  const harness = await createRecoveryHarness({ mlsState: state })
  const originalFetch = globalThis.fetch
  try {
    const roomId = 'room-recovery-endpoint'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    await harness.db.repos.messages.upsert({
      message_id: 'm-recovery-endpoint',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 0,
      seq: 0,
      content_type: 'application',
      ciphertext: new Uint8Array(),
      plaintext: null,
      decrypt_state: 'pending',
      created_at: 2000,
      send_state: 'sent'
    })
    const wire = Uint8Array.from([1, 3, 3, 7, 7, 7])
    const wireB64 = Buffer.from(wire).toString('base64url')
    setSessionToken('token')
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/api/v1/rooms/room-recovery-endpoint/messages/m-recovery-endpoint/ciphertext')) {
        return { ok: true, json: async () => ({ ciphertext: wireB64 }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    // History sync 404s, so the pending recovery path must fetch the wire.
    const pendingList = await harness.chat.listMessages(roomId)
    assert.equal(pendingList[0].state, 'pending')
    assert.equal(await harness.chat.retryMessage(roomId, 'm-recovery-endpoint'), 'ready')
    const list = await harness.chat.listMessages(roomId)
    assert.equal(list[0].plaintext, 'Repaired message')
    assert.equal(list[0].state, 'ready')
    const row = await harness.db.repos.messages.get('m-recovery-endpoint')
    assert.equal(row.plaintext, 'Repaired message')
    assert.equal(row.content_type, 'application')
    assert.deepEqual([...row.ciphertext], [...wire])
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('pending states fail after 30s of active foreground time, pause in background, and retry fresh', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  let foreground = true
  const handlers = { foreground: [], background: [] }
  const emitLifecycle = (name) => {
    for (const callback of handlers[name]) callback()
  }
  const lifecycle = {
    isForeground: () => foreground,
    onForeground: (callback) => {
      handlers.foreground.push(callback)
      return () => {
        const index = handlers.foreground.indexOf(callback)
        if (index >= 0) handlers.foreground.splice(index, 1)
      }
    },
    onBackground: (callback) => {
      handlers.background.push(callback)
      return () => {
        const index = handlers.background.indexOf(callback)
        if (index >= 0) handlers.background.splice(index, 1)
      }
    }
  }
  const harness = await createRecoveryHarness({ lifecycle })
  const originalFetch = globalThis.fetch
  let stopRealtime = null
  try {
    const roomId = 'room-recovery-grace'
    const messageId = 'm-recovery-grace'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    stopRealtime = harness.chat.startRealtime(new AbortController().signal)
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })

    await harness.socketHandlers.get('message.new')({
      room_id: roomId,
      message_id: messageId,
      sender_id: 'u-bob',
      ciphertext: Buffer.from([4, 5, 6]).toString('base64url'),
      created_at: new Date(1_000_000).toISOString()
    })
    assert.equal(await harness.chat.roomStatus(roomId), 'pending')
    assert.equal(harness.chat.messageStatus(messageId), 'pending')

    // Background time does not consume the foreground grace window.
    foreground = false
    emitLifecycle('background')
    t.mock.timers.tick(45_000)
    await flush()
    assert.equal(harness.chat.roomStatusNow(roomId), 'pending')
    assert.equal(harness.chat.messageStatus(messageId), 'pending')
    assert.equal((await harness.chat.roomSummary(roomId)).preview, 'Getting chat ready…')

    // 29s foreground is still pending, 30s turns both terminal.
    foreground = true
    emitLifecycle('foreground')
    t.mock.timers.tick(29_000)
    await flush()
    assert.equal(harness.chat.roomStatusNow(roomId), 'pending')
    assert.equal(harness.chat.messageStatus(messageId), 'pending')
    t.mock.timers.tick(2_000)
    await flush()
    assert.equal(harness.chat.roomStatusNow(roomId), 'failed')
    assert.equal(harness.chat.messageStatus(messageId), 'failed')

    const failedList = await harness.chat.listMessages(roomId)
    assert.equal(failedList[0].plaintext, '')
    assert.equal(failedList[0].state, 'failed')
    assert.equal((await harness.chat.roomSummary(roomId)).preview, 'This chat isn’t ready yet.')

    // Manual chat retry returns both to pending with a fresh 30s window.
    assert.equal(await harness.chat.retryRoom(roomId), 'pending')
    assert.equal(harness.chat.messageStatus(messageId), 'pending')
    t.mock.timers.tick(29_000)
    await flush()
    assert.equal(harness.chat.roomStatusNow(roomId), 'pending')
    assert.equal(harness.chat.messageStatus(messageId), 'pending')
    t.mock.timers.tick(2_000)
    await flush()
    assert.equal(harness.chat.roomStatusNow(roomId), 'failed')
    assert.equal(harness.chat.messageStatus(messageId), 'failed')

    // A message-level retry resets that message to pending with a fresh window.
    assert.equal(await harness.chat.retryMessage(roomId, messageId), 'pending')
    assert.equal(harness.chat.messageStatus(messageId), 'pending')

    // When the chat is ready, retrying the message opens it immediately.
    harness.state.hasGroup = true
    harness.state.plaintext = encodeMessage('Opened after retry')
    assert.equal(await harness.chat.retryMessage(roomId, messageId), 'ready')
    const retried = await harness.chat.listMessages(roomId)
    assert.equal(retried[0].plaintext, 'Opened after retry')
    assert.equal(retried[0].state, 'ready')
    assert.equal(harness.chat.messageStatus(messageId), 'ready')
    assert.equal(await harness.chat.roomStatus(roomId), 'ready')
    assert.equal(harness.chat.roomStatusNow(roomId), 'ready')
  } finally {
    stopRealtime?.()
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('realtime messages ignore unencrypted plaintext payloads', async () => {
  const harness = await createRecoveryHarness()
  const stop = harness.chat.startRealtime(new AbortController().signal)
  try {
    const roomId = 'room-recovery-strict-wire'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    await harness.socketHandlers.get('message.new')({
      room_id: roomId,
      message_id: 'm-strict-wire',
      sender_id: 'u-bob',
      ciphertext: Buffer.from([1, 2, 3]).toString('base64url'),
      plaintext: encodeMessage('untrusted server plaintext')
    })
    const row = await harness.db.repos.messages.get('m-strict-wire')
    assert.equal(row.plaintext, null)
    assert.equal(row.decrypt_state, 'pending')
    const list = await harness.chat.listMessages(roomId)
    assert.equal(list[0].plaintext, '')
    assert.equal(list[0].state, 'pending')
  } finally {
    stop()
    await harness.close()
  }
})

test('protocol rows are hidden and never shown as pending messages or unread items', async () => {
  const harness = await createRecoveryHarness()
  try {
    const roomId = 'room-recovery-protocol'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    await harness.db.repos.messages.upsert({
      message_id: 'm-protocol-commit',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 0,
      seq: 0,
      content_type: 'commit',
      ciphertext: Uint8Array.from([7, 8, 9]),
      plaintext: null,
      decrypt_state: 'pending',
      created_at: 2000,
      send_state: 'sent'
    })
    await harness.db.repos.messages.upsert({
      message_id: 'm-protocol-key',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 1,
      seq: 1,
      content_type: 'room-key',
      ciphertext: Uint8Array.from([1, 2, 3]),
      plaintext: '',
      created_at: 2001,
      send_state: 'sent'
    })
    await harness.db.repos.messages.upsert({
      message_id: 'm-protocol-text',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 1,
      seq: 2,
      content_type: 'application',
      ciphertext: Uint8Array.from([4, 5, 6]),
      plaintext: encodeMessage('actual message'),
      created_at: 2002,
      send_state: 'sent'
    })

    const list = await harness.chat.listMessages(roomId)
    assert.deepEqual(list.map((message) => message.id), ['m-protocol-text'])
    const summary = await harness.chat.roomSummary(roomId)
    assert.equal(summary.preview, 'actual message')
    assert.equal(summary.unread, 1)
    const commitRow = await harness.db.repos.messages.get('m-protocol-commit')
    assert.equal(commitRow.decrypt_state, null)
    assert.equal(harness.chat.messageStatus('m-protocol-commit'), 'ready')
  } finally {
    await harness.close()
  }
})

test('an incoming realtime protocol commit is hidden without a notification', async () => {
  const harness = await createRecoveryHarness()
  try {
    const roomId = 'room-recovery-protocol-live'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    const stop = harness.chat.startRealtime(new AbortController().signal)
    await harness.socketHandlers.get('message.new')({
      room_id: roomId,
      message_id: 'm-protocol-live',
      sender_id: 'u-bob',
      content_type: 'commit',
      ciphertext: Buffer.from([1, 2, 3]).toString('base64url'),
      created_at: new Date(5000).toISOString()
    })
    assert.equal(harness.routed.length, 0)
    const list = await harness.chat.listMessages(roomId)
    assert.equal(list.length, 0)
    const row = await harness.db.repos.messages.get('m-protocol-live')
    assert.equal(row.content_type, 'commit')
    assert.equal(row.plaintext, null)
    assert.equal(row.decrypt_state, null)
    stop()
  } finally {
    await harness.close()
  }
})

test('pre-join history is marked as history while current messages stay pending', async () => {
  const harness = await createRecoveryHarness()
  try {
    const roomId = 'room-recovery-history'
    await addServerRoom(harness.db, roomId, { joinedAt: 5000 })
    await harness.db.repos.messages.upsert({
      message_id: 'm-old-history',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 1,
      seq: 1,
      content_type: 'application',
      ciphertext: Uint8Array.from([1, 2, 3]),
      plaintext: null,
      created_at: 1000,
      send_state: 'sent'
    })
    await harness.db.repos.messages.upsert({
      message_id: 'm-current-pending',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 2,
      seq: 2,
      content_type: 'application',
      ciphertext: Uint8Array.from([4, 5, 6]),
      plaintext: null,
      decrypt_state: 'pending',
      created_at: 6000,
      send_state: 'sent'
    })

    const list = await harness.chat.listMessages(roomId)
    const old = list.find((message) => message.id === 'm-old-history')
    const current = list.find((message) => message.id === 'm-current-pending')
    assert.equal(old.state, 'history')
    assert.equal(old.plaintext, '')
    assert.equal(current.state, 'pending')
    const oldRow = await harness.db.repos.messages.get('m-old-history')
    assert.equal(oldRow.decrypt_state, 'history')
  } finally {
    await harness.close()
  }
})

test('server room join timestamps classify unclassified rows and preserve explicit state', async () => {
  const harness = await createRecoveryHarness()
  const stop = harness.chat.startRealtime(new AbortController().signal)
  try {
    const roomId = 'room-recovery-joined-at'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    await harness.db.repos.messages.upsert({
      message_id: 'm-unclassified',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 1,
      seq: 1,
      content_type: 'application',
      ciphertext: Uint8Array.from([1, 2, 3]),
      plaintext: null,
      created_at: 2000,
      send_state: 'sent'
    })
    await harness.db.repos.messages.upsert({
      message_id: 'm-explicit-pending',
      room_id: roomId,
      sender_id: 'u-bob',
      sender_type: 'user',
      epoch: 1,
      seq: 2,
      content_type: 'application',
      ciphertext: Uint8Array.from([4, 5, 6]),
      plaintext: null,
      decrypt_state: 'pending',
      created_at: 2000,
      send_state: 'sent'
    })

    const joinedAtIso = '2026-01-01T00:00:00.000Z'
    await harness.socketHandlers.get('room.member_added')({
      room_id: roomId,
      user_id: 'u-recover',
      role: 'member',
      joined_at: joinedAtIso
    })

    const room = await harness.db.repos.rooms.get(roomId)
    assert.equal(room.joined_at, Date.parse(joinedAtIso))
    const unclassified = await harness.db.repos.messages.get('m-unclassified')
    const explicit = await harness.db.repos.messages.get('m-explicit-pending')
    assert.equal(unclassified.decrypt_state, 'history')
    assert.equal(explicit.decrypt_state, 'pending')
    const list = await harness.chat.listMessages(roomId)
    assert.equal(list.find((message) => message.id === 'm-unclassified').state, 'history')
    assert.equal(list.find((message) => message.id === 'm-explicit-pending').state, 'pending')
  } finally {
    stop()
    await harness.close()
  }
})

test('readiness copy matches the approved English and French strings', () => {
  const keys = [
    'chat.gettingChatReady',
    'chat.gettingChatReadyPreview',
    'chat.chatNotReady',
    'chat.chatReady',
    'chat.openingMessage',
    'chat.messageCouldNotOpen',
    'chat.tryAgain',
    'chat.earlierMessagesUnavailable'
  ]
  assert.deepEqual(Object.fromEntries(keys.map((key) => [key, en[key]])), {
    'chat.gettingChatReady': 'Getting this chat ready…',
    'chat.gettingChatReadyPreview': 'Getting chat ready…',
    'chat.chatNotReady': 'This chat isn’t ready yet.',
    'chat.chatReady': 'Chat ready',
    'chat.openingMessage': 'Opening message…',
    'chat.messageCouldNotOpen': 'This message couldn’t be opened on this device.',
    'chat.tryAgain': 'Try again',
    'chat.earlierMessagesUnavailable': 'Earlier messages aren’t available on this device.'
  })
  assert.deepEqual(Object.fromEntries(keys.map((key) => [key, fr[key]])), {
    'chat.gettingChatReady': 'Préparation de la conversation…',
    'chat.gettingChatReadyPreview': 'Préparation…',
    'chat.chatNotReady': 'Cette conversation n’est pas encore prête.',
    'chat.chatReady': 'Conversation prête',
    'chat.openingMessage': 'Ouverture du message…',
    'chat.messageCouldNotOpen': 'Impossible d’ouvrir ce message sur cet appareil.',
    'chat.tryAgain': 'Réessayer',
    'chat.earlierMessagesUnavailable': 'Les messages précédents ne sont pas disponibles sur cet appareil.'
  })
  for (const key of keys) {
    assert.ok(en[key])
    assert.ok(fr[key])
  }
})
