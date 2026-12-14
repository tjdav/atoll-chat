import assert from 'node:assert/strict'
import { test } from 'node:test'

import { heartbeatOutcome } from '../src/lib/sessions/heartbeat.js'

test('a successful heartbeat stays connected', () => {
  assert.equal(heartbeatOutcome(204, 0), 'ok')
  assert.equal(heartbeatOutcome(200, 2), 'ok')
})

test('not being a participant disconnects at once', () => {
  for (const status of [403, 404, 409]) {
    assert.equal(heartbeatOutcome(status, 1), 'disconnect')
  }
})

test('transport failures retry up to the limit', () => {
  assert.equal(heartbeatOutcome(null, 1), 'retry')
  assert.equal(heartbeatOutcome(500, 2), 'retry')
  assert.equal(heartbeatOutcome(500, 3), 'disconnect')
  assert.equal(heartbeatOutcome(null, 3, 5), 'retry')
})
