import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'

const createContext = () => {
  const rows = new Map()
  const localMessages = {
    all: async () => [...rows.values()],
    upsert: async (row) => { rows.set(row.id, row) },
    remove: async (key) => { rows.delete(key) },
    clear: async () => rows.clear()
  }
  return {
    rows,
    instanceContext: {
      auth: { session: () => ({ user_id: 'u-chat' }) },
      storage: { openSqlite: async () => ({ repos: { localMessages } }) }
    }
  }
}

test('local messages are stored in the SQLite local_messages table', async () => {
  const { rows, instanceContext } = createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))

  const first = await chat.addLocal('r1', 'hello from extension', 'core.recipes')
  await chat.addLocal('r1', 'second')
  await chat.addLocal('r2', 'other room')

  assert.equal(rows.size, 3)
  const stored = rows.get(first.id)
  assert.equal(stored.room_id, 'r1')
  assert.equal(stored.speaker, 'core.recipes')
  assert.equal(stored.content, 'hello from extension')
  assert.equal(stored.content_type, 'text')

  const roomOne = await chat.listLocal('r1')
  assert.deepEqual(roomOne.map((m) => m.content), ['hello from extension', 'second'])
  assert.equal(roomOne[0].sourceExtId, 'core.recipes')

  await chat.dismissLocal(first.id, 'r1')
  assert.deepEqual((await chat.listLocal('r1')).map((m) => m.content), ['second'])

  await chat.clearLocal('r1')
  assert.deepEqual(await chat.listLocal('r1'), [])
  assert.equal((await chat.listLocal('r2')).length, 1)
})

test('local message notifications identify composer-submitted results', async () => {
  const { instanceContext } = createContext()
  const chat = (await chatPlugin.client.context(testContext({})))(testContext(instanceContext))
  const seen = []
  chat.onLocalChange((roomId, detail) => seen.push({ roomId, detail }))

  const submitted = await chat.addLocal('r1', 'Command output', 'core.chat', { localSend: true })
  await chat.addLocal('r1', 'Extension notice', 'core.recipes')

  assert.deepEqual(seen, [
    { roomId: 'r1', detail: { localSend: true, messageId: submitted.id } },
    { roomId: 'r1', detail: null }
  ])
})
