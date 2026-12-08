import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  assertFloatingType,
  FLOATING_MOTION,
  FLOATING_PLACEMENTS,
  FLOATING_TIERS,
  MODAL_TYPES,
  surfacesToClose
} from '../src/lib/floating/controller.js'

test('floating tiers match the specification', () => {
  assert.deepEqual(FLOATING_TIERS, {
    tooltip: 100,
    dropdown: 200,
    popover: 300,
    autocomplete: 300,
    picker: 300,
    contextmenu: 400,
    drawer: 500,
    sheet: 600,
    modal: 700,
    toast: 800
  })
})

test('every type has a placement and a motion', () => {
  for (const type of Object.keys(FLOATING_TIERS)) {
    assert.ok(FLOATING_PLACEMENTS[type], `placement for ${type}`)
    assert.ok(FLOATING_MOTION[type], `motion for ${type}`)
  }
  assert.deepEqual([...MODAL_TYPES], ['modal', 'sheet', 'drawer'])
})

test('only one exclusive surface stays open', () => {
  assert.deepEqual(surfacesToClose('dropdown', ['dropdown', 'tooltip']), [])
  assert.deepEqual(surfacesToClose('dropdown', ['popover']), ['popover'])
  assert.deepEqual(surfacesToClose('modal', ['dropdown', 'tooltip']), ['dropdown'])
  assert.deepEqual(surfacesToClose('tooltip', ['dropdown']), [])
})

test('unknown floating types are rejected', () => {
  assert.equal(assertFloatingType('dropdown'), 'dropdown')
  assert.throws(() => assertFloatingType('bogus'), /Unknown floating type/)
})
