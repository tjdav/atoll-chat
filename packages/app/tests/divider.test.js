import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dividerIndexFor, dividerWindowPosition } from '../src/lib/chat/divider.js'

const messages = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }]

test('the divider sits after the last read message', () => {
  assert.equal(dividerIndexFor(messages, 'm1'), 1)
  assert.equal(dividerIndexFor(messages, 'm2'), 2)
})

test('nothing unread means no divider', () => {
  assert.equal(dividerIndexFor(messages, 'm3'), -1)
  assert.equal(dividerIndexFor([], 'm1'), -1)
})

test('without read state everything is unread', () => {
  assert.equal(dividerIndexFor(messages, null), 0)
})

test('an unknown last-read id hides the divider rather than guessing', () => {
  assert.equal(dividerIndexFor(messages, 'deleted-message'), -1)
})

test('a divider older than the window sits at the top of the window', () => {
  // 60 messages, newest 50 rendered (window starts at index 10).
  assert.deepEqual(dividerWindowPosition(5, 60, 50), { index: null, atTop: true })
  assert.deepEqual(dividerWindowPosition(10, 60, 50), { index: 0, atTop: false })
  assert.deepEqual(dividerWindowPosition(35, 60, 50), { index: 25, atTop: false })
  // Everything fits, and no divider means no marker.
  assert.deepEqual(dividerWindowPosition(3, 10, 10), { index: 3, atTop: false })
  assert.deepEqual(dividerWindowPosition(-1, 60, 50), { index: null, atTop: false })
})
