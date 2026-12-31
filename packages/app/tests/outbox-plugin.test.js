import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import outboxPlugin from '../src/plugins/outbox-plugin.js'
import { encodeMessage } from '../src/lib/chat/message-envelope.js'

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

const waitFor = async (condition, timeoutMs = 1000) => {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const createFakeTimers = () => {
  let now = 1_000_000
  let nextId = 1
  const timers = new Map()
  return {
    now: () => now,
    setNow: (value) => { now = value },
    advance: (ms) => {
      now += ms
      for (const [id, task] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (task.at > now) continue
        timers.delete(id)
        task.fn()
      }
    },
    timers: {
      setTimeout: (fn, ms) => {
        const id = nextId++
        timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0) })
        return id
      },
      clearTimeout: (id) => { timers.delete(id) }
    }
  }
}

test('enqueue persists immediately and delivers per-room FIFO', async () => {
  const { rows, instanceContext } = createContext()
  const fake = createFakeTimers()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const sent = []
  const events = []
  outbox.onEvent((event) => events.push(event.type))
  outbox.start({
    process: async (entry) => { sent.push(entry.id) },
    now: fake.now,
    timers: fake.timers
  })

  await outbox.enqueue({ id: 'o1', roomId: 'r1', payload: { text: 'first' }, createdAt: 10 })
  await outbox.enqueue({ id: 'o2', roomId: 'r1', payload: { text: 'second' }, createdAt: 11 })
  await waitFor(() => sent.length === 2)
  assert.deepEqual(sent, ['o1', 'o2'])
  assert.equal(outbox.pending(), 0)
  await outbox.settled()
  assert.equal(rows.size, 0)
  assert.ok(events.includes('queued'))
  assert.ok(events.includes('sent'))
})

test('rooms run in parallel without blocking each other', async () => {
  const { instanceContext } = createContext()
  const fake = createFakeTimers()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  let releaseFirst
  const firstStarted = new Promise((resolve) => { releaseFirst = resolve })
  let blocked = true
  const sent = []
  outbox.start({
    process: async (entry) => {
      sent.push(entry.id)
      if (entry.id === 'a1') {
        releaseFirst()
        while (blocked) await new Promise((resolve) => setTimeout(resolve, 0))
      }
    },
    now: fake.now,
    timers: fake.timers
  })

  await outbox.enqueue({ id: 'a1', roomId: 'r1', payload: {}, createdAt: 1 })
  await firstStarted
  await outbox.enqueue({ id: 'b1', roomId: 'r2', payload: {}, createdAt: 2 })
  await waitFor(() => sent.includes('b1'))
  assert.deepEqual(sent, ['a1', 'b1'])
  blocked = false
  await waitFor(() => outbox.pending() === 0)
})

test('transient failure reconnects with backoff and holds that room FIFO', async () => {
  const { instanceContext } = createContext()
  const fake = createFakeTimers()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const attempts = []
  let failNext = true
  outbox.start({
    process: async (entry) => {
      attempts.push(entry.id)
      if (entry.id === 'a1' && failNext) {
        failNext = false
        const error = new Error('offline')
        error.failureKind = 'transient'
        throw error
      }
    },
    now: fake.now,
    timers: fake.timers
  })

  await outbox.enqueue({ id: 'a1', roomId: 'r1', payload: {}, createdAt: 1 })
  await outbox.enqueue({ id: 'a2', roomId: 'r1', payload: {}, createdAt: 2 })
  await waitFor(() => outbox.get('a1')?.state === 'reconnecting')
  assert.deepEqual(attempts, ['a1'])
  assert.equal(outbox.get('a1').attemptCount, 1)
  assert.equal(outbox.get('a2').state, 'queued')

  fake.advance(2_000)
  await waitFor(() => outbox.pending() === 0)
  assert.deepEqual(attempts, ['a1', 'a1', 'a2'])
})

test('permanent failure passes later messages through and retry appends to the tail', async () => {
  const { instanceContext } = createContext()
  const fake = createFakeTimers()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const attempts = []
  let fail = true
  outbox.start({
    process: async (entry) => {
      attempts.push(entry.id)
      if (entry.id === 'a1' && fail) {
        const error = new Error('bad upload')
        error.failureKind = 'permanent'
        throw error
      }
    },
    now: fake.now,
    timers: fake.timers
  })

  await outbox.enqueue({ id: 'a1', roomId: 'r1', payload: { text: 'one' }, createdAt: 1 })
  await outbox.enqueue({ id: 'a2', roomId: 'r1', payload: { text: 'two' }, createdAt: 2 })
  await waitFor(() => outbox.get('a2') === null)
  assert.equal(outbox.get('a1')?.state, 'failed')
  assert.deepEqual(attempts, ['a1', 'a2'])

  await outbox.enqueue({ id: 'a3', roomId: 'r1', payload: { text: 'three' }, createdAt: 3 })
  await waitFor(() => outbox.get('a3') === null)
  fail = false
  const retried = await outbox.retry('a1')
  assert.equal(retried.id, 'a1')
  assert.ok(retried.queueSeq > 3)
  await waitFor(() => outbox.pending() === 0)
  assert.deepEqual(attempts, ['a1', 'a2', 'a3', 'a1'])
})

