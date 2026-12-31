import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { resolveHostServices } from '../src/lib/extensions/host-services.js'

test('host services expose room surface listings to extension components', async () => {
  const calls = []
  const services = resolveHostServices(testContext({
    bot: {
      listRoomSurfaces: async (roomId) => {
        calls.push(roomId)
        return [{ surface_id: 'main', bot_id: 'bot_1' }]
      }
    }
  }))
  assert.equal(typeof services.botExtensionApi.listRoomSurfaces, 'function')
  const rows = await services.botExtensionApi.listRoomSurfaces('room_1')
  assert.equal(rows[0].surface_id, 'main')
  assert.deepEqual(calls, ['room_1'])
})

test('asset detail offers session selectors and uploads session assets and surface modal wires runtime session hints', () => {
  const detail = readFileSync(new URL('../src/extensions/bots/components/bots-detail-view.html', import.meta.url), 'utf8')
  assert.match(detail, /buildSessionScopeOptions/)
  assert.match(detail, /session\.list\(room\.id\)/)
  assert.match(detail, /slot\.scope === 'session'/)
  assert.match(detail, /bots\.assetSessionScope/)
  assert.match(detail, /scopeRoomId/)
  assert.doesNotMatch(detail, /sessionUnavailable/)
  assert.doesNotMatch(detail, /bots\.assetSessionUnavailable/)

  const modal = readFileSync(new URL('../src/extensions/bots/components/bots-capsule-surfaces-modal.html', import.meta.url), 'utf8')
  assert.match(modal, /runtimeSurfaceFor/)
  assert.match(modal, /bot\.listRoomSurfaces\(roomId\)/)
  assert.match(modal, /session\.list\(roomId\)/)

  const session = readFileSync(new URL('../src/lib/bot/capsule-surface-session.js', import.meta.url), 'utf8')
  assert.match(session, /bots\.capsuleSessionJoinRequired/)
  assert.match(session, /bot\.onSurfaceUpdated/)
  assert.match(session, /createActionBridge/)
})
