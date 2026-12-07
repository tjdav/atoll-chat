import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compareBytes, computeSafetyNumber, digitsOnly } from '../src/lib/security/safety-numbers.js'

const key = (fill) => new Uint8Array(32).fill(fill)

test('a safety number is 12 groups of 5 digits', async () => {
  const number = await computeSafetyNumber(key(1), key(2))
  const groups = number.split(' ')
  assert.equal(groups.length, 12)
  for (const group of groups) assert.match(group, /^\d{5}$/)
  assert.equal(digitsOnly(number).length, 60)
})

test('the number is symmetric in the two keys', async () => {
  const a = key(3)
  const b = key(200)
  assert.equal(await computeSafetyNumber(a, b), await computeSafetyNumber(b, a))
})

test('the number is deterministic and changes when either key changes', async () => {
  const own = key(4)
  const first = await computeSafetyNumber(key(5), own)
  const again = await computeSafetyNumber(key(5), own)
  const theirs = await computeSafetyNumber(key(6), own)
  const mine = await computeSafetyNumber(key(5), key(7))

  assert.equal(first, again)
  assert.notEqual(first, theirs)
  assert.notEqual(first, mine)
})

test('compareBytes orders lexicographically', () => {
  assert.ok(compareBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3])) < 0)
  assert.ok(compareBytes(new Uint8Array([2]), new Uint8Array([1, 9])) > 0)
  assert.equal(compareBytes(new Uint8Array([1]), new Uint8Array([1])), 0)
  assert.ok(compareBytes(new Uint8Array([1]), new Uint8Array([1, 0])) < 0)
})

test('digitsOnly strips the grouping spaces', async () => {
  const number = await computeSafetyNumber(key(8), key(9))
  assert.equal(digitsOnly(number), number.replaceAll(' ', ''))
})
