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
  // Each attempt waits out the previous backoff (now advances by 31s).
  let now = 1_000_000
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await outbox.flush(async () => { throw new Error('offline') }, { now })
    now += 31_000
  }
  assert.equal(outbox.list()[0].retryCount, 5)

  const attempted = []
  const capped = await outbox.flush(async (entry) => attempted.push(entry.id), { now })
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

test('failed entries back off exponentially, capped at 30 seconds', async () => {
  const { instanceContext } = createContext()
  const outbox = (await outboxPlugin.client.context({}))(instanceContext)
  outbox.enqueue({ id: 'b', roomId: 'r1' })

  const start = 1_000_000
  await outbox.flush(async () => { throw new Error('offline') }, { now: start })
  assert.equal(outbox.list()[0].lastAttemptAt, start)
  assert.equal(outbox.backoffFor(outbox.list()[0].retryCount), 4_000)

  // Inside the wait nothing is attempted.
  const attempted = []
  const early = await outbox.flush(async (entry) => attempted.push(entry.id), { now: start + 3_999 })
  assert.deepEqual(attempted, [])
  assert.equal(early.skipped, 1)

  // Once the wait is over the next attempt runs and doubles the backoff.
  await outbox.flush(async () => { throw new Error('offline') }, { now: start + 4_000 })
  assert.equal(outbox.list()[0].retryCount, 2)
  assert.equal(outbox.backoffFor(2), 8_000)

  // `force` bypasses the wait (the manual retry path).
  await outbox.flush(async (entry) => attempted.push(entry.id), { force: true })
  assert.deepEqual(attempted, ['b'])

  assert.equal(outbox.backoffFor(0), 2_000)
  assert.equal(outbox.backoffFor(1), 4_000)
  assert.equal(outbox.backoffFor(10), 30_000)
})

test('auto flush runs on start, enqueue, reconnect and the interval', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { instanceContext } = createContext()
  let reconnect = null
  instanceContext.socket = {
    onReconnect: (callback) => {
      reconnect = callback
      return () => { reconnect = null }
    }
  }
  const outbox = (await outboxPlugin.client.context({}))(instanceContext)
  let fakeNow = 1_000_000
  const sent = []
  let failNext = false
  const send = async (entry) => {
    sent.push(entry.id)
    if (failNext) {
      failNext = false
      throw new Error('offline')
    }
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve))

  // Boot flush of an entry queued before the runner started.
  outbox.enqueue({ id: 'q1', roomId: 'r1' })
  const controller = new AbortController()
  const runner = outbox.startAutoFlush({ send, signal: controller.signal, now: () => fakeNow })
  await runner.kick()
  assert.deepEqual(sent, ['q1'])

  // Enqueue triggers a flush.
  outbox.enqueue({ id: 'q2', roomId: 'r1' })
  await runner.kick()
  assert.deepEqual(sent, ['q1', 'q2'])

  // Reconnect triggers a flush.
  outbox.enqueue({ id: 'q3', roomId: 'r1' })
  reconnect?.()
  await runner.kick()
  assert.deepEqual(sent, ['q1', 'q2', 'q3'])

  // A failure backs off; the 30s interval retries once the wait is over.
  failNext = true
  outbox.enqueue({ id: 'q4', roomId: 'r1' })
  await runner.kick()
  assert.deepEqual(sent, ['q1', 'q2', 'q3', 'q4'])
  assert.equal(outbox.list().at(-1).retryCount, 1)

  fakeNow += 31_000
  t.mock.timers.tick(30_000)
  await tick()
  assert.deepEqual(sent, ['q1', 'q2', 'q3', 'q4', 'q4'])
  assert.equal(outbox.pending(), 0)

  // Aborting stops the timer and the event subscriptions.
  controller.abort()
  assert.equal(reconnect, null)
  outbox.enqueue({ id: 'q5', roomId: 'r1' })
  await tick()
  assert.equal(sent.includes('q5'), false)
})
