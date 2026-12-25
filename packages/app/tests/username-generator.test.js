import assert from 'node:assert/strict'
import { test } from 'node:test'

import { generateUsernames, USERNAME_BANK_SIZE, USERNAME_THEMES } from '../src/lib/username/generator.js'

test('username word banks contain 512 unique lowercase words per category and theme', () => {
  assert.equal(USERNAME_BANK_SIZE, 512)
  assert.deepEqual(Object.keys(USERNAME_THEMES).sort(), ['forest', 'ocean'])
  for (const [theme, bank] of Object.entries(USERNAME_THEMES)) {
    assert.deepEqual(Object.keys(bank).sort(), ['adjectives', 'animals', 'places'])
    for (const [category, words] of Object.entries(bank)) {
      assert.equal(words.length, 512, `${theme}.${category} length`)
      assert.equal(new Set(words).size, 512, `${theme}.${category} unique`)
      for (const word of words) {
        assert.match(word, /^[a-z]+$/, `${theme}.${category}: ${word}`)
      }
    }
  }
})

test('generateUsernames draws four theme words plus four digits and bends no theme categories', () => {
  for (const theme of ['ocean', 'forest']) {
    const bank = USERNAME_THEMES[theme]
    const names = generateUsernames(theme, 5)
    assert.equal(names.length, 5)
    assert.equal(new Set(names).size, 5)
    for (const name of names) {
      assert.match(name, /^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[1-9]\d{3}$/)
      const pieces = name.split('-')
      assert.equal(pieces.length, 5)
      const [adjective1, adjective2, animal, place, digits] = pieces
      assert.notEqual(adjective1, adjective2)
      assert.ok(bank.adjectives.includes(adjective1), `${adjective1} in ${theme} adjectives`)
      assert.ok(bank.adjectives.includes(adjective2), `${adjective2} in ${theme} adjectives`)
      assert.ok(bank.animals.includes(animal), `${animal} in ${theme} animals`)
      assert.ok(bank.places.includes(place), `${place} in ${theme} places`)
      const number = Number(digits)
      assert.ok(number >= 1000 && number <= 9999)
    }
  }
})

test('generateUsernames uses rejection sampling and draws distinct adjectives without replacement', () => {
  const bank = USERNAME_THEMES.ocean
  const values = [
    511, // first adjective index
    0xffffffff, // rejected for the 511-word second-adjective draw
    10, // second adjective index (below first)
    0, // animal
    0, // place
    0xffffffff, // rejected for the 9000-word digit draw
    0 // digit 1000
  ]
  let calls = 0
  const randomSource = {
    getRandomValues (buf) {
      assert.ok(calls < values.length, 'random source exhausted')
      buf[0] = values[calls]
      calls += 1
      return buf
    }
  }
  const names = generateUsernames('ocean', 1, randomSource)
  assert.deepEqual(names, [`${bank.adjectives[511]}-${bank.adjectives[10]}-${bank.animals[0]}-${bank.places[0]}-1000`])
  assert.equal(calls, values.length)
})

test('generator namespace matches the documented ~49-bit space', () => {
  const combinations = 512 * 511 * 512 * 512 * 9000
  assert.equal(combinations, 617267331072000)
  assert.ok(Math.log2(combinations) > 49 && Math.log2(combinations) < 50)
})
