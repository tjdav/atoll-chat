import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import authPlugin from '../src/plugins/auth-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import en from '../src/locales/en.js'
import { createNodeDriver } from './helpers/sqlite.js'

const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const waitFor = async (condition, { timeout = 4000, interval = 20 } = {}) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await condition()) return true
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  return false
}

const exportKey = crypto.getRandomValues(new Uint8Array(64))

const createHarness = async ({ mls, mlsSync = {}, lifecycle = null } = {}) => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const db = await storage.openSqlite('u-me', { driver: createNodeDriver() })
  const prefs = new Map()
  const prefSubs = new Map()
  const preferences = {
    get: (key) => prefs.get(key) ?? null,
    set: async (key, value) => {
      prefs.set(key, value)
      for (const cb of prefSubs.get(key) ?? []) cb(value)
      return value
    },
    delete: async (key) => { prefs.delete(key) },
    keys: () => [...prefs.keys()],
    subscribe: (key, cb) => {
      if (!prefSubs.has(key)) prefSubs.set(key, new Set())
      prefSubs.get(key).add(cb)
      return () => prefSubs.get(key)?.delete(cb)
    }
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
  const cryptoApi = {
    mls: () => mls,
    mlsSync: {
      ensureKeyPackages: async () => {},
      pollWelcomes: async () => [],
      processPendingRemoves: async () => {},
      restoreRoomGroup: async () => true,
      ...mlsSync
    }
  }
  const chat = (await chatPlugin.client.context(testContext({})))(testContext({
    auth: { ...auth, session: () => ({ user_id: 'u-me' }) },
    secureStorage,
    storage,
    preferences,
    socket,
    lifecycle,
    crypto: cryptoApi,
    settings: { get: () => undefined },
    router: { getRoute: () => ({}), subscribe: () => () => {} },
    i18n: { t: (key) => en[key] ?? key },
    notificationRouter: { show: () => {}, route: () => ({}) }
  }))
  return {
    chat,
    db,
    db2: db,
    preferences,
    getPref: (key) => prefs.get(key) ?? null,
    socketHandlers,
    reconnectHandlers,
    close: () => storage.close('u-me')
  }
}

const addServerRoom = async (db, roomId, { joinedAt = 1000 } = {}) => {
  await db.repos.rooms.upsert({
    room_id: roomId,
    name: 'Room',
    created_at: 1000,
    updated_at: 1000,
    joined_at: joinedAt,
    server_room: 1
  })
}

