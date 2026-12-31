import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import botPlugin from '../src/plugins/bot-plugin.js'

const waitFor = async (condition, { timeout = 1000, interval = 5 } = {}) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await condition()) return true
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  return false
}

const createHarness = async ({ prefs = { allow_direct_messages: true, blocked: false, muted: false }, route = { rail: 'core.chat', list: 'chats', detail: 'chat', id: 'r1' } } = {}) => {
  let syncCallback = null
  const socketHandlers = new Map()
  const routed = []
  const fetched = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const target = String(url)
    fetched.push(target)
    if (target.includes('/preferences')) {
      return { ok: true, status: 200, json: async () => prefs }
    }
    if (target.startsWith('/api/v1/bots/')) {
      return { ok: true, status: 200, json: async () => ({ botId: 'bot_1', displayName: 'Helper Bot', handle: 'helper' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const factory = await botPlugin.client.context(testContext({}))
  const plugin = factory(testContext({
    auth: { session: () => ({ user_id: 'u_me' }) },
    capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
    sync: { onBotUpdate: (callback) => { syncCallback = callback } },
    socket: {
      on: (event, callback) => {
        socketHandlers.set(event, callback)
        return () => socketHandlers.delete(event)
      }
    },
    router: { getRoute: () => route },
    notificationRouter: { route: (notification, context) => { routed.push({ notification, context }) } },
    lifecycle: { isForeground: () => true, backgroundedFor: () => 0 },
    i18n: { t: (key) => key }
  }))
  return {
    plugin,
    routed,
    fetched,
    dispatchSync: (update) => syncCallback?.(update),
    emitSocket: (event, payload) => socketHandlers.get(event)?.(payload),
    restore: () => { globalThis.fetch = originalFetch }
  }
}

test('bot inbox updates route notifications once with bot profile and inbox deep link', async () => {
  const harness = await createHarness()
  try {
    const hints = []
    harness.plugin.subscribeInboxHints((payload) => hints.push(payload))
    const update = {
      event_type: 'bot.inbox.updated',
      user_seq: 4,
      payload: { messageId: 'msg_1', botId: 'bot_1', kind: 'direct_message' }
    }
    harness.dispatchSync(update)
    assert.ok(await waitFor(() => harness.routed.length === 1))
    assert.deepEqual(hints, [update.payload])
    const { notification, context } = harness.routed[0]
    assert.equal(notification.id, 'bot-inbox:msg_1')
    assert.equal(notification.title, 'Helper Bot')
    assert.equal(notification.body, 'bots.inboxNotificationDirectMessage')
    assert.deepEqual(notification.route, {
      rail: 'core.bots',
      list: 'bots',
      detail: 'bot-detail',
      id: 'inbox:bot_1'
    })
    assert.equal(context.appState, 'foreground')
    assert.equal(context.ownUserId, 'u_me')

    // Duplicate sync/socket delivery for the same message does not re-notify.
    harness.dispatchSync(update)
    harness.emitSocket('bot.inbox.updated', { event_type: 'bot.inbox.updated', payload: update.payload })
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(harness.routed.length, 1)
    assert.equal(hints.length, 3, 'duplicate hints still reach subscribers')
  } finally {
    harness.restore()
  }
})

test('socket bot inbox envelopes notify and command results use their own body', async () => {
  const harness = await createHarness()
  try {
    const hints = []
    harness.plugin.onInboxUpdated((payload) => hints.push(payload))
    harness.emitSocket('bot.inbox.updated', {
      event_type: 'bot.inbox.updated',
      user_seq: 9,
      payload: { messageId: 'msg_2', botId: 'bot_1', kind: 'command_result' }
    })
    assert.ok(await waitFor(() => harness.routed.length === 1))
    assert.equal(harness.routed[0].notification.body, 'bots.inboxNotificationCommandResult')
    assert.deepEqual(hints, [{ messageId: 'msg_2', botId: 'bot_1', kind: 'command_result' }])
  } finally {
    harness.restore()
  }
})

test('muted, blocked and currently-focused inboxes suppress bot inbox notifications', async () => {
  for (const scenario of [
    { prefs: { allow_direct_messages: true, blocked: false, muted: true }, messageId: 'm_muted' },
    { prefs: { allow_direct_messages: false, blocked: true, muted: false }, messageId: 'm_blocked' },
    {
      prefs: { allow_direct_messages: true, blocked: false, muted: false },
      messageId: 'm_focused',
      route: { rail: 'core.bots', list: 'bots', detail: 'bot-detail', id: 'inbox:bot_1' }
    }
  ]) {
    const harness = await createHarness(scenario)
    try {
      harness.dispatchSync({
        event_type: 'bot.inbox.updated',
        payload: { messageId: scenario.messageId, botId: 'bot_1', kind: 'local_message' }
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(harness.routed.length, 0, scenario.messageId)
    } finally {
      harness.restore()
    }
  }
})

test('notification host follows explicit banner routes and bot inbox UI reflects block state', () => {
  const host = readFileSync(new URL('../../ui/components/notification-host.html', import.meta.url), 'utf8')
  assert.match(host, /banner\.route/)
  assert.match(host, /router\.navigate\(banner\.route\)/)

  const detail = readFileSync(new URL('../src/extensions/bots/components/bots-detail-view.html', import.meta.url), 'utf8')
  assert.match(detail, /syncAllowForBlocked/)
  assert.match(detail, /allowField\.input\.disabled = blockedField\.input\.checked/)
  assert.match(detail, /blockedField\.input\.checked \? false : allowField\.input\.checked/)

  const list = readFileSync(new URL('../src/extensions/bots/components/bots-list-view.html', import.meta.url), 'utf8')
  assert.match(list, /subscribeInboxHints/)
})
