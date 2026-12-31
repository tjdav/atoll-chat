import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  collectRoomCapsuleSurfaces,
  normalizeDisabledSurfaceKeys,
  normalizeSurfaceDeclarations,
  roleAllowsSurface,
  runtimeSurfaceFor,
  setSurfaceDisabled,
  surfaceDisabledKey,
  surfacePresentation
} from '../src/lib/bot/capsule-surfaces.js'

test('normalizes valid manifest surface declarations and drops malformed entries', () => {
  const surfaces = normalizeSurfaceDeclarations({
    surfaces: [
      { id: 'main', kind: 'modal', scope: 'room', label: 'Magic', role: 'member', draggable: true },
      { id: 'side', kind: 'slot', scope: 'room', slot: 'chat.headerActions' },
      { id: 'main', kind: 'sheet', scope: 'room' },
      { id: 'bad', kind: 'unknown', scope: 'room' },
      { id: 'Bad Id', kind: 'modal', scope: 'room' },
      { id: 'noslot', kind: 'slot', scope: 'room' },
      { id: 'user', kind: 'floating', scope: 'user', resizable: true }
    ]
  })
  assert.equal(surfaces.length, 3)
  assert.deepEqual(surfaces[0], {
    id: 'main',
    kind: 'modal',
    scope: 'room',
    label: 'Magic',
    role: 'member',
    resizable: false,
    draggable: true
  })
  assert.equal(surfaces[1].slot, 'chat.headerActions')
  assert.equal(surfaces[2].resizable, true)
})

test('role checks follow owner > admin/moderator > member hierarchy', () => {
  assert.equal(roleAllowsSurface({ role: 'member' }, 'member'), true)
  assert.equal(roleAllowsSurface({ role: 'admin' }, 'member'), false)
  assert.equal(roleAllowsSurface({ role: 'admin' }, 'moderator'), true)
  assert.equal(roleAllowsSurface({ role: 'owner' }, 'admin'), false)
  assert.equal(roleAllowsSurface({ role: 'owner' }, 'owner'), true)
  assert.equal(roleAllowsSurface({ role: 'bogus' }, 'owner'), false)
  assert.equal(roleAllowsSurface({}, null), false)
})

test('maps surface kinds to host presentation modes', () => {
  assert.deepEqual(surfacePresentation('modal'), { mode: 'modal', role: 'dialog', ariaModal: true })
  assert.deepEqual(surfacePresentation('sheet'), { mode: 'sheet', role: 'dialog', ariaModal: true })
  assert.deepEqual(surfacePresentation('floating'), { mode: 'floating', role: 'dialog', ariaModal: false })
  assert.deepEqual(surfacePresentation('popover'), { mode: 'popover', role: 'dialog', ariaModal: false })
  assert.equal(surfacePresentation('list').mode, 'embedded')
  assert.equal(surfacePresentation('slot').role, 'region')
})

test('collects launchable surfaces from active grants filtered by role and disabled list', () => {
  const grants = [
    { room_id: 'room_1', bot_id: 'bot_1', capsule_id: 'cap_1', capsule_name: 'Magic Ball', status: 'active' },
    { room_id: 'room_1', bot_id: 'bot_2', capsule_id: 'cap_2', capsule_name: 'Revoked', status: 'revoked' }
  ]
  const metas = [
    {
      botId: 'bot_1',
      capsuleId: 'cap_1',
      displayName: 'Magic Ball',
      handle: 'magic',
      activeVersion: '1.0.0',
      surfaces: [
        { id: 'main', kind: 'modal', scope: 'room', label: 'Open' },
        { id: 'admin', kind: 'detail', scope: 'room', role: 'admin' },
        { id: 'off', kind: 'popover', scope: 'room' }
      ]
    },
    { botId: 'bot_2', capsuleId: 'cap_2', surfaces: [{ id: 'main', kind: 'modal', scope: 'room' }] }
  ]
  const all = collectRoomCapsuleSurfaces({
    grants,
    metas,
    role: 'owner',
    disabledKeys: [surfaceDisabledKey('room_1', 'bot_1', 'off')]
  })
  assert.deepEqual(all.map((entry) => entry.key), ['bot_1:main', 'bot_1:admin'])
  assert.equal(all[0].version, '1.0.0')
  assert.equal(all[0].botLabel, 'Magic Ball')
  assert.deepEqual(all.map((entry) => entry.surface.id), ['main', 'admin'])

  const member = collectRoomCapsuleSurfaces({ grants, metas, role: 'member' })
  assert.deepEqual(member.map((entry) => entry.key), ['bot_1:main', 'bot_1:off'])
})

test('room metadata surface disables toggle per bot surface and filter the catalog', () => {
  const key = surfaceDisabledKey('room_1', 'bot_1', 'off')
  assert.deepEqual(normalizeDisabledSurfaceKeys({}), [])
  assert.deepEqual(normalizeDisabledSurfaceKeys({ disabled_capsule_surfaces: [key, key, '', 5] }), [key])
  const disabled = setSurfaceDisabled({ name_auto: true }, {
    roomId: 'room_1',
    botId: 'bot_1',
    surfaceId: 'off',
    disabled: true
  })
  assert.deepEqual(disabled.disabled_capsule_surfaces, [key])
  const reenabled = setSurfaceDisabled(disabled, {
    roomId: 'room_1',
    botId: 'bot_1',
    surfaceId: 'off',
    disabled: false
  })
  assert.deepEqual(reenabled.disabled_capsule_surfaces, [])
  assert.equal(reenabled.name_auto, true)

  const grants = [{ room_id: 'room_1', bot_id: 'bot_1', capsule_id: 'cap_1', status: 'active' }]
  const metas = [{
    botId: 'bot_1',
    capsuleId: 'cap_1',
    surfaces: [
      { id: 'main', kind: 'modal', scope: 'room' },
      { id: 'off', kind: 'popover', scope: 'room' }
    ]
  }]
  const catalog = collectRoomCapsuleSurfaces({
    grants,
    metas,
    role: 'owner',
    disabledKeys: normalizeDisabledSurfaceKeys(disabled)
  })
  assert.deepEqual(catalog.map((entry) => entry.key), ['bot_1:main'])
})

test('runtime surface lookup matches bot/surface ids and keeps the latest sequence', () => {
  const rows = [
    { surface_id: 'main', bot_id: 'bot_1', scope_kind: 'room', session_id: 'sess_1', sequence: 2 },
    { surface_id: 'main', bot_id: 'bot_1', scope_kind: 'session', session_id: 'sess_2', sequence: 5 },
    { surface_id: 'main', bot_id: 'bot_2', scope_kind: 'room', session_id: null, sequence: 9 }
  ]
  assert.deepEqual(runtimeSurfaceFor(rows, { botId: 'bot_1', surfaceId: 'main' }), {
    botId: 'bot_1',
    surfaceId: 'main',
    scopeKind: 'session',
    sessionId: 'sess_2',
    sequence: 5,
    expiresAt: null
  })
  assert.equal(runtimeSurfaceFor({ surfaces: rows }, { botId: 'bot_3', surfaceId: 'main' }), null)
  assert.equal(runtimeSurfaceFor(rows, { botId: '', surfaceId: 'main' }), null)
})
