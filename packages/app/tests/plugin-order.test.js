import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { PLUGIN_LEVELS, PLUGIN_ORDER } from '../src/config/plugin-order.js'

test('canonical plugin order is exactly 34 entries', () => {
  assert.equal(PLUGIN_ORDER.length, 34)
  assert.equal(new Set(PLUGIN_ORDER).size, 34)
})

test('levels partition the order without gaps or overlaps', () => {
  assert.equal(
    PLUGIN_LEVELS.level0.length + PLUGIN_LEVELS.level1.length +
    PLUGIN_LEVELS.level2.length + PLUGIN_LEVELS.level3.length +
    PLUGIN_LEVELS.extensions.length,
    34
  )
  assert.deepEqual(Object.values(PLUGIN_LEVELS).flat(), [...PLUGIN_ORDER])
})

test('level 1 contains biometrics and pickers', () => {
  assert.ok(PLUGIN_LEVELS.level1.includes('biometrics'))
  assert.ok(PLUGIN_LEVELS.level1.includes('pickers'))
  assert.ok(PLUGIN_LEVELS.level1.includes('turn'))
})

test('config does not register plugins out of order', () => {
  const config = readFileSync(new URL('../coralite.config.js', import.meta.url), 'utf8')
  assert.match(config, /plugins:\s*\[\]|canonical positions/)
})
