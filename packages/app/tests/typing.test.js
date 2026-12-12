import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createTypingEmitter, createTypingTracker } from '../src/lib/chat/typing.js'

test('typing tracker starts, stops and expires users per room', () => {
  let now = 0
  const changes = []
  const tracker = createTypingTracker({
    now: () => now,
    onChange: (roomId, users) => changes.push([roomId, [...users]])
  })

  tracker.start('room-1', 'alice')
  tracker.start('room-1', 'bob')
  tracker.start('room-2', 'carol')
  assert.deepEqual(tracker.list('room-1'), ['alice', 'bob'])
  assert.deepEqual(tracker.list('room-2'), ['carol'])

  now = 4999
  assert.deepEqual(tracker.list('room-1'), ['alice', 'bob'])
  now = 5000
  tracker.prune()
  assert.deepEqual(tracker.list('room-1'), [])
  assert.ok(changes.some(([roomId, users]) => roomId === 'room-1' && users.length === 0))

  tracker.start('room-2', 'carol')
  tracker.stop('room-2', 'carol')
  assert.deepEqual(tracker.list('room-2'), [])
})

test('typing emitter debounces starts and stops after idle', () => {
  let now = 0
  let nextTimer = 1
  const timers = new Map()
  const events = []

  const emitter = createTypingEmitter({
    emit: (roomId, active) => events.push([roomId, active]),
    now: () => now,
    setTimeoutFn: (fn, ms) => {
      const id = nextTimer++
      timers.set(id, { fn, at: now + ms })
      return id
    },
    clearTimeoutFn: (id) => timers.delete(id)
  })

  const advance = (ms) => {
    now += ms
    for (const [id, timer] of [...timers]) {
      if (timer.at > now) continue
      timers.delete(id)
      timer.fn()
    }
  }

  emitter.input('room-1', true)
  assert.deepEqual(events, [['room-1', true]])

  // A second keystroke inside the 4s debounce does not emit another start.
  emitter.input('room-1', true)
  assert.deepEqual(events, [['room-1', true]])

  advance(3000)
  assert.deepEqual(events, [['room-1', true], ['room-1', false]])

  emitter.input('room-1', true)
  emitter.input('room-2', true)
  assert.deepEqual(events.slice(-2), [['room-1', false], ['room-2', true]])

  emitter.stop()
  assert.deepEqual(events.at(-1), ['room-2', false])
})
