import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import authPlugin from '../src/plugins/auth-plugin.js'
import chatPlugin from '../src/plugins/chat-plugin.js'
import { decryptJson } from '../src/lib/crypto/rmk.js'
import { decryptRoomMetadata } from '../src/lib/crypto/rmk.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'

const exportKey = crypto.getRandomValues(new Uint8Array(64))
const exportKeyB64 = Buffer.from(exportKey).toString('base64url')

const createContext = async ({ userId = 'u1', displayName = undefined } = {}) => {
  const rooms = new Map()
  const roomSecrets = new Map()
  const users = new Map()
  const nicknames = new Map()
  const roomsRepo = {
    all: async () => [...rooms.values()],
    get: async (key) => rooms.get(key) ?? null,
    upsert: async (room) => {
      rooms.set(room.room_id, {
        avatar_file_id: null,
        metadata_blob: null,
        metadata_version: 1,
        left_at: null,
        requires_rejoin: 0,
        ...rooms.get(room.room_id),
        ...room
      })
    },
    remove: async (key) => { rooms.delete(key) }
  }
  const roomSecretsRepo = {
    all: async () => [...roomSecrets.values()],
    get: async (key) => roomSecrets.get(key) ?? null,
    upsert: async (row) => { roomSecrets.set(row.room_id, row) },
    remove: async (key) => { roomSecrets.delete(key) }
  }
  const usersRepo = {
    all: async () => [...users.values()],
    get: async (key) => users.get(key) ?? null,
    upsert: async (row) => { users.set(row.user_id, { ...(users.get(row.user_id) ?? {}), ...row }) }
  }
  const nicknamesRepo = {
    all: async () => [...nicknames.values()],
    upsert: async (row) => { nicknames.set(`${row.room_id}:${row.user_id}`, row) },
    remove: async (roomId, userId) => { nicknames.delete(`${roomId}:${userId}`) }
  }
  const secureStorage = {
    get: async (key) => (key === 'derived:identity_private_key' ? exportKeyB64 : null)
  }
  const auth = (await authPlugin.client.context(testContext({})))(testContext({ secureStorage }))
  return {
    rooms,
    roomSecrets,
    users,
    nicknames,
    auth,
    instanceContext: {
      auth: {
        ...auth,
        session: () => ({
          user_id: userId,
          ...(displayName !== undefined ? { displayName } : {})
        })
      },
      secureStorage,
      storage: {
        openSqlite: async () => ({
          repos: {
            rooms: roomsRepo,
            roomSecrets: roomSecretsRepo,
            users: usersRepo,
            nicknames: nicknamesRepo,
            roomOrder: { all: async () => [] }
          },
          driver: {
            all: async () => [],
            run: async (sql, params) => {
              if (sql.includes('UPDATE rooms SET metadata_version = ?')) {
                const [version, roomId] = params
                const existing = rooms.get(roomId)
                if (existing) rooms.set(roomId, { ...existing, metadata_version: version })
                return { changes: existing ? 1 : 0 }
              }
              if (sql.includes('UPDATE rooms SET name = ?')) {
                const [name, roomId] = params
                const existing = rooms.get(roomId)
                if (existing) rooms.set(roomId, { ...existing, name })
                return { changes: existing ? 1 : 0 }
              }
              if (sql.includes('UPDATE rooms SET metadata_blob')) {
                const [blob, name, updatedAt, roomId] = params
                const existing = rooms.get(roomId) ?? { room_id: roomId, metadata_version: 1 }
                rooms.set(roomId, {
                  ...existing,
                  metadata_blob: blob,
                  metadata_version: (existing.metadata_version ?? 1) + 1,
                  name: name ?? existing.name ?? null,
                  updated_at: updatedAt
                })
                return { changes: 1 }
              }
              if (!sql.includes('INSERT INTO rooms')) return { changes: 0 }
              const [roomId, name, createdAt, updatedAt] = params
              const existing = rooms.get(roomId)
              const preserveName = Boolean(
                existing?.metadata_blob &&
                sql.includes('WHEN rooms.metadata_blob IS NOT NULL')
              )
              rooms.set(roomId, {
                avatar_file_id: null,
                metadata_blob: null,
                metadata_version: 1,
                left_at: null,
                requires_rejoin: 0,
                ...(existing ?? {}),
                room_id: roomId,
                name: preserveName ? existing.name : (name ?? existing?.name ?? null),
                created_at: createdAt,
                updated_at: Math.max(existing?.updated_at ?? 0, updatedAt)
              })
              return { changes: 1 }
            }
          }
        })
      }
    }
  }
}

