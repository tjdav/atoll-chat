import assert from 'node:assert/strict'
import { test } from 'node:test'

import chatPlugin from '../src/plugins/chat-plugin.js'
import syncPlugin from '../src/plugins/sync-plugin.js'

const createTable = (key) => {
  const rows = new Map()
  return {
    rows,
    repo: {
      all: async () => [...rows.values()],
      get: async (id) => rows.get(id) ?? null,
      upsert: async (row) => { rows.set(row[key], row) },
      remove: async (id) => { rows.delete(id) },
      clear: async () => rows.clear()
    }
  }
}

const createChatContext = () => {
  const messages = createTable('message_id')
  const attachments = createTable('attachment_id')
  const sqlite = {
    repos: { messages: messages.repo, attachments: attachments.repo },
    driver: { run: async () => ({ changes: 1 }) }
  }
  return {
    messages,
    attachments,
    instanceContext: {
      auth: { session: () => ({ user_id: 'u1' }) },
      storage: { openSqlite: async () => sqlite }
    }
  }
}

test('sent messages are mirrored into SQLite while legacy stays authoritative', async () => {
  const { messages, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context({}))(instanceContext)

  const sent = await chat.send('r1', 'hello world', { dispatch: false })
  const row = messages.rows.get(sent.id)

  assert.ok(row, 'message row written')
  assert.equal(row.room_id, 'r1')
  assert.equal(row.plaintext, 'hello world')
  assert.equal(row.send_state, 'sending')
  assert.equal(new TextDecoder().decode(row.ciphertext), 'hello world')
  assert.ok(row.created_at > 0)
})

test('uploaded attachments are mirrored into the attachments table', async () => {
  const { attachments, instanceContext } = createChatContext()
  const chat = (await chatPlugin.client.context({}))(instanceContext)

  const file = new File([new Uint8Array(2048)], 'report.txt', { type: 'text/plain' })
  const meta = await chat.uploadAttachment('r1', file)

  const row = attachments.rows.get(meta.id)
  assert.ok(row, 'attachment row written')
  assert.equal(row.room_id, 'r1')
  assert.equal(row.file_name, 'report.txt')
  assert.equal(row.content_type, 'text/plain')
  assert.equal(row.file_size, 2048)
  assert.equal(row.message_id, '')
})

test('sync mirrors server messages and advances the SQLite cursor', async () => {
  const messages = createTable('message_id')
  const rooms = createTable('room_id')
  let cursor = null
  const meta = {
    get: async () => cursor,
    set: async (key, value) => { if (key === 'last_user_seq') cursor = String(value) }
  }
  const legacy = {
    get: async () => null,
    put: async () => {},
    clear: async () => {}
  }

  const instanceContext = {
    auth: { session: () => ({ user_id: 'u1' }) },
    storage: {
      open: () => legacy,
      openSqlite: async () => ({
        meta,
        repos: {
          rooms: { upsert: async (row) => rooms.rows.set(row.room_id, row) },
          messages: messages.repo
        }
      })
    }
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      rooms: [{ id: 'r1', name: 'Design' }],
      messages: [{
        message_id: 'm1',
        room_id: 'r1',
        sender_id: 'u2',
        epoch: 3,
        seq: 7,
        content_type: 'application',
        ciphertext: 'aGVsbG8',
        created_at: '2026-01-02T03:04:05Z'
      }],
      next_seq: 42
    })
  })

  try {
    const sync = (await syncPlugin.client.context({}))(instanceContext)
    await sync.sync()
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(rooms.rows.get('r1').name, 'Design')
  const row = messages.rows.get('m1')
  assert.equal(row.room_id, 'r1')
  assert.equal(row.sender_id, 'u2')
  assert.equal(row.epoch, 3)
  assert.equal(new TextDecoder().decode(row.ciphertext), 'hello')
  assert.equal(row.created_at, Date.parse('2026-01-02T03:04:05Z'))
  assert.equal(cursor, '42')
})
