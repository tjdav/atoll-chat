import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ExtensionRegistry, ExtensionRuntime, validateExtensionShape, validateLink } from '@atoll/extend'

import operatorConsole from '../src/extensions/operator-console/index.js'
import botPlugin from '../src/plugins/bot-plugin.js'
import { OPERATOR_RESPONSE_INFO } from '../src/lib/bot/operators.js'
import { b64uToBytes, generateUserKeyPair, openJson } from '../src/lib/bot/crypto.js'
import { resolveHostServices } from '../src/lib/extensions/host-services.js'

test('operator console extension validates and gates its rail on operator bot state', async () => {
  validateExtensionShape(operatorConsole)
  const registry = new ExtensionRegistry()
  registry.add(operatorConsole)
  assert.deepEqual(validateLink(registry).warnings, [])
  assert.equal(operatorConsole.rail.visible({ state: { operatorBots: [] } }), false)
  assert.equal(operatorConsole.rail.visible({ state: {} }), false)
  assert.equal(operatorConsole.rail.visible({ state: { operatorBots: [{ bot_id: 'bot_1' }] } }), true)

  const runtime = new ExtensionRuntime({ registry, services: {} })
  const ctx = runtime.createCtxFor(operatorConsole.id)
  ctx.bot = {
    listOperatorBots: async () => [{ bot_id: 'bot_1', handle: 'helper' }]
  }
  await operatorConsole.onRegister(ctx)
  assert.deepEqual(ctx.state.operatorBots, [{ bot_id: 'bot_1', handle: 'helper' }])
  assert.equal(operatorConsole.rail.visible(runtime.createCtxFor(operatorConsole.id)), true)
})

test('operator helper facade is exposed to standard extensions with queue and key operations', async () => {
  const calls = []
  const bot = {
    enabled: async () => true,
    isOperatorOf: async () => true,
    listOperatorBots: async () => [{ bot_id: 'bot_1' }],
    listQueue: async (botId, status) => {
      calls.push(['listQueue', botId, status])
      return []
    },
    getQueueEntry: async () => ({ id: 'opq_1' }),
    respondOperatorQueue: async () => ({ entry: { status: 'answered' } }),
    ensureUserEncryptionKey: async () => ({ secretKey: new Uint8Array(32) }),
    onReconnect: (cb) => {
      cb()
      return () => {}
    },
    subscribeQueueHints: (cb) => {
      cb()
      return () => {}
    }
  }
  const services = resolveHostServices(testContext({ bot }))
  const registry = new ExtensionRegistry()
  registry.add(operatorConsole)
  const runtime = new ExtensionRuntime({ registry, services })
  const ctx = runtime.createCtxFor(operatorConsole.id)
  assert.deepEqual(await ctx.bot.listOperatorBots(), [{ bot_id: 'bot_1' }])
  await ctx.bot.listQueue('bot_1', 'pending')
  assert.deepEqual(calls, [['listQueue', 'bot_1', 'pending']])
  assert.equal(await ctx.bot.isOperatorOf('bot_1'), true)
  assert.equal(typeof ctx.bot.ensureUserEncryptionKey, 'function')
  assert.equal(ctx.bot.listCapsules, undefined)
})

test('bot plugin encrypts operator queue responses to the bot command key', async () => {
  const operator = generateUserKeyPair()
  const botKeys = generateUserKeyPair()
  const secureValues = new Map()
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    if (url === '/api/v1/users/me/encryption-key' && options.method === 'PUT') {
      return { ok: true, status: 200, json: async () => JSON.parse(options.body) }
    }
    if (url === '/api/v1/users/me/encryption-key') {
      return { ok: false, status: 404, json: async () => ({ error: 'encryption_key_not_registered' }) }
    }
    if (url === '/api/v1/bots/bot_1') {
      return { ok: true, status: 200, json: async () => ({ botId: 'bot_1', keyBundle: { botCommandPubkey: botKeys.publicKey } }) }
    }
    if (url === '/api/v1/bots/bot_1/operator-queue/req_1/respond') {
      return { ok: true, status: 200, json: async () => ({ id: 'opq_1', status: 'answered' }) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const factory = await botPlugin.client.context(testContext({}))
    const plugin = factory(testContext({
      capabilities: { get: async () => ({ bots_enabled: true, capsules_enabled: true }) },
      auth: { session: () => ({ user_id: 'op_1' }) },
      secureStorage: {
        get: async (key) => secureValues.get(key) ?? null,
        set: async (key, value) => { secureValues.set(key, value); return value },
        delete: async (key) => secureValues.delete(key)
      }
    }))
    const key = await plugin.ensureUserEncryptionKey()
    assert.equal(key.secretKey.length, 32)
    assert.equal(calls.some((c) => c.url === '/api/v1/users/me/encryption-key' && c.options.method === 'PUT'), true)

    const responded = await plugin.respondOperatorQueue({
      botId: 'bot_1',
      requestId: 'req_1',
      response: { body: 'Hello from operator' }
    })
    assert.equal(responded.entry.status, 'answered')
    const envelope = JSON.parse(new TextDecoder().decode(b64uToBytes(responded.ciphertext)))
    assert.equal(envelope.info, OPERATOR_RESPONSE_INFO)
    assert.deepEqual(await openJson(envelope, botKeys.secretKey, OPERATOR_RESPONSE_INFO), { body: 'Hello from operator' })
    // The response uses the bot command key, not the operator's user key.
    await assert.rejects(() => openJson(envelope, operator.secretKey, OPERATOR_RESPONSE_INFO))
  } finally {
    globalThis.fetch = originalFetch
  }
})