test('transient failures stop after five attempts and the room moves on', async () => {
  const { instanceContext } = createContext()
  const fake = createFakeTimers()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const attempts = []
  outbox.start({
    process: async (entry) => {
      attempts.push(entry.id)
      if (entry.id === 'a1') {
        const error = new Error('offline')
        error.failureKind = 'transient'
        throw error
      }
    },
    now: fake.now,
    timers: fake.timers
  })

  await outbox.enqueue({ id: 'a1', roomId: 'r1', payload: {}, createdAt: 1 })
  await outbox.enqueue({ id: 'a2', roomId: 'r1', payload: {}, createdAt: 2 })
  await waitFor(() => outbox.get('a1')?.state === 'reconnecting')
  for (const delay of [2_000, 4_000, 8_000, 16_000]) {
    fake.advance(delay)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  await waitFor(() => outbox.get('a2') === null)
  assert.equal(outbox.get('a1').state, 'failed')
  assert.equal(outbox.get('a1').attemptCount, 5)
  assert.deepEqual(attempts, ['a1', 'a1', 'a1', 'a1', 'a1', 'a2'])
})

test('discard removes an entry and aborts an active process', async () => {
  const { instanceContext } = createContext()
  const fake = createFakeTimers()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  let aborted = false
  outbox.start({
    process: async (entry, hooks) => {
      hooks.signal.addEventListener('abort', () => { aborted = true })
      await new Promise((_, reject) => {
        hooks.signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    },
    now: fake.now,
    timers: fake.timers
  })

  await outbox.enqueue({ id: 'q1', roomId: 'r1', payload: {}, createdAt: 1 })
  await waitFor(() => outbox.pending() === 1)
  const removed = await outbox.discard('q1')
  assert.equal(removed.id, 'q1')
  await waitFor(() => aborted)
  assert.equal(outbox.pending(), 0)
})

test('legacy outbox rows migrate into the descriptor queue', async () => {
  const rows = new Map()
  rows.set('old', {
    outbox_id: 'old',
    room_id: 'r1',
    payload: JSON.stringify({
      id: 'old',
      roomId: 'r1',
      plaintext: encodeMessage('legacy text with https://example.com', {
        mentions: [],
        senderName: 'Alice'
      }),
      sendState: 'failed',
      retryCount: 0,
      queuedAt: 5
    }),
    attempt_count: 0,
    last_attempt_at: null,
    created_at: 5
  })
  const { instanceContext } = createContext(rows)
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  await outbox.ready()
  const [entry] = outbox.list()
  assert.equal(entry.id, 'old')
  assert.equal(entry.payload.text, 'legacy text with https://example.com')
  assert.equal(entry.payload.senderName, 'Alice')
  assert.equal(entry.payload.attachments.length, 0)
  assert.equal(entry.state, 'queued')
  assert.equal(rows.get('old').state, 'queued')
  assert.match(rows.get('old').payload, /"outboundVersion":1/)
})

test('restored entries emit restore events and resume processing', async () => {
  const { rows, instanceContext } = createContext()
  rows.set('saved', {
    outbox_id: 'saved',
    room_id: 'r1',
    payload: JSON.stringify({ outboundVersion: 1, descriptor: { text: 'saved' } }),
    attempt_count: 0,
    last_attempt_at: null,
    queue_seq: 7,
    state: 'queued',
    created_at: 7
  })
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const events = []
  outbox.onEvent((event) => events.push(event))
  const sent = []
  outbox.start({
    process: async (entry) => { sent.push(entry.id) }
  })
  await waitFor(() => sent.includes('saved'))
  assert.ok(events.some((event) => event.type === 'restored' && event.id === 'saved'))
  assert.equal(outbox.pending(), 0)
})

test('backoff grows exponentially and is capped at 30 seconds', async () => {
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext({}))
  assert.equal(outbox.backoffFor(0), 2_000)
  assert.equal(outbox.backoffFor(1), 4_000)
  assert.equal(outbox.backoffFor(2), 8_000)
  assert.equal(outbox.backoffFor(10), 30_000)
})

test('enqueue persists before the upload or send completes', async () => {
  const { rows, instanceContext } = createContext()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let started = false
  outbox.start({
    process: async (entry, hooks) => {
      started = true
      hooks.setPhase('preparing')
      await gate
    }
  })

  await outbox.enqueue({
    id: 'persisted',
    roomId: 'r1',
    payload: {
      text: 'with photo',
      pendingAttachments: [{ key: 'a', name: 'photo.png', mimeType: 'image/png', size: 42 }]
    },
    createdAt: 123
  })
  await waitFor(() => started)
  const row = rows.get('persisted')
  assert.ok(row, 'row written while processing')
  assert.equal(row.queue_seq, 1)
  assert.equal(row.state, 'preparing')
  const parsed = JSON.parse(row.payload)
  assert.equal(parsed.outboundVersion, 1)
  assert.equal(parsed.descriptor.text, 'with photo')
  assert.equal(parsed.descriptor.pendingAttachments[0].name, 'photo.png')
  release()
  await waitFor(() => outbox.pending() === 0)
})

test('restored reconnecting entries keep their remaining backoff', async () => {
  const { rows, instanceContext } = createContext()
  const fake = createFakeTimers()
  const base = fake.now()
  rows.set('retry-me', {
    outbox_id: 'retry-me',
    room_id: 'r1',
    payload: JSON.stringify({ outboundVersion: 1, descriptor: { text: 'later' } }),
    attempt_count: 2,
    last_attempt_at: base,
    queue_seq: 1,
    last_error: 'offline',
    state: 'reconnecting',
    created_at: 1
  })
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const events = []
  const attempts = []
  outbox.onEvent((event) => events.push(event))
  outbox.start({
    process: async (entry) => { attempts.push(entry.id) },
    now: fake.now,
    timers: fake.timers
  })
  await waitFor(() => events.some((event) => event.type === 'restored'))
  assert.equal(outbox.get('retry-me').state, 'reconnecting')
  assert.deepEqual(attempts, [])
  fake.advance(3_000)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(attempts, [])
  fake.advance(1_000)
  await waitFor(() => attempts.includes('retry-me'))
  await waitFor(() => outbox.pending() === 0)
})

test('discard removes queued messages held behind a reconnecting head', async () => {
  const { instanceContext } = createContext()
  const fake = createFakeTimers()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const attempts = []
  let failFirst = true
  outbox.start({
    process: async (entry) => {
      attempts.push(entry.id)
      if (entry.id === 'head' && failFirst) {
        failFirst = false
        const error = new Error('offline')
        error.failureKind = 'transient'
        throw error
      }
    },
    now: fake.now,
    timers: fake.timers
  })

  await outbox.enqueue({ id: 'head', roomId: 'r1', payload: {}, createdAt: 1 })
  await outbox.enqueue({ id: 'middle', roomId: 'r1', payload: {}, createdAt: 2 })
  await waitFor(() => outbox.get('head')?.state === 'reconnecting')
  assert.equal(outbox.get('middle').state, 'queued')
  await outbox.discard('middle')
  await outbox.enqueue({ id: 'tail', roomId: 'r1', payload: {}, createdAt: 3 })
  fake.advance(2_000)
  await waitFor(() => outbox.pending() === 0)
  assert.deepEqual(attempts, ['head', 'head', 'tail'])
})

test('payload updates from a failed attempt are persisted for the retry', async () => {
  const { rows, instanceContext } = createContext()
  const outbox = (await outboxPlugin.client.context(testContext({})))(testContext(instanceContext))
  const seen = []
  let fail = true
  outbox.start({
    process: async (entry, hooks) => {
      seen.push(entry.payload)
      if (fail) {
        fail = false
        hooks.updatePayload({
          ...entry.payload,
          pendingAttachments: [],
          attachments: [{ id: 'att-1', name: 'ready.png' }]
        })
        const error = new Error('upload failed')
        error.failureKind = 'permanent'
        throw error
      }
    }
  })
  await outbox.enqueue({
    id: 'partial',
    roomId: 'r1',
    payload: {
      text: 'photo',
      pendingAttachments: [
        { key: 'a', name: 'ready.png', meta: { id: 'att-1', name: 'ready.png' } },
        { key: 'b', name: 'missing.png' }
      ]
    },
    createdAt: 1
  })
  await waitFor(() => outbox.get('partial')?.state === 'failed')
  const stored = JSON.parse(rows.get('partial').payload)
  assert.equal(stored.descriptor.attachments[0].id, 'att-1')
  assert.equal(stored.descriptor.pendingAttachments.length, 0)
  await outbox.retry('partial')
  await waitFor(() => outbox.pending() === 0)
  assert.deepEqual(seen[1].attachments, [{ id: 'att-1', name: 'ready.png' }])
  assert.deepEqual(seen[1].pendingAttachments, [])
})
