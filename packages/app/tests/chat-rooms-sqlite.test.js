import assert from 'node:assert/strict'
import { test } from 'node:test'

import authPlugin from '../src/plugins/auth-plugin.js'
import chatPlugin from '../src/plugins/chat-plugin.js'
import { decryptJson } from '../src/lib/crypto/rmk.js'
import { decryptRoomMetadata } from '../src/lib/crypto/rmk.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'

const exportKey = crypto.getRandomValues(new Uint8Array(64))
const exportKeyB64 = Buffer.from(exportKey).toString('base64url')

const createContext = async () => {
  const rooms = new Map()
  const roomSecrets = new Map()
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
  const secureStorage = {
    get: async (key) => (key === 'derived:identity_private_key' ? exportKeyB64 : null)
  }
  const auth = (await authPlugin.client.context({}))({ secureStorage })
  return {
    rooms,
    roomSecrets,
    auth,
    instanceContext: {
      auth: { ...auth, session: () => ({ user_id: 'u1' }) },
      secureStorage,
      storage: {
        openSqlite: async () => ({
          repos: { rooms: roomsRepo, roomSecrets: roomSecretsRepo, roomOrder: { all: async () => [] } },
          driver: {
            run: async (sql, params) => {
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
              rooms.set(roomId, {
                avatar_file_id: null,
                metadata_blob: null,
                metadata_version: 1,
                left_at: null,
                requires_rejoin: 0,
                ...(existing ?? {}),
                room_id: roomId,
                name: name ?? existing?.name ?? null,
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
    const chat = (await chatPlugin.client.context({}))(instanceContext)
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
    const chat = (await chatPlugin.client.context({}))(instanceContext)
    const list = await chat.listRooms()
    assert.equal(list[0].name, 'Local name')
  })
})

test('createRoom stores the RMK encrypted and the metadata encrypted', async () => {
  const { rooms, roomSecrets, auth, instanceContext } = await createContext()
  const chat = (await chatPlugin.client.context({}))(instanceContext)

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
    const chat = (await chatPlugin.client.context({}))(instanceContext)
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
