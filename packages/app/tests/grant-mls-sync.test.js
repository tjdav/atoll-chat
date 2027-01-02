import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import botPlugin from '../src/plugins/bot-plugin.js'
import { grantRequiresMls, syncGrantMls } from '../src/lib/bot/grant-mls-sync.js'
import { buildGrantView } from '../src/lib/bot/management.js'

test('grantRequiresMls follows effective capability closure', () => {
  assert.equal(grantRequiresMls(['read_content']), true)
  assert.equal(grantRequiresMls(['read_history']), true)
  assert.equal(grantRequiresMls(['post_reaction']), true)
  assert.equal(grantRequiresMls(['read_commands', 'post_message']), false)
})

test('syncGrantMls shares the room key once the bot pending-add is committed', async () => {
  let shareCalls = 0
  const result = await syncGrantMls({
    roomId: 'room-1',
    botId: 'bot_1',
    mlsSync: {
      processPendingAdds: async () => ({
        processed: 1,
        added: 1,
        targets: ['bot-bot_1'],
        sharedRoomKey: true
      })
    },
    shareRoomKey: async () => { shareCalls += 1; return true },
    getGrant: async () => ({ mls_state: 'welcome-ready' })
  })
  assert.equal(result.status, 'synced')
  assert.equal(result.sharedRoomKey, true)
  assert.equal(shareCalls, 0, 'the crypto plugin already shared the room key')
})

test('syncGrantMls falls back to an explicit room-key share when the bot was already present', async () => {
  let shareCalls = 0
  const result = await syncGrantMls({
    roomId: 'room-1',
    botId: 'bot_1',
    mlsSync: {
      processPendingAdds: async () => ({
        processed: 1,
        added: 0,
        targets: ['bot-bot_1'],
        sharedRoomKey: null
      })
    },
    shareRoomKey: async () => { shareCalls += 1; return true },
    getGrant: async () => ({ mls_state: 'welcome-ready' })
  })
  assert.equal(result.status, 'synced')
  assert.equal(shareCalls, 1)
})

test('syncGrantMls stays pending until the bot pending add exists', async () => {
  let shareCalls = 0
  const result = await syncGrantMls({
    roomId: 'room-1',
    botId: 'bot_1',
    mlsSync: {
      processPendingAdds: async () => ({ processed: 0, added: 0, targets: [], sharedRoomKey: null })
    },
    shareRoomKey: async () => { shareCalls += 1; return true },
    getGrant: async () => ({ mls_state: 'pending-add' })
  })
  assert.equal(result.status, 'pending')
  assert.equal(shareCalls, 0)
})

test('syncGrantMls shares room key for a grant already in welcome-ready/joined state', async () => {
  let shareCalls = 0
  const result = await syncGrantMls({
    roomId: 'room-1',
    botId: 'bot_1',
    mlsSync: {
      processPendingAdds: async () => ({ processed: 0, added: 0, targets: [], sharedRoomKey: null })
    },
    shareRoomKey: async () => { shareCalls += 1; return true },
    getGrant: async () => ({ mls_state: 'joined' })
  })
  assert.equal(result.status, 'synced')
  assert.equal(shareCalls, 1)
})

test('grant view exposes MLS membership state for content bots', () => {
  const view = buildGrantView({
    id: 'grant_1',
    room_id: 'room_1',
    bot_id: 'bot_1',
    scopes: ['read_content'],
    status: 'active',
    mls_state: 'pending-add',
    mls_failure_count: 2,
    mls_last_error: 'missing group',
    mls_repair_requested: true
  })
  assert.equal(view.mlsState, 'pending-add')
  assert.equal(view.mlsFailureCount, 2)
  assert.equal(view.mlsLastError, 'missing group')
  assert.equal(view.mlsRepairRequested, true)
})

test('content grant mutation immediately runs MLS sync and exposes synced status', async () => {
  const calls = []
  let shareCalls = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    if (url === '/api/v1/rooms/room_1/bots' && options.method === 'POST') {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: 'grant_1',
          room_id: 'room_1',
          bot_id: 'bot_1',
          capsule_id: 'cap_1',
          status: 'active',
          scopes: ['read_content', 'read_history'],
          mls_state: 'pending-add'
        })
      }
    }
    if (url === '/api/v1/rooms/room_1/bots/bot_1' && (options.method ?? 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'grant_1',
          room_id: 'room_1',
          bot_id: 'bot_1',
          scopes: ['read_content', 'read_history'],
          status: 'active',
          mls_state: 'joined'
        })
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      auth: { session: () => ({ user_id: 'user_1' }) },
      crypto: {
        mlsSync: {
          processPendingAdds: async () => ({ processed: 0, added: 0, targets: [], sharedRoomKey: null })
        }
      },
      chat: {
        shareRoomKey: async () => { shareCalls += 1; return true }
      }
    }))
    const grant = await plugin.grantBot('room_1', { capsule_id: 'cap_1', scopes: ['read_content'] })
    assert.equal(grant.mls_state, 'pending-add')
    const outcome = await plugin.syncRoomBotMls('room_1', 'bot_1')
    assert.equal(outcome.status, 'synced')
    assert.equal(plugin.grantMlsSyncStatus('room_1', 'bot_1'), 'synced')
    assert.equal(shareCalls, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})
