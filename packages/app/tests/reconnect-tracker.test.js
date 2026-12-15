import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createReconnectTracker } from '../src/lib/socket/reconnect.js'

test('reconnect tracker: the initial connection does not fire onReconnect', () => {
  const tracker = createReconnectTracker()
  let fired = 0
  tracker.onReconnect(() => { fired += 1 })

  tracker.markConnecting()
  assert.equal(tracker.state(), 'connecting')
  tracker.markConnected(true)
  assert.equal(tracker.state(), 'connected')
  assert.equal(fired, 0)
})

test('reconnect tracker: a lost and restored connection fires onReconnect once', () => {
  const tracker = createReconnectTracker()
  let fired = 0
  tracker.onReconnect(() => { fired += 1 })

  tracker.markConnecting()
  tracker.markConnected(true)
  tracker.markDisconnected()
  assert.equal(tracker.state(), 'reconnecting')
  tracker.markConnecting()
  assert.equal(tracker.state(), 'reconnecting')
  tracker.markConnected(false)
  assert.equal(tracker.state(), 'connected')
  assert.equal(fired, 1)
})

test('reconnect tracker: every listener fires and unsubscribe removes one', () => {
  const tracker = createReconnectTracker()
  const calls = []
  const offA = tracker.onReconnect(() => calls.push('a'))
  tracker.onReconnect(() => calls.push('b'))

  tracker.markConnecting()
  tracker.markConnected(true)
  tracker.markDisconnected()
  tracker.markConnecting()
  tracker.markConnected(false)
  assert.deepEqual(calls, ['a', 'b'])

  offA()
  calls.length = 0
  tracker.markDisconnected()
  tracker.markConnecting()
  tracker.markConnected(false)
  assert.deepEqual(calls, ['b'])
})

test('reconnect tracker: maxAttempts ends in disconnected', () => {
  const tracker = createReconnectTracker({ maxAttempts: 2 })
  tracker.markConnecting()
  tracker.markConnected(true)

  tracker.markDisconnected() // first lost connection
  assert.equal(tracker.state(), 'reconnecting')
  tracker.markConnecting()
  tracker.markDisconnected() // second failed attempt reaches the cap
  assert.equal(tracker.state(), 'disconnected')
})

test('reconnect tracker: onStateChange reports each transition', () => {
  const seen = []
  const tracker = createReconnectTracker({ onStateChange: (state) => seen.push(state) })
  tracker.markConnecting()
  tracker.markConnected(true)
  tracker.markDisconnected()
  tracker.markConnecting()
  tracker.markConnected(false)
  assert.deepEqual(seen, ['connecting', 'connected', 'reconnecting', 'connected'])
})
