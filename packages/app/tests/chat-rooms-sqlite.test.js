import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'

const createContext = () => {
  const rows = new Map()
  const rooms = {
    all: async () => [...rows.values()],
    get: async (key) => rows.get(key) ?? null,
    upsert: async (room) => {
      rows.set(room.room_id, {
        avatar_file_id: null,
        metadata_blob: null,
        metadata_version: 1,
        left_at: null,
        requires_rejoin: 0,
        ...room
      })
    },
    remove: async (key) => { rows.delete(key) }
  }
  return {
    rows,
    instanceContext: {
      auth: { session: () => ({ user_id: 'u1' }) },
      storage: { openSqlite: async () => ({ repos: { rooms } }) }
    }
  }
}

const withFetch = async (rooms, run) => {
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: () => 'token' }
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ rooms }) })
  try {
    await run()
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage
  }
}

test('listRooms caches remote rooms in SQLite', async () => {
  const { rows, instanceContext } = createContext()
  await withFetch([{ id: 'r1', name: 'Design' }, { id: 'r2', name: 'Engineering' }], async () => {
    const chat = (await chatPlugin.client.context({}))(instanceContext)
    const rooms = await chat.listRooms()
    assert.deepEqual(
      rooms.map((room) => [room.id, room.name]).sort(),
      [['r1', 'Design'], ['r2', 'Engineering']]
    )
    assert.deepEqual([...rows.keys()].sort(), ['r1', 'r2'])
    assert.equal(rows.get('r1').name, 'Design')
  })
})

test('listRooms keeps a locally stored name when the server omits it', async () => {
  const { rows, instanceContext } = createContext()
  rows.set('r1', { room_id: 'r1', name: 'Local name', created_at: 5, updated_at: 5 })
  await withFetch([{ id: 'r1' }], async () => {
    const chat = (await chatPlugin.client.context({}))(instanceContext)
    const rooms = await chat.listRooms()
    assert.equal(rooms[0].name, 'Local name')
  })
})

test('createRoom persists through the repository', async () => {
  const { rows, instanceContext } = createContext()
  const chat = (await chatPlugin.client.context({}))(instanceContext)
  const room = await chat.createRoom('Ops')
  assert.equal(room.name, 'Ops')
  assert.equal(rows.get(room.id).name, 'Ops')
})
