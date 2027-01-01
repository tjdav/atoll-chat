import assert from 'node:assert/strict'
import { test } from 'node:test'

import config from '../coralite.config.js'
import { PLUGIN_LEVELS, PLUGIN_ORDER } from '../src/config/plugin-order.js'

test('canonical plugin order is exactly 39 entries', () => {
  assert.equal(PLUGIN_ORDER.length, 39)
  assert.equal(new Set(PLUGIN_ORDER).size, 39)
})

test('levels partition the order without gaps or overlaps', () => {
  assert.equal(
    PLUGIN_LEVELS.level0.length + PLUGIN_LEVELS.level1.length +
    PLUGIN_LEVELS.level2.length + PLUGIN_LEVELS.level3.length +
    PLUGIN_LEVELS.extensions.length,
    39
  )
  assert.deepEqual(Object.values(PLUGIN_LEVELS).flat(), [...PLUGIN_ORDER])
})

test('level 0 contains lists', () => {
  assert.ok(PLUGIN_LEVELS.level0.includes('lists'))
})

test('level 1 contains biometrics and pickers', () => {
  assert.ok(PLUGIN_LEVELS.level1.includes('biometrics'))
  assert.ok(PLUGIN_LEVELS.level1.includes('pickers'))
  assert.ok(PLUGIN_LEVELS.level1.includes('turn'))
})

test('config registers all 39 plugins in canonical order', () => {
  const names = (config.plugins ?? []).map((plugin) => plugin.name)
  assert.deepEqual(names, [...PLUGIN_ORDER])
})

test('config registers voiceEnhance in canonical order', () => {
  const names = (config.plugins ?? []).map((plugin) => plugin.name)
  assert.ok(names.includes('voiceEnhance'))
})
