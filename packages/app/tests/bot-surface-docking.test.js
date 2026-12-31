import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  isShellDockedSurfaceKind,
  SHELL_DOCKED_SURFACE_KINDS
} from '../src/lib/bot/capsule-surfaces.js'

test('shell-docked surface kinds are the embedded rail, list and detail containers', () => {
  assert.deepEqual([...SHELL_DOCKED_SURFACE_KINDS], ['rail', 'list', 'detail'])
  for (const kind of ['rail', 'list', 'detail']) {
    assert.equal(isShellDockedSurfaceKind(kind), true)
  }
  for (const kind of ['modal', 'floating', 'sheet', 'popover', 'slot', '', null]) {
    assert.equal(isShellDockedSurfaceKind(kind), false)
  }
})

test('surface host owns docked Capsule sessions and the catalog dispatches embedded kinds', () => {
  const host = readFileSync(new URL('../src/components/shell/surface-host.html', import.meta.url), 'utf8')
  assert.match(host, /surface-host__rail-dock/)
  assert.match(host, /surface-host__dock--list/)
  assert.match(host, /surface-host__dock--detail/)
  assert.match(host, /railDockBody/)
  assert.match(host, /listDockBody/)
  assert.match(host, /detailDockBody/)
  assert.match(host, /storeActions\.subscribe\('capsuleDock'/)
  assert.match(host, /docked: true/)
  assert.match(host, /storeActions\.set\('capsuleDock', null\)/)

  const modal = readFileSync(new URL('../src/extensions/bots/components/bots-capsule-surfaces-modal.html', import.meta.url), 'utf8')
  assert.match(modal, /isShellDockedSurfaceKind/)
  assert.match(modal, /storeActions\.set\('capsuleDock'/)

  const surface = readFileSync(new URL('../src/components/bot/capsule-surface-host.html', import.meta.url), 'utf8')
  assert.match(surface, /data-docked="\{\{ dockedAttr \}\}"/)
  assert.match(surface, /docked: \{ type: Boolean/)
  const session = readFileSync(new URL('../src/lib/bot/capsule-surface-session.js', import.meta.url), 'utf8')
  assert.match(session, /if \(docked\) host\.setAttribute\('docked', ''\)/)
})
