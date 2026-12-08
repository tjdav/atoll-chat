import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createReadStateFlusher } from '../src/lib/chat/read-state.js'

const createTimers = () => {
  let nextId = 0
  const scheduled = new Map()
  return {
    timers: {
      setTimeout: (fn, ms) => {
        const id = ++nextId
        scheduled.set(id, { fn, ms })
        return id
      },
      clearTimeout: (id) => { scheduled.delete(id) }
    },
    advance(ms) {
      for (const [id, entry] of [...scheduled]) {
        if (entry.ms <= ms) {
          scheduled.delete(id)
          entry.fn()
        }
      }
    },
    scheduled: () => scheduled.size
  }
}

test('read state is debounced per room and sends the latest position', async () => {
  const sent = []
  const clock = createTimers()
  const flusher = createReadStateFlusher({
    send: async (roomId, messageId) => sent.push([roomId, messageId]),
    timers: clock.timers
  })

  flusher.push('r1', 'm1')
  flusher.push('r1', 'm2')
  assert.deepEqual(sent, [])
  assert.equal(clock.scheduled(), 1, 'only the latest timer per room')

  clock.advance(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(sent, [['r1', 'm2']])

  flusher.push('r1', 'm3')
  flusher.push('r2', 'n1')
  await flusher.flushAll()
  assert.deepEqual(sent.slice(1).sort(), [['r1', 'm3'], ['r2', 'n1']])
  assert.deepEqual(flusher.pending(), [])
})

test('flushing a room cancels its timer and is idempotent', async () => {
  const sent = []
  const clock = createTimers()
  const flusher = createReadStateFlusher({
    send: async (roomId, messageId) => sent.push([roomId, messageId]),
    timers: clock.timers
  })

  flusher.push('r1', 'm1')
  assert.equal(await flusher.flush('r1'), true)
  assert.equal(await flusher.flush('r1'), false)
  assert.deepEqual(sent, [['r1', 'm1']])
  assert.equal(clock.scheduled(), 0)
})

test('a failed send does not keep the entry pending', async () => {
  const clock = createTimers()
  const flusher = createReadStateFlusher({
    send: async () => { throw new Error('offline') },
    timers: clock.timers
  })

  flusher.push('r1', 'm1')
  assert.equal(await flusher.flush('r1'), true)
  assert.deepEqual(flusher.pending(), [])
})
