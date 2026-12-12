import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dividerIndexFor } from '../src/lib/chat/divider.js'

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