test('pending adds are processed on boot, mls.add_pending, foreground, room open, and room retry', async () => {
  const pendingCalls = []
  const foreground = []
  const lifecycle = {
    isForeground: () => true,
    onForeground: (cb) => { foreground.push(cb); return () => {} },
    onBackground: () => () => {}
  }
  const harness = await createHarness({
    lifecycle,
    mls: {
      hasGroup: () => true,
      hasUser: async () => true,
      decryptMessage: async () => ({ plaintext: '' }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    },
    mlsSync: {
      processPendingAdds: async (opts) => {
        pendingCalls.push(opts)
        return { processed: 0, added: 0, targets: [] }
      }
    }
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })
  setSessionToken('token')
  const controller = new AbortController()
  try {
    const roomId = 'room-pending-trigger'
    await addServerRoom(harness.db, roomId)
    const stop = harness.chat.startRealtime(controller.signal)
    assert.equal(await waitFor(() => pendingCalls.some((call) => call.roomId === roomId)), true,
      'boot processes pending adds')

    assert.ok(harness.socketHandlers.get('mls.add_pending'), 'mls.add_pending listener is registered')
    const afterBoot = pendingCalls.length
    harness.socketHandlers.get('mls.add_pending')({ room_id: roomId })
    assert.equal(await waitFor(() => pendingCalls.length > afterBoot), true,
      'event triggers pending add processing')

    const afterEvent = pendingCalls.length
    for (const cb of foreground) cb()
    assert.equal(await waitFor(() => pendingCalls.length > afterEvent), true,
      'foreground triggers pending add processing')

    const afterForeground = pendingCalls.length
    await harness.chat.markRoomOpened(roomId)
    assert.equal(await waitFor(() => pendingCalls.length > afterForeground), true,
      'opening the room triggers pending add processing')

    const afterOpen = pendingCalls.length
    await harness.chat.retryRoom(roomId)
    assert.equal(pendingCalls.length > afterOpen, true, 'retrying the room triggers pending add processing')

    stop()
    assert.equal(harness.socketHandlers.get('mls.add_pending'), undefined, 'unsubscribed')
  } finally {
    controller.abort()
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('device revocation triggers pending remove processing', async () => {
  const removeCalls = []
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      hasUser: async () => true,
      getEpoch: async () => 1,
      decryptMessage: async () => ({ plaintext: '' }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    },
    mlsSync: {
      processPendingRemoves: async (opts) => {
        removeCalls.push(opts)
        return { processed: 0, targets: [] }
      }
    }
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) })
  setSessionToken('token')
  try {
    const roomId = 'room-device-revoke'
    await addServerRoom(harness.db, roomId)
    const controller = new AbortController()
    harness.chat.startRealtime(controller.signal)
    assert.equal(await waitFor(() => removeCalls.some((call) => call.roomId === roomId)), true)

    const before = removeCalls.length
    harness.socketHandlers.get('device.revoked')()
    assert.equal(await waitFor(() => removeCalls.length > before), true)
    controller.abort()
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('recordRoomJoinedAt persists the authoritative boundary and preserves explicit message states', async () => {
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      hasUser: async () => true,
      decryptMessage: async () => ({ plaintext: '' }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    }
  })
  try {
    const roomId = 'room-record-joined'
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

    const joinedAt = '2026-01-01T00:00:00.000Z'
    assert.equal(await harness.chat.recordRoomJoinedAt(roomId, joinedAt), true)
    const room = await harness.db.repos.rooms.get(roomId)
    assert.equal(room.joined_at, Date.parse(joinedAt))
    assert.equal((await harness.db.repos.messages.get('m-unclassified')).decrypt_state, 'history')
    assert.equal((await harness.db.repos.messages.get('m-explicit-pending')).decrypt_state, 'pending')
  } finally {
    await harness.close()
  }
})

test('welcome sync reads fallback joined_at from members and refetches cached history', async () => {
  const welcomeRooms = []
  const rmkHolder = { value: null }
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      hasUser: async () => true,
      decryptMessage: async () => ({
        plaintext: JSON.stringify({ type: 'room-key', version: 1, rmk: rmkHolder.value })
      }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    },
    mlsSync: {
      pollWelcomes: async () => [...welcomeRooms]
    }
  })
  const originalFetch = globalThis.fetch
  try {
    const room = await harness.chat.createRoom('Welcome Cache Room')
    const roomId = room.id
    const metadataBlob = (await harness.db.repos.rooms.get(roomId)).metadata_blob
    rmkHolder.value = harness.getPref(`room:key:${roomId}`)

    await harness.db.repos.rooms.upsert({
      ...(await harness.db.repos.rooms.get(roomId)),
      server_room: 1
    })

    // Mark history as cached before the Welcome exists.
    setSessionToken('token')
    globalThis.fetch = async (url) => {
      if (String(url).includes('/messages')) {
        return { ok: true, status: 200, json: async () => ({ messages: [], has_more: false }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }
    assert.deepEqual(await harness.chat.listMessages(roomId), [])
    await harness.db.repos.rooms.upsert({
      ...(await harness.db.repos.rooms.get(roomId)),
      name: null,
      metadata_blob: metadataBlob
    })

    const requests = []
    const joinedAtIso = '2026-02-01T00:00:00.000Z'
    let messageFetches = 0
    globalThis.fetch = async (url) => {
      const path = String(url)
      requests.push(path)
      if (path.includes('/members')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            members: [{
              type: 'user',
              user_id: 'u-me',
              role: 'member',
              joined_at: joinedAtIso
            }],
            next_cursor: null
          })
        }
      }
      if (path.includes('/messages')) {
        messageFetches += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            messages: [{
              id: 'rk-welcome',
              room_id: roomId,
              sender_id: 'u-owner',
              ciphertext: Buffer.from([1, 2, 3]).toString('base64url'),
              created_at: '2025-12-01T00:00:00.000Z'
            }],
            has_more: false
          })
        }
      }
      if (path === `/api/v1/rooms/${roomId}`) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: roomId, metadata: null, metadata_version: 0 })
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    welcomeRooms.push({ roomId })
    const controller = new AbortController()
    const stop = harness.chat.startRealtime(controller.signal)
    try {
      const restored = await waitFor(async () => {
        const row = await harness.db.repos.rooms.get(roomId)
        return row?.joined_at === Date.parse(joinedAtIso) && row?.name === 'Welcome Cache Room'
      })
      assert.equal(restored, true, 'welcome sync refetched history and restored the room name')
      assert.ok(messageFetches >= 1, 'history was refetched even though it had been cached')
      assert.ok(requests.some((url) => url.includes('/members')))
    } finally {
      stop()
      controller.abort()
    }
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('late Welcome marks a pending room ready without a restart', async () => {
  const state = { hasGroup: false }
  const welcome = { active: false }
  const roomId = 'room-late-welcome'
  const pollCalls = []
  const harness = await createHarness({
    mls: {
      hasGroup: () => state.hasGroup,
      decryptMessage: async () => ({ plaintext: '' }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    },
    mlsSync: {
      pollWelcomes: async () => {
        pollCalls.push(roomId)
        return welcome.active ? [{ roomId }] : []
      },
      restoreRoomGroup: async () => state.hasGroup,
      processPendingAdds: async () => ({ processed: 0, added: 0, targets: [] }),
      processPendingRemoves: async () => ({ processed: 0, targets: [] })
    }
  })
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.endsWith('/mls/self-repair')) return { ok: true, status: 200, json: async () => ({}) }
    if (path.endsWith('/pending-adds')) return { ok: true, status: 200, json: async () => ({ pending_adds: [] }) }
    if (path.endsWith('/pending-removes')) return { ok: true, status: 200, json: async () => ({ removes: [] }) }
    if (path.includes('/messages')) {
      if (options.method === 'POST') return { ok: true, status: 201, json: async () => ({}) }
      return { ok: true, status: 200, json: async () => ({ messages: [], has_more: false }) }
    }
    if (path.includes('/members')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          members: [{ type: 'user', user_id: 'u-me', role: 'owner', joined_at: '2026-01-01T00:00:00Z' }],
          next_cursor: null
        })
      }
    }
    if (path === `/api/v1/rooms/${roomId}`) {
      return { ok: true, status: 200, json: async () => ({ id: roomId, current_user_role: 'member' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const controller = new AbortController()
  try {
    await addServerRoom(harness.db, roomId)
    assert.equal(await harness.chat.roomStatus(roomId), 'pending')
    const stop = harness.chat.startRealtime(controller.signal)
    assert.equal(await waitFor(() => pollCalls.length >= 1), true)
    assert.equal(harness.chat.roomStatusNow(roomId), 'pending')

    state.hasGroup = true
    welcome.active = true
    harness.socketHandlers.get('mls.welcome_ready')()
    assert.equal(await waitFor(() => harness.chat.roomStatusNow(roomId) === 'ready'), true,
      'late Welcome clears the pending status')
    stop()
  } finally {
    controller.abort()
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('owner reconciliation repairs missing devices including the owner at client granularity', async () => {
  const presentClients = new Set(['u-owner:owner-web', 'u-pending:pending-device'])
  const addCalls = []
  const requests = []
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      hasClient: async (_roomId, userId, clientId) => presentClients.has(`${userId}:${clientId}`),
      hasUser: async (_roomId, userId) =>
        [...presentClients].some((key) => key.startsWith(`${userId}:`)),
      decryptMessage: async () => ({ plaintext: '' }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    },
    mlsSync: {
      addMember: async ({ roomId, targetUserId }) => {
        addCalls.push({ roomId, targetUserId })
        if (targetUserId === 'u-owner') presentClients.add('u-owner:owner-phone')
        if (targetUserId === 'u-redmi') {
          presentClients.add('u-redmi:redmi-web')
          presentClients.add('u-redmi:redmi-phone')
        }
        return { roomId, targetUserId }
      },
      processPendingAdds: async () => ({ processed: 0, added: 0, targets: [] })
    }
  })
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  globalThis.fetch = async (url) => {
    const path = String(url)
    requests.push(path)
    if (path === '/api/v1/rooms/room-repair') {
      return { ok: true, status: 200, json: async () => ({ id: 'room-repair', current_user_role: 'owner' }) }
    }
    if (path === '/api/v1/rooms/room-repair/mls/clients') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          clients: [
            { user_id: 'u-owner', client_id: 'owner-web' },
            { user_id: 'u-owner', client_id: 'owner-phone' },
            { user_id: 'u-redmi', client_id: 'redmi-web' },
            { user_id: 'u-redmi', client_id: 'redmi-phone' },
            { user_id: 'u-pending', client_id: 'pending-device' },
            { user_id: 'u-pending', client_id: 'pending-missing' }
          ]
        })
      }
    }
    if (path.endsWith('/pending-adds')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pending_adds: [{
            id: 'pa-1',
            target_user_id: 'u-pending',
            target_bot_id: null,
            target_client_id: 'pending-missing',
            key_package_id: 'kp-1',
            cipher_suite: 1,
            key_package_data: 'AA=='
          }]
        })
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  try {
    const roomId = 'room-repair'
    await addServerRoom(harness.db, roomId)
    await harness.chat.markRoomOpened(roomId)
    assert.equal(await waitFor(() => addCalls.length === 2), true,
      'missing devices are repaired')
    assert.deepEqual(addCalls, [
      { roomId, targetUserId: 'u-owner' },
      { roomId, targetUserId: 'u-redmi' }
    ])
    assert.equal(addCalls.some((call) => call.targetUserId === 'u-pending'), false,
      'a device with an active pending add is not claimed twice')
    assert.ok(requests.includes('/api/v1/rooms/room-repair/mls/clients'))
    assert.equal(requests.some((path) => path.includes('/members')), false,
      'owner reconciliation compares /mls/clients instead of the member list')

    await harness.chat.markRoomOpened(roomId)
    await flush()
    assert.equal(addCalls.length, 2, 'already-present devices are not added again')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})


