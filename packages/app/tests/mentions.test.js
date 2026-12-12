import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  findMentionQuery,
  insertMention,
  isInsideCodeSpan,
  mentionName,
  normalizeMentions
} from '../src/lib/chat/mentions.js'

test('findMentionQuery detects @ at word boundaries and ignores email/code', () => {
  assert.deepEqual(findMentionQuery('Hello @Al', 9), { start: 6, end: 9, query: 'Al' })
  assert.deepEqual(findMentionQuery('@', 1), { start: 0, end: 1, query: '' })
  assert.equal(findMentionQuery('foo@bar', 7), null)
  assert.equal(findMentionQuery('`@code`', 7), null)
  assert.equal(findMentionQuery('`x` @ok', 8)?.query, 'ok')
  assert.equal(findMentionQuery('@no\nmore', 7), null)
  // Whitespace ends the name being typed.
  assert.equal(findMentionQuery('@Alex hello', 11), null)
  assert.equal(isInsideCodeSpan('`a`', 2), true)
  assert.equal(isInsideCodeSpan('`a` b', 5), false)
})

test('insertMention replaces the partial token and returns its span', () => {
  const result = insertMention('Hello @Al there', { start: 6, end: 9, displayName: 'Alex' })
  assert.equal(result.text, 'Hello @Alex  there')
  assert.equal(result.offset, 6)
  assert.equal(result.length, 5)
  assert.equal(result.cursor, 12)
})

test('normalizeMentions keeps only valid non-overlapping spans', () => {
  const text = 'Hey @Alex and @Sam'
  assert.deepEqual(normalizeMentions(text, [
    { user_id: 'u-sam', offset: 14, length: 4 },
    { user_id: 'u-alex', offset: 4, length: 5 },
    { user_id: 'u-bad', offset: 5, length: 5 },
    { user_id: 'u-out', offset: 40, length: 4 },
    { user_id: 'u-overlap', offset: 6, length: 3 },
    { user_id: 'u-alex', offset: 4, length: 5 }
  ]), [
    { user_id: 'u-alex', offset: 4, length: 5 },
    { user_id: 'u-sam', offset: 14, length: 4 }
  ])
})

test('mentionName returns the @name covered by a span', () => {
  assert.equal(mentionName('Hey @Alex!', { offset: 4, length: 5 }), 'Alex')
})
