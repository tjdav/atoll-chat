import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dayKey, dayLabel, sameSenderRun, startOfDay, unseenAfter } from '../src/lib/chat/thread-groups.js'

const at = (hours, minutes = 0, day = 13) => new Date(2026, 11, day, hours, minutes).getTime()

test('dayKey uses the local calendar day', () => {
  assert.equal(dayKey(at(0)), dayKey(at(23, 59)))
  assert.notEqual(dayKey(at(23, 59)), dayKey(at(0, 1, 14)))
})

test('sameSenderRun groups same-sender messages under five minutes', () => {
  const first = { kind: 'message', sender: 'u-a', createdAt: at(12, 0) }
  assert.equal(sameSenderRun(first, { kind: 'message', sender: 'u-a', createdAt: at(12, 4) + 59_000 }), true)
  assert.equal(sameSenderRun(first, { kind: 'message', sender: 'u-a', createdAt: at(12, 5) + 1_000 }), false)
  assert.equal(sameSenderRun(first, { kind: 'message', sender: 'u-b', createdAt: at(12, 1) }), false)
  // Day boundaries break a run even within the time window.
  assert.equal(sameSenderRun(
    { kind: 'message', sender: 'u-a', createdAt: at(23, 58) },
    { kind: 'message', sender: 'u-a', createdAt: at(0, 2, 14) }
  ), false)
  // Local messages always break visual runs.
  assert.equal(sameSenderRun(first, { kind: 'local', sender: 'u-a', createdAt: at(12, 1) }), false)
  assert.equal(sameSenderRun(null, first), false)
  assert.equal(sameSenderRun(first, null), false)
})

test('dayLabel returns Today, Yesterday, then a formatted date', () => {
  const now = at(12)
  const formatDate = (date, options) => {
    assert.equal(options.month, 'short')
    return `formatted:${date.getDate()}`
  }
  assert.equal(dayLabel(at(8), { now, todayLabel: 'Today', yesterdayLabel: 'Yesterday', formatDate }), 'Today')
  assert.equal(dayLabel(at(8, 0, 12), { now, todayLabel: 'Today', yesterdayLabel: 'Yesterday', formatDate }), 'Yesterday')
  assert.equal(dayLabel(at(8, 0, 10), { now, todayLabel: 'Today', yesterdayLabel: 'Yesterday', formatDate }), 'formatted:10')
})

test('unseenAfter counts non-own messages after the last rendered id', () => {
  const messages = [
    { id: 'm1', sender: 'u-a' },
    { id: 'm2', sender: 'u-a' },
    { id: 'm3', sender: 'You' },
    { id: 'm4', sender: 'u-b' }
  ]
  assert.equal(unseenAfter(messages, 'm1'), 2)
  assert.equal(unseenAfter(messages, 'm3'), 1)
  assert.equal(unseenAfter(messages, 'm4'), 0)
  // A last id that vanished (deleted/expired) treats the whole page as fresh.
  assert.equal(unseenAfter(messages, 'gone'), 3)
  assert.equal(unseenAfter(messages, null), 0)
  assert.equal(unseenAfter([], 'm1'), 0)
})

test('groupByDay keeps order and splits on local days', async () => {
  const { groupByDay } = await import('../src/lib/chat/thread-groups.js')
  const items = [
    { id: 'c', ts: at(9, 0, 13) },
    { id: 'b', ts: at(18, 0, 12) },
    { id: 'a', ts: at(8, 0, 12) }
  ]
  const groups = groupByDay(items, (item) => item.ts)
  assert.deepEqual(groups.map((group) => group.items.map((item) => item.id)), [['c'], ['b', 'a']])
  assert.equal(groups[0].key, dayKey(at(9, 0, 13)))
  assert.equal(groups[1].timestamp, at(18, 0, 12))
  assert.deepEqual(groupByDay([], () => 0), [])
})

test('startOfDay is a stable per-day grouping key', () => {
  assert.equal(startOfDay(at(0, 1)), startOfDay(at(23, 59)))
  assert.notEqual(startOfDay(at(23, 59)), startOfDay(at(0, 1, 14)))
  assert.equal(new Date(startOfDay(at(15, 30))).getHours(), 0)
})
