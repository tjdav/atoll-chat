import assert from 'node:assert/strict'
import { test } from 'node:test'

import outboxPlugin from '../src/plugins/outbox-plugin.js'

const createContext = (rows = new Map()) => {
  const repo = {
    all: async () => [...rows.values()],
    upsert: async (row) => { rows.set(row.outbox_id, row) },
    remove: async (key) => { rows.delete(key) },
    clear: async () => rows.clear()
  }
  return {
    rows,
    instanceContext: {
      auth: { session: () => ({ user_id: 'u1' }) },
      storage: { openSqlite: async () => ({ repos: { outbox: repo } }) }
    }
  }
}

test('enqueue persists entries and flush removes delivered ones', async () => {
  const { rows, instanceContext } = createContext()
  const outbox = (await outboxPlugin.client.context({}))(instanceContext)

  outbox.enqueue({ id: 'o1', roomId: 'r1', text: 'first' })
  outbox.enqueue({ id: 'o2', roomId: 'r1', text: 'second' })
  assert.equal(outbox.pending(), 2)

  await outbox.ready()
  await outbox.settled()
  assert.deepEqual([...rows.keys()].sort(), ['o1', 'o2'])

  const result = await outbox.flush(async (entry) => {
    if (entry.id === 'o2') throw new Error('offline')
  })

  assert.deepEqual(result, { sent: 1, failed: 1, skipped: 0 })
  assert.equal(outbox.pending(), 1)
  assert.equal(outbox.list()[0].id, 'o2')
  assert.equal(outbox.list()[0].retryCount, 1)
  assert.equal(outbox.list()[0].sendState, 'failed')
  assert.deepEqual([...rows.keys()], ['o2'])
  assert.equal(rows.get('o2').attempt_count, 1)
})

test('queued entries are restored on a fresh session', async () => {
  const { rows, instanceContext } = createContext()
  rows.set('old', {
    outbox_id: 'old',
    room_id: 'r1',
    payload: JSON.stringify({ id: 'old', roomId: 'r1', text: 'persisted', queuedAt: 1 }),
    attempt_count: 0,
    last_attempt_at: null,
    created_at: 1
  })

  const outbox = (await outboxPlugin.client.context({}))(instanceContext)
  await outbox.ready()
  assert.deepEqual(outbox.list().map((entry) => entry.id), ['old'])

  const sent = []
  await outbox.flush(async (entry) => sent.push(entry.id))
  assert.deepEqual(sent, ['old'])
  assert.equal(rows.size, 0)
})

test('drain empties the queue and the persisted rows', async () => {
  const { rows, instanceContext } = createContext()
  const outbox = (await outboxPlugin.client.context({}))(instanceContext)
  outbox.enqueue({ id: 'o1', roomId: 'r1' })
  await outbox.ready()
  await outbox.settled()

  assert.deepEqual(outbox.drain().map((entry) => entry.id), ['o1'])
  await outbox.settled()
  assert.equal(outbox.pending(), 0)
  assert.equal(rows.size, 0)
})

test('a failed entry blocks later entries of the same room but not other rooms', async () => {
  const { instanceContext } = createContext()
  const outbox = (await outboxPlugin.client.context({}))(instanceContext)

  outbox.enqueue({ id: 'a1', roomId: 'r1' })
  outbox.enqueue({ id: 'a2', roomId: 'r1' })
  outbox.enqueue({ id: 'b1', roomId: 'r2' })

  const attempted = []
  const result = await outbox.flush(async (entry) => {
    attempted.push(entry.id)
    if (entry.id === 'a1') throw new Error('offline')
  })

  assert.deepEqual(attempted, ['a1', 'b1'])
  assert.deepEqual(result, { sent: 1, failed: 1, skipped: 1 })
  assert.deepEqual(outbox.list().map((entry) => entry.id), ['a1', 'a2'])
})

test('entries stop after five attempts and can be retried or discarded', async () => {
  const { rows, instanceContext } = createContext()
  const outbox = (await outboxPlugin.client.context({}))(instanceContext)

  outbox.enqueue({ id: 'x', roomId: 'r1' })
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await outbox.flush(async () => { throw new Error('offline') })
  }
  assert.equal(outbox.list()[0].retryCount, 5)

  const attempted = []
  const capped = await outbox.flush(async (entry) => attempted.push(entry.id))
  assert.deepEqual(attempted, [])
  assert.equal(capped.skipped, 1)

  assert.equal(outbox.retry('x'), true)
  assert.equal(outbox.list()[0].retryCount, 0)
  await outbox.flush(async (entry) => attempted.push(entry.id))
  assert.deepEqual(attempted, ['x'])
  assert.equal(outbox.pending(), 0)

  outbox.enqueue({ id: 'y', roomId: 'r1' })
  await outbox.ready()
  await outbox.settled()
  assert.equal(outbox.discard('y'), true)
  await outbox.settled()
  assert.equal(outbox.pending(), 0)
  assert.equal(rows.has('y'), false)
})
