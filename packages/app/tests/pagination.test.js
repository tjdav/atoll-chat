import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_PAGE_SIZE, windowMessages } from '../src/lib/chat/pagination.js'

const messages = Array.from({ length: 120 }, (_, index) => ({ id: `m${index}` }))

test('only the newest page is visible and older pages are flagged', () => {
  const { visible, hasOlder } = windowMessages(messages, 50)
  assert.equal(visible.length, 50)
  assert.equal(visible.at(-1).id, 'm119')
  assert.equal(visible[0].id, 'm70')
  assert.equal(hasOlder, true)
})

test('everything is visible when it fits, and nothing is flagged', () => {
  const { visible, hasOlder } = windowMessages(messages.slice(0, 10), 50)
  assert.equal(visible.length, 10)
  assert.equal(hasOlder, false)
  assert.deepEqual(windowMessages([], 50), { visible: [], hasOlder: false })
  assert.deepEqual(windowMessages(null), { visible: [], hasOlder: false })
})

test('the page size is bounded', () => {
  assert.equal(DEFAULT_PAGE_SIZE, 50)
  assert.equal(windowMessages(messages, 0).visible.length, DEFAULT_PAGE_SIZE)
  assert.equal(windowMessages(messages, -5).visible.length, DEFAULT_PAGE_SIZE)
  assert.equal(windowMessages(messages, '10').visible.length, 10)
})
