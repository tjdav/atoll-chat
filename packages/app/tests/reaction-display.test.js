import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  badgeReactionSummary,
  buildReactionDetails,
  isSelfReactor,
  reactorIdsFor
} from '../src/lib/chat/reaction-display.js'

test('badge summary keeps up to three emoji and reports overflow', () => {
  const reactions = ['👍', '❤️', '🎉', '😄', '👀'].map((emoji, index) => ({
    emoji,
    count: index + 1,
    byMe: false,
    by: ['u1']
  }))
  const summary = badgeReactionSummary(reactions)
  assert.deepEqual(summary.visible.map((rx) => rx.emoji), ['👍', '❤️', '🎉'])
  assert.equal(summary.overflow, 2)
  assert.deepEqual(badgeReactionSummary([]), { visible: [], overflow: 0 })
  assert.equal(badgeReactionSummary(null).overflow, 0)
})

test('reactor ids dedupe multiple devices and put the local user first', () => {
  const reaction = {
    emoji: '👍',
    count: 3,
    byMe: true,
    by: ['u-bob', 'u-self', 'u-bob', 'u-self', 'u-carol']
  }
  assert.deepEqual(reactorIdsFor(reaction, 'u-self'), ['u-self', 'u-bob', 'u-carol'])
  assert.deepEqual(reactorIdsFor(reaction, 'u-other'), ['u-other', 'u-bob', 'u-self', 'u-carol'])
})

test('a byMe reaction with no stored reactor ids still lists the local user', () => {
  const reaction = { emoji: '👍', count: 1, byMe: true, by: [] }
  assert.deepEqual(reactorIdsFor(reaction, 'u-self'), ['u-self'])
  assert.deepEqual(reactorIdsFor(reaction, null), ['You'])
  assert.equal(isSelfReactor('you', null), true)
  assert.equal(isSelfReactor('u-bob', 'u-self'), false)
})

test('reaction details group reactors by emoji with labels and self flag', () => {
  const details = buildReactionDetails([
    { emoji: '👍', count: 2, byMe: true, by: ['u-bob', 'u-self'] },
    { emoji: '❤️', count: 1, byMe: false, by: ['u-bob'] }
  ], {
    selfId: 'u-self',
    labelFor: (id) => (id === 'u-self' ? 'You' : id === 'u-bob' ? 'Bob' : id)
  })
  assert.deepEqual(details, [
    {
      emoji: '👍',
      count: 2,
      byMe: true,
      reactors: [
        { id: 'u-self', name: 'You', isSelf: true },
        { id: 'u-bob', name: 'Bob', isSelf: false }
      ]
    },
    {
      emoji: '❤️',
      count: 1,
      byMe: false,
      reactors: [{ id: 'u-bob', name: 'Bob', isSelf: false }]
    }
  ])
  assert.deepEqual(buildReactionDetails(null), [])
})
