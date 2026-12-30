import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_REACTION_EMOJIS,
  normalizeRecentReactions,
  quickReactionEmojis,
  rememberRecentReaction
} from '../src/lib/chat/recent-emojis.js'

test('recent reaction emojis normalize, dedupe and cap at six', () => {
  assert.deepEqual(normalizeRecentReactions(null), [])
  assert.deepEqual(
    normalizeRecentReactions(['❤️', ' 👍 ', '❤️', '', '😂', '🎉', '😮', '😢', '🔥']),
    ['❤️', '👍', '😂', '🎉', '😮', '😢']
  )
})

test('rememberRecentReaction moves the chosen emoji to the front', () => {
  assert.deepEqual(
    rememberRecentReaction(['👍', '❤️', '😂'], '😂'),
    ['😂', '👍', '❤️']
  )
  assert.deepEqual(
    rememberRecentReaction(['👍', '❤️', '😂', '🎉', '😮', '😢'], '🔥'),
    ['🔥', '👍', '❤️', '😂', '🎉', '😮']
  )
  assert.deepEqual(rememberRecentReaction(['👍'], ''), ['👍'])
})

test('quickReactionEmojis pads recent history with defaults without duplicates', () => {
  assert.deepEqual(quickReactionEmojis(null), [...DEFAULT_REACTION_EMOJIS])
  assert.deepEqual(quickReactionEmojis(['🔥']), ['🔥', '👍', '❤️', '😂', '🎉', '😮'])
  assert.deepEqual(quickReactionEmojis(['❤️', '😂']), ['❤️', '😂', '👍', '🎉', '😮', '😢'])
})