test('a missing local MLS group requests device self-repair with a cooldown and Retry forces it', async () => {
  const state = { hasGroup: false }
  const selfRepairCalls = []
  const keyPackageCalls = []
  let welcomePolled = false
  const harness = await createHarness({
    mls: {
      hasGroup: () => state.hasGroup,
      decryptMessage: async () => ({ plaintext: '' }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    },
    mlsSync: {
      ensureKeyPackages: async (opts) => { keyPackageCalls.push(opts) },
      pollWelcomes: async () => {
        welcomePolled = true
        return []
      },
      restoreRoomGroup: async () => state.hasGroup,
      processPendingAdds: async () => ({ processed: 0, added: 0, targets: [] }),
      processPendingRemoves: async () => ({ processed: 0, targets: [] })
    }
  })
  const originalFetch = globalThis.fetch
  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (key === 'atoll_client_id' ? 'client-self-repair-123456' : null),
    setItem: () => {}
  }
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === '/api/v1/rooms/room-self-repair/mls/self-repair' && init.method === 'POST') {
      selfRepairCalls.push(JSON.parse(init.body))
      return { ok: true, status: 200, json: async () => ({ created: true }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  setSessionToken('token')
  try {
    const roomId = 'room-self-repair'
    await addServerRoom(harness.db, roomId)
    assert.equal(await harness.chat.roomStatus(roomId), 'pending')
    assert.equal(selfRepairCalls.length, 1)
    assert.deepEqual(selfRepairCalls[0], { client_id: 'client-self-repair-123456' })
    assert.ok(keyPackageCalls.some((call) => call.clientId === 'client-self-repair-123456'))

    await harness.chat.roomStatus(roomId)
    assert.equal(selfRepairCalls.length, 1, 'repeated checks within the cooldown do not re-request')

    assert.equal(await harness.chat.retryRoom(roomId), 'pending')
    assert.equal(selfRepairCalls.length, 2, 'Retry forces an immediate repair request')
    assert.equal(welcomePolled, true)
    assert.equal(harness.chat.roomStatusNow(roomId), 'pending')

    state.hasGroup = true
    assert.equal(await harness.chat.roomStatus(roomId), 'ready')
    assert.equal(harness.chat.roomStatusNow(roomId), 'ready')
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
    setSessionToken(null)
    await harness.close()
  }
})

test('explicit Retry requests exact-client repair when a group exists but a message stays locked', async () => {
  const selfRepairCalls = []
  const harness = await createHarness({
    mls: {
      hasGroup: () => true,
      decryptMessage: async () => { throw new Error('epoch mismatch') },
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    },
    mlsSync: {
      ensureKeyPackages: async () => {},
      pollWelcomes: async () => [],
      restoreRoomGroup: async () => true,
      processPendingAdds: async () => ({ processed: 0, added: 0, targets: [] }),
      processPendingRemoves: async () => ({ processed: 0, targets: [] })
    }
  })
  const originalFetch = globalThis.fetch
  const originalLocalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (key === 'atoll_client_id' ? 'client-exact-repair-1234' : null),
    setItem: () => {}
  }
  setSessionToken('token')
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url)
    if (path.endsWith('/mls/self-repair') && init.method === 'POST') {
      selfRepairCalls.push(JSON.parse(init.body))
      return { ok: true, status: 200, json: async () => ({ created: true }) }
    }
    if (path.endsWith('/pending-adds')) return { ok: true, status: 200, json: async () => ({ pending_adds: [] }) }
    if (path.endsWith('/pending-removes')) return { ok: true, status: 200, json: async () => ({ removes: [] }) }
    if (path === '/api/v1/rooms/room-exact-repair') {
      return { ok: true, status: 200, json: async () => ({ id: 'room-exact-repair', current_user_role: 'member' }) }
    }
    if (path.includes('/messages')) {
      if (init.method === 'POST') return { ok: true, status: 201, json: async () => ({}) }
      return { ok: true, status: 200, json: async () => ({ messages: [], has_more: false }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  try {
    const roomId = 'room-exact-repair'
    await addServerRoom(harness.db, roomId)
    await harness.db.repos.messages.upsert({
      message_id: 'm-stuck',
      room_id: roomId,
      sender_id: 'u-other',
      sender_type: 'user',
      epoch: 1,
      seq: 1,
      content_type: 'application',
      ciphertext: Buffer.from('BAD'),
      plaintext: null,
      created_at: 2000,
      send_state: 'sent'
    })
    await harness.chat.roomStatus(roomId)
    assert.equal(harness.chat.messageStatus('m-stuck'), 'pending')
    await harness.chat.retryRoom(roomId)
    assert.equal(selfRepairCalls.length, 1)
    assert.deepEqual(selfRepairCalls[0], { client_id: 'client-exact-repair-1234' })
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
    setSessionToken(null)
    await harness.close()
  }
})

test('createRoom sends the current device client id so other devices are queued', async () => {
  const harness = await createHarness({
    mls: {
      hasGroup: () => false,
      decryptMessage: async () => ({ plaintext: '' }),
      encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: 1 })
    }
  })
  const originalFetch = globalThis.fetch
  const originalLocalStorage = globalThis.localStorage
  const bodies = []
  globalThis.localStorage = {
    getItem: (key) => (key === 'atoll_client_id' ? 'client-create-room-1234' : null),
    setItem: () => {}
  }
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === '/api/v1/rooms' && init.method === 'POST') {
      bodies.push(JSON.parse(init.body))
      return { ok: true, status: 201, json: async () => ({ id: 'room-created' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  setSessionToken('token')
  try {
    const room = await harness.chat.createRoom('Own Devices')
    assert.equal(room.id, 'room-created')
    assert.deepEqual(bodies, [{ name: 'Own Devices', client_id: 'client-create-room-1234' }])
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
    setSessionToken(null)
    await harness.close()
  }
})

const b64url = (text) => Buffer.from(text).toString('base64url')

const createControlEngine = (initialEpoch = 0) => {
  const state = {
    epoch: initialEpoch,
    commits: 0,
    decryptCalls: []
  }
  const mls = {
    hasGroup: () => true,
    hasUser: async () => true,
    getEpoch: async () => state.epoch,
    decryptMessage: async (_roomId, wire) => {
      const text = new TextDecoder().decode(wire)
      state.decryptCalls.push(text)
      if (text === `COMMIT:${state.epoch}`) {
        state.epoch += 1
        state.commits += 1
        return { kind: 'newState', plaintext: null, epoch: state.epoch }
      }
      if (text.startsWith('APP:')) {
        const epoch = Number(text.slice(4))
        if (epoch !== state.epoch) throw new Error(`epoch mismatch ${epoch} != ${state.epoch}`)
        return { kind: 'applicationMessage', plaintext: `decoded ${text}`, epoch: state.epoch }
      }
      throw new Error(`unexpected wire ${text}`)
    },
    encryptMessage: async () => ({ ciphertext: new Uint8Array(), epoch: state.epoch })
  }
  return { state, mls }
}

test('history applies MLS commits chronologically and records processed control events', async () => {
  const { state, mls } = createControlEngine(0)
  const harness = await createHarness({
    mls,
    mlsSync: { persistRoomGroup: async () => {} }
  })
  const originalFetch = globalThis.fetch
  const requests = []
  setSessionToken('token')
  const roomId = 'room-control-history'
  try {
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    globalThis.fetch = async (url) => {
      requests.push(String(url))
      if (String(url).includes('/messages')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            messages: [
              {
                id: 'm-app-after',
                room_id: roomId,
                sender_id: 'u-other',
                content_type: 'application',
                epoch: 1,
                seq: 1,
                ciphertext: b64url('APP:1'),
                created_at: new Date(3000).toISOString()
              },
              {
                id: 'm-commit-0',
                room_id: roomId,
                sender_id: 'u-other',
                content_type: 'commit',
                epoch: 0,
                seq: 0,
                ciphertext: b64url('COMMIT:0'),
                created_at: new Date(2000).toISOString()
              }
            ],
            has_more: false
          })
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    const list = await harness.chat.listMessages(roomId)
    assert.equal(state.commits, 1)
    assert.equal(state.epoch, 1)
    assert.deepEqual(state.decryptCalls, ['COMMIT:0', 'APP:1'])
    assert.equal(list.length, 1)
    assert.equal(list[0].plaintext, 'decoded APP:1')
    const processed = await harness.db.repos.processedEvents.get(`mls-control:u-me:${roomId}:m-commit-0`)
    assert.ok(processed, 'control event marked processed')

    // A second pass does not re-apply the same commit.
    const listAgain = await harness.chat.listMessages(roomId)
    assert.equal(state.commits, 1)
    assert.equal(listAgain.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('realtime commits advance the group and opens buffered application messages', async () => {
  const { state, mls } = createControlEngine(0)
  const harness = await createHarness({
    mls,
    mlsSync: { persistRoomGroup: async () => {} }
  })
  try {
    const roomId = 'room-control-realtime'
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    const controller = new AbortController()
    harness.chat.startRealtime(controller.signal)
    const onMessage = harness.socketHandlers.get('message.new')

    await onMessage({
      room_id: roomId,
      message_id: 'm-rt-app',
      sender_id: 'u-other',
      content_type: 'application',
      epoch: 1,
      seq: 1,
      ciphertext: b64url('APP:1'),
      created_at: new Date(2000).toISOString()
    })
    assert.equal(state.epoch, 0, 'application waits for the commit')
    const pending = await harness.db.repos.messages.get('m-rt-app')
    assert.equal(pending.decrypt_state, 'pending')

    await onMessage({
      room_id: roomId,
      message_id: 'm-rt-commit',
      sender_id: 'u-other',
      content_type: 'commit',
      epoch: 0,
      seq: 0,
      ciphertext: b64url('COMMIT:0'),
      created_at: new Date(1500).toISOString()
    })
    assert.equal(state.epoch, 1)
    const processed = await harness.db.repos.processedEvents.get(`mls-control:u-me:${roomId}:m-rt-commit`)
    assert.ok(processed)
    const opened = await harness.db.repos.messages.get('m-rt-app')
    assert.equal(opened.plaintext, 'decoded APP:1')
    assert.equal(opened.decrypt_state, null)
    controller.abort()
  } finally {
    await harness.close()
  }
})

test('MLS catch-up repairs a commit stored with the post-commit epoch', async () => {
  const { state, mls } = createControlEngine(1)
  const harness = await createHarness({
    mls,
    mlsSync: {
      persistRoomGroup: async () => {},
      pollWelcomes: async () => []
    }
  })
  const originalFetch = globalThis.fetch
  const messageRequests = []
  setSessionToken('token')
  const roomId = 'room-catch-up-poisoned'
  try {
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    // Simulate a realtime commit event stored under new_epoch (2) instead of
    // the stored commit epoch (1): the local group is still at epoch 1.
    await harness.db.repos.messages.upsert({
      message_id: 'm-poisoned-commit',
      room_id: roomId,
      sender_id: 'u-other',
      sender_type: 'user',
      epoch: 2,
      seq: 0,
      content_type: 'commit',
      ciphertext: Buffer.from('COMMIT:1'),
      plaintext: null,
      created_at: 2000,
      send_state: 'sent'
    })
    globalThis.fetch = async (url) => {
      const path = String(url)
      if (path.includes('/messages')) {
        messageRequests.push(path)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            messages: [{
              id: 'm-poisoned-commit',
              room_id: roomId,
              sender_id: 'u-other',
              content_type: 'commit',
              epoch: 1,
              seq: 0,
              ciphertext: b64url('COMMIT:1'),
              created_at: new Date(2000).toISOString()
            }],
            has_more: false
          })
        }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    const controller = new AbortController()
    const stop = harness.chat.startRealtime(controller.signal)
    assert.equal(await waitFor(() => state.epoch === 2), true)
    assert.ok(messageRequests.some((url) => url.includes('since_epoch=0') && url.includes('since_seq=0')))
    const repaired = await harness.db.repos.messages.get('m-poisoned-commit')
    assert.equal(repaired.epoch, 1)
    assert.equal(state.commits, 1)
    const processed = await harness.db.repos.processedEvents.get(`mls-control:u-me:${roomId}:m-poisoned-commit`)
    assert.ok(processed, 'repaired commit marked processed')
    stop()
    controller.abort()
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})

test('MLS catch-up re-includes the current epoch from seq 0 on boot, foreground, and reconnect', async () => {
  const { state, mls } = createControlEngine(1)
  const lifecycleHandlers = { foreground: [] }
  const lifecycle = {
    isForeground: () => true,
    onForeground: (cb) => { lifecycleHandlers.foreground.push(cb); return () => {} },
    onBackground: () => () => {}
  }
  // Make the catch-up fetch return a commit at (current_epoch=1, seq=0).
  let served = false
  const pollCalls = []
  const harness = await createHarness({
    mls,
    lifecycle,
    mlsSync: {
      persistRoomGroup: async () => {},
      pollWelcomes: async () => {
        pollCalls.push(Date.now())
        return []
      }
    }
  })
  const originalFetch = globalThis.fetch
  const messageRequests = []
  setSessionToken('token')
  const roomId = 'room-catch-up'
  try {
    await addServerRoom(harness.db, roomId, { joinedAt: 1000 })
    globalThis.fetch = async (url) => {
      const path = String(url)
      if (path.includes('/messages')) {
        messageRequests.push(path)
        if (!served) {
          served = true
          return {
            ok: true,
            status: 200,
            json: async () => ({
              messages: [{
                id: 'm-catch-commit',
                room_id: roomId,
                sender_id: 'u-other',
                content_type: 'commit',
                epoch: 1,
                seq: 0,
                ciphertext: b64url('COMMIT:1'),
                created_at: new Date(2000).toISOString()
              }],
              has_more: false
            })
          }
        }
        return { ok: true, status: 200, json: async () => ({ messages: [], has_more: false }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }

    const controller = new AbortController()
    const stop = harness.chat.startRealtime(controller.signal)
    assert.equal(await waitFor(() => state.epoch === 2), true)
    assert.ok(messageRequests.some((url) => url.includes('since_epoch=0') && url.includes('since_seq=0')))

    const beforeForeground = messageRequests.length
    const pollsBeforeForeground = pollCalls.length
    for (const cb of lifecycleHandlers.foreground) cb()
    assert.equal(await waitFor(() => messageRequests.length > beforeForeground), true)
    assert.equal(await waitFor(() => pollCalls.length > pollsBeforeForeground), true,
      'foreground polls pending Welcomes')

    const beforeReconnect = messageRequests.length
    const pollsBeforeReconnect = pollCalls.length
    for (const cb of harness.reconnectHandlers) cb()
    assert.equal(await waitFor(() => messageRequests.length > beforeReconnect), true)
    assert.equal(await waitFor(() => pollCalls.length > pollsBeforeReconnect), true,
      'reconnect polls pending Welcomes')

    stop()
    controller.abort()
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
    await harness.close()
  }
})
