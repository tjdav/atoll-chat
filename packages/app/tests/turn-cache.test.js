import assert from 'node:assert/strict'
import { test } from 'node:test'

import { turnCacheValid } from '../src/lib/calls/turn-cache.js'

test('TURN credentials are reused until 90% of their TTL', () => {
  const cached = { ttl: 600, fetchedAt: 1_000 }
  assert.equal(turnCacheValid(cached, 1_000), true)
  // 89% elapsed: still valid.
  assert.equal(turnCacheValid(cached, 1_000 + 534_000), true)
  // 90% elapsed: refresh.
  assert.equal(turnCacheValid(cached, 1_000 + 540_000), false)
  assert.equal(turnCacheValid(cached, 1_000 + 600_000), false)
})

test('missing or malformed credentials are never valid', () => {
  assert.equal(turnCacheValid(null), false)
  assert.equal(turnCacheValid({}), false)
  assert.equal(turnCacheValid({ ttl: 0, fetchedAt: 1 }), false)
  assert.equal(turnCacheValid({ ttl: 60 }), false)
})
