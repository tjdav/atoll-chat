import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import botPlugin from '../src/plugins/bot-plugin.js'

test('bot preferences cache fetch results and refresh on updates', async () => {
  let calls = 0
  const savedPayloads = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls += 1
    const target = String(url)
    if (options.method === 'PUT') {
      savedPayloads.push(JSON.parse(options.body))
      return {
        ok: true,
        status: 200,
        json: async () => JSON.parse(options.body)
      }
    }
    if (target.endsWith('/preferences')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ allow_direct_messages: true, blocked: false, muted: false })
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      auth: { session: () => ({ user_id: 'u_pref' }) },
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) }
    }))
    const first = await plugin.botPreferences('bot_1')
    assert.equal(first.allowDirectMessages, true)
    assert.equal(first.muted, false)
    assert.equal(await plugin.isBotBlocked('bot_1'), false)
    assert.equal(await plugin.isBotMuted('bot_1'), false)
    assert.equal(calls, 1, 'second lookup uses cache')

    const updated = await plugin.updateBotPreferences('bot_1', { muted: true, blocked: true })
    assert.equal(updated.muted, true)
    assert.equal(savedPayloads.length, 1)
    assert.equal((await plugin.botPreferences('bot_1')).blocked, true, 'update refreshes cache')
    assert.equal(calls, 2)
    assert.equal(await plugin.isBotBlocked('bot_1'), true)
    assert.equal(await plugin.isBotMuted('bot_1'), true)

    const forced = await plugin.botPreferences('bot_1', { force: true })
    assert.equal(forced.blocked, false)
    assert.equal(calls, 3)
    await plugin.getBotPreferences('bot_1')
    assert.equal(calls, 4)
  } finally {
    globalThis.fetch = originalFetch
  }
})
