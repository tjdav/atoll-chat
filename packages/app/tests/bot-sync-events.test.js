import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import syncPlugin from '../src/plugins/sync-plugin.js'
import botPlugin from '../src/plugins/bot-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import { createNodeDriver } from './helpers/sqlite.js'

test('sync bot_updates dispatch in order to bot plugin listeners and surface hints', async () => {
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const sqlite = await storage.openSqlite('u-bot-sync', { driver: createNodeDriver() })
  const sync = (await syncPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-bot-sync' }) },
    storage,
    secureStorage: { get: async () => null }
  }))
  const bot = (await botPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-bot-sync' }) },
    capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
    storage: { repos: async () => sqlite.repos },
    sync
  }))

  const syncEvents = []
  const surfaces = []
  const inbox = []
  const commands = []
  const queue = []
  const settings = []
  const raw = []
  sync.onBotUpdate((update) => raw.push(update))
  sync.onBotUpdate(() => { throw new Error('listener failure must not abort sync') })
  bot.onBotSyncEvent((event) => syncEvents.push(event.type))
  bot.onSurfaceUpdated((payload) => surfaces.push(payload))
  bot.onInboxUpdated((payload) => inbox.push(payload))
  bot.onCommandUpdated((event) => commands.push(event))
  bot.subscribeQueueHints((payload) => queue.push(payload))
  bot.onSettingUpdated((payload) => settings.push(payload))

  const updates = [
    { event_type: 'bot.surface.updated', user_seq: 1, payload: { surfaceId: 'main', botId: 'bot_1', capsuleId: 'cap_1', sequence: 3 } },
    { event_type: 'bot.inbox.updated', user_seq: 2, payload: { messageId: 'm1', botId: 'bot_1' } },
    { event_type: 'bot.command_result', user_seq: 3, payload: { commandId: 'cmd_1', botId: 'bot_1', roomId: 'r1', state: 'completed' } },
    { event_type: 'bot.operator_queue.updated', user_seq: 4, payload: { queueId: 'q1', botId: 'bot_1', status: 'pending' } },
    { event_type: 'bot.setting.updated', user_seq: 5, payload: { botId: 'bot_1', key: 'theme' } }
  ]
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ max_seq: 5, bot_updates: updates })
  })
  try {
    const result = await sync.sync({ token: 'token' })
    assert.equal(result.cursor, 5)
    assert.equal(raw.length, updates.length)
    assert.deepEqual(syncEvents, [
      'bot.surface.updated',
      'bot.inbox.updated',
      'bot.command_result',
      'bot.operator_queue.updated',
      'bot.setting.updated'
    ])
    assert.deepEqual(surfaces, [{ surfaceId: 'main', botId: 'bot_1', capsuleId: 'cap_1', sequence: 3 }])
    assert.deepEqual(inbox, [{ messageId: 'm1', botId: 'bot_1' }])
    assert.equal(commands.length, 1)
    assert.equal(commands[0].type, 'bot.command_result')
    assert.deepEqual(queue, [{ queueId: 'q1', botId: 'bot_1', status: 'pending' }])
    assert.deepEqual(settings, [{ botId: 'bot_1', key: 'theme' }])
    assert.equal(await sqlite.meta.get('last_user_seq'), '5')
  } finally {
    globalThis.fetch = originalFetch
    await storage.close('u-bot-sync')
  }
})

test('bot listener subscriptions clean up when their signal aborts', async () => {
  const sync = (await syncPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => null },
    secureStorage: { get: async () => null }
  }))
  const bot = (await botPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
    sync
  }))
  const storage = (await storagePlugin.client.context(testContext({})))(testContext({}))
  const sqlite = await storage.openSqlite('u-bot-sync-cleanup', { driver: createNodeDriver() })
  const syncWithStorage = (await syncPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-bot-sync-cleanup' }) },
    storage,
    secureStorage: { get: async () => null }
  }))
  const listenerBot = (await botPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u-bot-sync-cleanup' }) },
    capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
    storage: { repos: async () => sqlite.repos },
    sync: syncWithStorage
  }))
  const controller = new AbortController()
  const seen = []
  listenerBot.onSurfaceUpdated((payload) => seen.push(payload), controller.signal)
  controller.abort()
  const off = listenerBot.onSurfaceUpdated(() => {})
  off()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        max_seq: 2,
        bot_updates: [
          { event_type: 'bot.surface.updated', user_seq: 1, payload: { surfaceId: 'after-abort', sequence: 1 } },
          { event_type: 'bot.surface.updated', user_seq: 2, payload: { surfaceId: 'after-off', sequence: 2 } }
        ]
      })
    })
    await syncWithStorage.sync({ token: 'token' })
    assert.deepEqual(seen, [])
  } finally {
    globalThis.fetch = originalFetch
    await storage.close('u-bot-sync-cleanup')
  }
})
