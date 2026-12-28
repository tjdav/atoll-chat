import assert from 'node:assert/strict'
import { test } from 'node:test'

import { callTargetInitials, pickCallTargetId } from '../src/lib/calls/call-targets.js'

test('call target initials use the first letters of up to two words', () => {
  assert.equal(callTargetInitials('Alice Morgan'), 'AM')
  assert.equal(callTargetInitials('Design Team'), 'DT')
  assert.equal(callTargetInitials('quiet'), 'QU')
  assert.equal(callTargetInitials(''), '?')
})

test('call target selection keeps a known preferred id or falls back to the first conversation', () => {
  const targets = [{ id: 'r1' }, { id: 'r2' }]
  assert.equal(pickCallTargetId(targets, 'r2'), 'r2')
  assert.equal(pickCallTargetId(targets, 'missing'), 'r1')
  assert.equal(pickCallTargetId(targets, null), 'r1')
  assert.equal(pickCallTargetId([], 'r1'), null)
})
