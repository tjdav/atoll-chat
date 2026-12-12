import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  expiresAtFor,
  formatRemaining,
  isExpired,
  partitionExpired
} from '../src/lib/chat/disappearing.js'

test('expiry is computed from the room timer and never for off', () => {
  assert.equal(expiresAtFor(0, 1000), null)
  assert.equal(expiresAtFor(-5, 1000), null)
  assert.equal(expiresAtFor(86400, 1000), 1000 + 86400 * 1000)
})

test('messages expire only after their timestamp', () => {
  assert.equal(isExpired({ expiresAt: 500 }, 499), false)
  assert.equal(isExpired({ expiresAt: 500 }, 500), true)
  assert.equal(isExpired({ expiresAt: null }, 10_000), false)
  assert.equal(isExpired({}, 10_000), false)
})

test('partitionExpired splits rows by their expires_at column', () => {
  const { expired, active } = partitionExpired([
    { message_id: 'old', expires_at: 100 },
    { message_id: 'future', expires_at: 10_000 },
    { message_id: 'none', expires_at: null }
  ], 5000)
  assert.deepEqual(expired.map((row) => row.message_id), ['old'])
  assert.deepEqual(active.map((row) => row.message_id), ['future', 'none'])
  assert.deepEqual(partitionExpired(null, 1), { expired: [], active: [] })
})

test('remaining time is compact', () => {
  assert.equal(formatRemaining(45_000), '45s')
  assert.equal(formatRemaining(12 * 60_000), '12m')
  assert.equal(formatRemaining(23 * 3600_000), '23h')
  assert.equal(formatRemaining(6 * 86400_000), '6d')
  assert.equal(formatRemaining(-1), '0s')
})
