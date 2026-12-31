import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import botPlugin from '../src/plugins/bot-plugin.js'
import capsulePlugin from '../src/plugins/capsule-plugin.js'
import {
  createSurfaceStateCache,
  isNewerSurfaceSequence,
  isSurfaceExpired,
  mergeSurfaceSnapshot
} from '../src/lib/bot/surface-state.js'

function memoryRepo () {
  const rows = new Map()
  return {
    rows,
    async get (id) { return rows.get(id) ?? null },
    async upsert (row) { rows.set(row.surface_id, { ...row }) },
    async remove (id) { rows.delete(id) }
  }
}

test('surface snapshots merge overlays and ignore stale/expired updates', async () => {
  assert.deepEqual(mergeSurfaceSnapshot({ shared: { a: 1, b: 2 }, overlay: { b: 3 } }), { a: 1, b: 3 })
  assert.deepEqual(mergeSurfaceSnapshot({ shared: { a: 1 }, overlay: null }), { a: 1 })
  assert.equal(mergeSurfaceSnapshot({ shared: null, overlay: null }), null)
  assert.equal(isNewerSurfaceSequence(2, 1), true)
  assert.equal(isNewerSurfaceSequence(1, 1), false)
  assert.equal(isSurfaceExpired({ expires_at: new Date(Date.now() - 1000).toISOString() }), true)
  assert.equal(isSurfaceExpired({ expires_at: new Date(Date.now() + 1000).toISOString() }), false)

  const repo = memoryRepo()
  let clock = 1000
  const cache = createSurfaceStateCache({ repo, now: () => clock })
  const decryptShared = (ct) => (ct === 'shared-1' ? { count: 1, label: 'shared' } : null)
  const decryptOverlay = (ct) => (ct === 'overlay-1' ? { label: 'private' } : null)

  const first = await cache.apply('main', {
    surface_id: 'main',
    bot_id: 'bot_1',
    sequence: 1,
    shared_ciphertext: 'shared-1',
    overlay_ciphertext: 'overlay-1',
    expires_at: new Date(clock + 60_000).toISOString()
  }, { decryptShared, decryptOverlay })
  assert.equal(first.applied, true)
  assert.deepEqual(first.state, { count: 1, label: 'private' })
  assert.equal((await cache.read('main')).sequence, 1)

  const stale = await cache.apply('main', {
    surface_id: 'main',
    bot_id: 'bot_1',
    sequence: 1,
    shared_ciphertext: 'shared-1'
  }, { decryptShared })
  assert.equal(stale.applied, false)
  assert.equal(stale.reason, 'stale_sequence')

  const expired = await cache.apply('main', {
    surface_id: 'main',
    bot_id: 'bot_1',
    sequence: 2,
    expires_at: new Date(clock - 1).toISOString()
  })
  assert.equal(expired.applied, false)
  assert.equal(expired.reason, 'expired')

  const second = await cache.apply('main', {
    surface_id: 'main',
    bot_id: 'bot_1',
    sequence: 2,
    shared_ciphertext: 'shared-2',
    expires_at: new Date(clock + 60_000).toISOString()
  }, { decryptShared: () => ({ count: 2 }) })
  assert.equal(second.applied, true)
  assert.deepEqual(second.state, { count: 2 })

  clock += 120_000
  assert.equal(await cache.read('main'), null)
  assert.equal(repo.rows.has('main'), false)
})

test('bot plugin exposes guarded management, operator and surface helpers', async () => {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    if (url === '/api/v1/users/me/operator-bots') {
      return { ok: true, status: 200, json: async () => [{ bot_id: 'bot_1', handle: 'ops-bot' }] }
    }
    if (url.includes('/operators') && !url.includes('/operators/')) {
      return { ok: true, status: 200, json: async () => [{ user_id: 'user_admin' }] }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      storage: { repos: async () => ({ surfaceStateCache: memoryRepo() }) },
      auth: { session: () => ({ user_id: 'user_admin' }) }
    }))
    await plugin.listRoomBots('room_1')
    await plugin.grantBot('room_1', { capsule_id: 'cap_1', scopes: ['read_commands'] })
    await plugin.revokeGrant('room_1', 'bot_1')
    await plugin.listVersions('cap_1')
    await plugin.putRoomSetting('room_1', 'bot_1', 'theme', { value: 'x' })
    await plugin.getBotPreferences('bot_1')
    await plugin.listBotTokens('bot_1')
    await plugin.getBotHealth('bot_1')
    await plugin.resumeBot('bot_1')
    assert.equal(await plugin.isOperatorOf('bot_1'), true)
    assert.equal(await plugin.isOperatorOf('bot_1', 'user_admin'), true)

    assert.deepEqual(calls.map((c) => c.url), [
      '/api/v1/rooms/room_1/bots',
      '/api/v1/rooms/room_1/bots',
      '/api/v1/rooms/room_1/bots/bot_1',
      '/api/v1/capsules/cap_1/versions',
      '/api/v1/rooms/room_1/bots/bot_1/settings/theme',
      '/api/v1/users/me/bots/bot_1/preferences',
      '/api/v1/bots/bot_1/tokens',
      '/api/v1/bots/bot_1/health',
      '/api/v1/bots/bot_1/resume',
      '/api/v1/users/me/operator-bots',
      '/api/v1/users/me/operator-bots'
    ])
    assert.equal(calls[1].options.method, 'POST')
    assert.equal(calls[2].options.method, 'DELETE')
    assert.equal(calls[3].options.method, 'GET')
    assert.equal(calls[4].options.method, 'PUT')
    assert.equal(calls[8].options.method, 'POST')
    assert.equal(typeof plugin.createSurfaceStateCache, 'function')
    assert.equal(typeof plugin.mergeSurfaceSnapshot, 'function')

    const disabledFactory = await botPlugin.client.context(testContext({}))
    const disabled = disabledFactory(testContext({ capabilities: { get: async () => ({ bots_enabled: false }) } }))
    await assert.rejects(() => disabled.listRoomBots('room_1'), (err) => err.code === 'bots_disabled')
    await assert.rejects(() => disabled.listCapsules(), (err) => err.code === 'capsules_disabled')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('capsule surface-state caches resolve their repository through storage.repos()', async () => {
  const repo = memoryRepo()
  const factory = await capsulePlugin.client.context(testContext({}))
  const plugin = factory(testContext({
    storage: { repos: async () => ({ surfaceStateCache: repo }) }
  }))
  const cache = await plugin.createSurfaceStateCache()
  await cache.write({
    surface_id: 'main',
    bot_id: 'bot_1',
    sequence: 1,
    shared_ciphertext: 'cipher'
  })
  assert.equal(repo.rows.get('main').sequence, 1)
})
