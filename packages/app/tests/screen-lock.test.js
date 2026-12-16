import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shouldLock } from '../src/lib/security/screen-lock.js'

test('screen lock only applies when enabled and past the timeout', () => {
  const timeout = 5 * 60_000
  assert.equal(shouldLock({ enabled: false, timeoutMinutes: 5, backgroundedForMs: timeout }), false)
  assert.equal(shouldLock({ enabled: true, timeoutMinutes: 5, backgroundedForMs: timeout - 1 }), false)
  assert.equal(shouldLock({ enabled: true, timeoutMinutes: 5, backgroundedForMs: timeout }), true)
  // Missing or nonsensical values fall back to the 5 minute default.
  assert.equal(shouldLock({ enabled: true, backgroundedForMs: 4 * 60_000 }), false)
  assert.equal(shouldLock({ enabled: true, backgroundedForMs: 5 * 60_000 }), true)
  assert.equal(shouldLock({ enabled: true, timeoutMinutes: 'nope', backgroundedForMs: 5 * 60_000 }), true)
  // A zero timeout locks on any return.
  assert.equal(shouldLock({ enabled: true, timeoutMinutes: 0, backgroundedForMs: 0 }), true)
})