const withFetch = async (rooms, run) => {
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ rooms }) })
  try {
    await run()
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
}

test('listRooms caches remote rooms in SQLite', async () => {
  const { rooms, instanceContext } = await createContext()
  await withFetch([{ id: 'r1', name: 'Design' }, { id: 'r2', name: 'Engineering' }], async () => {
    const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
    const list = await chat.listRooms()
    assert.deepEqual(
      list.map((room) => [room.id, room.name]).sort(),
      [['r1', 'Design'], ['r2', 'Engineering']]
    )
    assert.deepEqual([...rooms.keys()].sort(), ['r1', 'r2'])
    assert.equal(rooms.get('r1').name, 'Design')
  })
})

test('listRooms keeps a locally stored name when the server omits it', async () => {
  const { rooms, instanceContext } = await createContext()
  rooms.set('r1', { room_id: 'r1', name: 'Local name', created_at: 5, updated_at: 5 })
  await withFetch([{ id: 'r1' }], async () => {
    const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
    const list = await chat.listRooms()
    assert.equal(list[0].name, 'Local name')
  })
})

test('createRoom stores the RMK encrypted and the metadata encrypted', async () => {
  const { rooms, roomSecrets, auth, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const room = await chat.createRoom('Ops')
  assert.equal(rooms.get(room.id).name, 'Ops')

  const secret = roomSecrets.get(room.id)
  assert.ok(secret, 'RMK stored')
  const sealed = JSON.parse(Buffer.from(secret.rmk_encrypted).toString())
  const rmk = Uint8Array.from(
    Buffer.from(await decryptJson(auth.roomSecretsKey(exportKey), sealed), 'base64url')
  )

  const metadata = await decryptRoomMetadata(
    rmk,
    JSON.parse(Buffer.from(rooms.get(room.id).metadata_blob).toString())
  )
  assert.equal(metadata.name, 'Ops')
  assert.equal(metadata.created_by, 'u1')

  const viaPlugin = await chat.roomMetadata(room.id)
  assert.equal(viaPlugin.name, 'Ops')
})

const copyStorage = (from, to) => {
  for (const [id, row] of from.rooms) to.rooms.set(id, { ...row })
  for (const [id, row] of from.roomSecrets) to.roomSecrets.set(id, { ...row })
}

test('direct room titles are per viewer and survive server sync', async () => {
  const bob = await createContext({ userId: 'bob123' })
  const bobChat = (await chatPlugin.client.context(testContext({})))(testContext(bob.instanceContext))
  const room = await bobChat.createRoom('Alice')
  await bobChat.updateRoomMetadata(room.id, {
    name: 'Alice',
    direct: true,
    name_auto: true,
    member_names: { bob123: 'Bob', alice1: 'Alice' }
  })
  assert.equal(bob.rooms.get(room.id).name, 'Alice')
  assert.equal(await bobChat.cachedRoomName(room.id), 'Alice')
  assert.equal(await bobChat.roomTitle(room.id), 'Alice')

  const alice = await createContext({ userId: 'alice1' })
  copyStorage(bob, alice)
  const aliceChat = (await chatPlugin.client.context(testContext({})))(testContext(alice.instanceContext))
  const cached = await aliceChat.listCachedRooms()
  assert.equal(cached[0].name, 'Bob')
  assert.equal(alice.rooms.get(room.id).name, 'Bob')
  assert.equal(await aliceChat.cachedRoomName(room.id), 'Bob')

  // The server's plaintext placeholder is Bob's peer name ("Alice"); it must
  // not overwrite Alice's resolved title ("Bob").
  await withFetch([{ id: room.id, name: 'Alice' }], async () => {
    const synced = await aliceChat.listRooms()
    assert.equal(synced[0].name, 'Bob')
    assert.equal(alice.rooms.get(room.id).name, 'Bob')
  })
})

test('legacy direct rooms avoid own names and refresh when peer names or nicknames change', async () => {
  const bob = await createContext({ userId: 'bob123' })
  const bobChat = (await chatPlugin.client.context(testContext({})))(testContext(bob.instanceContext))
  const room = await bobChat.createRoom('Alice')
  await bobChat.updateRoomMetadata(room.id, { name: 'Alice', direct: true })

  const alice = await createContext({ userId: 'alice1' })
  copyStorage(bob, alice)
  const aliceChat = (await chatPlugin.client.context(testContext({})))(testContext(alice.instanceContext))
  const legacy = await aliceChat.listCachedRooms()
  assert.equal(legacy[0].name, '@bob123')
  assert.equal(alice.rooms.get(room.id).name, '@bob123')

  assert.equal(await aliceChat.rememberPeerName('bob123', 'Bob'), true)
  assert.equal(alice.rooms.get(room.id).name, 'Bob')
  assert.equal(await aliceChat.cachedRoomName(room.id), 'Bob')

  await aliceChat.setNickname(room.id, 'bob123', 'Bobby')
  assert.equal(alice.rooms.get(room.id).name, 'Bobby')
  await aliceChat.removeNickname(room.id, 'bob123')
  assert.equal(alice.rooms.get(room.id).name, 'Bob')
})

test('auto-named groups stay viewer-relative while custom groups keep shared names', async () => {
  const bob = await createContext({ userId: 'bob123' })
  const bobChat = (await chatPlugin.client.context(testContext({})))(testContext(bob.instanceContext))
  const auto = await bobChat.createRoom('Alice + Carol')
  await bobChat.updateRoomMetadata(auto.id, {
    name: 'Alice + Carol',
    name_auto: true,
    member_names: { bob123: 'Bob', alice1: 'Alice', carol1: 'Carol' }
  })
  const custom = await bobChat.createRoom('Design Team')
  await bobChat.updateRoomMetadata(custom.id, { name: 'Design Team', name_auto: false })

  const alice = await createContext({ userId: 'alice1' })
  copyStorage(bob, alice)
  const aliceChat = (await chatPlugin.client.context(testContext({})))(testContext(alice.instanceContext))
  const rooms = await aliceChat.listCachedRooms()
  const byId = new Map(rooms.map((entry) => [entry.id, entry.name]))
  assert.equal(byId.get(auto.id), 'Bob + Carol')
  assert.equal(byId.get(custom.id), 'Design Team')
})

test('legacy direct titles backfill peer names and repair missing viewer entries', async () => {
  const selfId = 'u-me-123456'
  const peerId = 'peer-grandalf-123456'
  const { rooms, users, instanceContext } = await createContext({
    userId: selfId,
    displayName: 'Thomas'
  })
  const originalFetch = globalThis.fetch
  const calls = []
  let version = 5
  setSessionToken('token')
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    calls.push({ path, options })
    if (path.includes('/members')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          members: [
            { type: 'user', user_id: selfId, role: 'owner' },
            { type: 'user', user_id: peerId, role: 'member' }
          ],
          next_cursor: null
        })
      }
    }
    if (options.method === 'PATCH' && path.startsWith('/api/v1/rooms/')) {
      return { ok: true, status: 200, json: async () => ({ metadata_version: version++ }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  try {
    const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
    const legacy = await chat.createRoom('Grandalf')
    await chat.updateRoomMetadata(legacy.id, { name: 'Grandalf', direct: true })
    const fresh = await chat.createRoom('Thomas')
    await chat.updateRoomMetadata(fresh.id, {
      name: 'Thomas',
      direct: true,
      name_auto: true,
      created_by: peerId,
      member_names: { [selfId]: 'Thomas' }
    })
    rooms.set(legacy.id, { ...rooms.get(legacy.id), server_room: 1 })
    rooms.set(fresh.id, { ...rooms.get(fresh.id), server_room: 1 })
    assert.equal(rooms.get(fresh.id).name, `@${peerId.slice(-6)}`)

    const listed = await chat.listCachedRooms()
    const byId = new Map(listed.map((room) => [room.id, room.name]))
    assert.equal(byId.get(legacy.id), 'Grandalf')
    assert.equal(byId.get(fresh.id), 'Grandalf')
    assert.equal(users.get(peerId)?.display_name, 'Grandalf')
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
})

test('repairRoomNames fills the creator entry into direct-room metadata', async () => {
  const selfId = 'peer-grandalf-123456'
  const { rooms, instanceContext } = await createContext({ userId: selfId, displayName: 'Grandalf' })
  const originalFetch = globalThis.fetch
  const calls = []
  let version = 3
  setSessionToken('token')
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ path: String(url), options })
    if (options.method === 'PATCH') {
      return { ok: true, status: 200, json: async () => ({ metadata_version: version++ }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  try {
    const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
    const room = await chat.createRoom('Thomas')
    await chat.updateRoomMetadata(room.id, {
      name: 'Thomas',
      direct: true,
      name_auto: true,
      created_by: selfId,
      member_names: { 'u-me-123456': 'Thomas' }
    })
    rooms.set(room.id, { ...rooms.get(room.id), server_room: 1 })
    assert.equal(await chat.repairRoomNames(), true)
    const metadata = await chat.roomMetadata(room.id)
    assert.deepEqual(metadata.member_names, {
      'u-me-123456': 'Thomas',
      [selfId]: 'Grandalf'
    })
    assert.ok(calls.some((call) => call.options?.method === 'PATCH'))
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
})

test('findDirectRoomForPeer selects the most recently active direct room', async () => {
  const selfId = 'u-me-123456'
  const peerId = 'peer-grandalf-123456'
  const { rooms, instanceContext } = await createContext({ userId: selfId, displayName: 'Thomas' })
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    if (path.includes('/members')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          members: [
            { type: 'user', user_id: selfId, role: 'owner' },
            { type: 'user', user_id: peerId, role: 'member' }
          ],
          next_cursor: null
        })
      }
    }
    if (options.method === 'PATCH') {
      return { ok: true, status: 200, json: async () => ({ metadata_version: 2 }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  try {
    const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
    const older = await chat.createRoom('Grandalf')
    await chat.updateRoomMetadata(older.id, { name: 'Grandalf', direct: true })
    const newer = await chat.createRoom('Grandalf')
    await chat.updateRoomMetadata(newer.id, { name: 'Grandalf', direct: true })
    const group = await chat.createRoom('Group')
    await chat.updateRoomMetadata(group.id, { name: 'Group', name_auto: false })
    for (const id of [older.id, newer.id, group.id]) {
      rooms.set(id, { ...rooms.get(id), server_room: 1 })
    }
    rooms.set(older.id, { ...rooms.get(older.id), updated_at: 1000 })
    rooms.set(newer.id, { ...rooms.get(newer.id), updated_at: 5000 })
    rooms.set(group.id, { ...rooms.get(group.id), updated_at: 9000 })

    const found = await chat.findDirectRoomForPeer(peerId)
    assert.equal(found?.id, newer.id)
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
})

test('updateRoomMetadata re-encrypts metadata and PATCHes the server', async () => {
  const { rooms, instanceContext } = await createContext()
  const calls = []
  const originalFetch = globalThis.fetch
  setSessionToken('token')
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return { ok: true, json: async () => ({ room_id: 'r', metadata_version: 2 }) }
  }
  try {
    const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
    const room = await chat.createRoom('Ops')
    const next = await chat.updateRoomMetadata(room.id, { name: 'Renamed', description: 'daily' })

    assert.equal(next.name, 'Renamed')
    assert.equal(rooms.get(room.id).name, 'Renamed')
    assert.deepEqual(
      { name: (await chat.roomMetadata(room.id)).name, description: (await chat.roomMetadata(room.id)).description },
      { name: 'Renamed', description: 'daily' }
    )

    const patch = calls.find((call) => call.options?.method === 'PATCH')
    assert.ok(patch, 'server was patched')
    // The server stores the metadata as a base64url blob.
    assert.equal(
      JSON.parse(patch.options.body).metadata,
      Buffer.from(rooms.get(room.id).metadata_blob).toString('base64url')
    )
  } finally {
    globalThis.fetch = originalFetch
    setSessionToken(null)
  }
})
