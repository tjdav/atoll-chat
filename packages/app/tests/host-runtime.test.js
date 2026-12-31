import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { x25519 } from '@noble/curves/ed25519.js'
import { defineExtension, ExtensionRegistry, ExtensionRuntime } from '@atoll/extend'

import routerPlugin from '../src/plugins/router-plugin.js'
import preferencesPlugin from '../src/plugins/preferences-plugin.js'
import commandPlugin from '../src/plugins/command-plugin.js'
import platformPlugin from '../src/plugins/platform-plugin.js'
import storagePlugin from '../src/plugins/storage-plugin.js'
import secureStoragePlugin from '../src/plugins/secure-storage-plugin.js'
import i18nPlugin from '../src/plugins/i18n-plugin.js'
import storeActionsPlugin from '../src/plugins/store-actions-plugin.js'
import { createFrameworkStore } from './helpers/store.js'
import { resolveHostServices } from '../src/lib/extensions/host-services.js'
import { open } from '../src/lib/x25519-envelope.js'

test('router plugin supports structured ?rail=&list=&detail=&overlay=&id= navigation and subscribe', () => {
  const router = routerPlugin.client.context(testContext({}))(testContext({}))
  const seen = []
  const ac = new AbortController()
  router.subscribe((route) => seen.push(route), ac.signal)

  router.navigate({ rail: 'core.media', list: 'media', detail: 'media-viewer', id: 'att-1' })
  assert.equal(router.getActiveRail(), 'core.media')
  assert.equal(router.getRoute().detail, 'media-viewer')
  assert.equal(router.getRoute().id, 'att-1')

  router.present({ route: 'room-settings', id: 'room-9' })
  assert.equal(router.getRoute().overlay, 'room-settings')
  assert.equal(router.getRoute().id, 'room-9')

  router.dismiss()
  assert.equal(router.getRoute().overlay, null)

  ac.abort()
  router.navigate({ rail: 'core.chat' })
  assert.equal(seen.length, 3)
})

test('preferences plugin supports subscribe and forExtension scoping', async () => {
  const prefs = (await preferencesPlugin.client.context(testContext({})))(testContext({}))
  const updates = []
  const ac = new AbortController()
  const extPrefs = prefs.forExtension('vendor.rss')

  extPrefs.subscribe('refreshSec', (v) => updates.push(v), { signal: ac.signal })
  extPrefs.set('refreshSec', 120)
  assert.equal(prefs.get('ext:vendor.rss:refreshSec'), 120)
  assert.equal(extPrefs.get('refreshSec'), 120)

  assert.throws(() => extPrefs.set('app:theme', 'dark'), /reserved/)
  assert.throws(() => extPrefs.set('_hidden', 'x'), /reserved/)

  ac.abort()
  extPrefs.set('refreshSec', 300)
  assert.deepEqual(updates, [120])
})

test('command plugin registers 6 core commands, coerces args, enforces timeout, and emits local_message', async () => {
  const emitted = []
  const cmd = commandPlugin.client.context(testContext({}))(testContext({
    extensions: {
      emit: async (fromId, event, detail) => emitted.push({ fromId, event, detail })
    }
  }))

  assert.equal(cmd.list({ source: 'core' }).length, 6)

  cmd.register({
    name: 'roll',
    source: 'ext',
    extensionId: 'core.chat',
    args: [{ type: 'number', required: true }],
    handler: ([count]) => ({ type: 'local_message', content: `Rolled ${count} dice` })
  })

  cmd.register({
    name: 'helper:echo',
    source: 'bot',
    args: [{ type: 'string', required: true }],
    handler: ([text]) => ({ type: 'local_message', content: text })
  })
  assert.equal(cmd.list().some((item) => item.name === 'helper:echo' && item.source === 'bot'), true)
  assert.equal((await cmd.execute('helper:echo', ['hi'])).content, 'hi')
  assert.equal(cmd.unregister('HELPER:ECHO'), true)
  assert.equal(cmd.get('helper:echo'), null)

  const badArg = await cmd.execute('roll', ['not-a-number'])
  assert.equal(badArg.isError, true)
  assert.match(badArg.content, /Invalid argument/)

  const ok = await cmd.execute('roll', ['3'], { roomId: 'room-42' })
  assert.equal(ok.content, 'Rolled 3 dice')
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].event, 'chat:post-local-message')
  assert.deepEqual(emitted[0].detail, { roomId: 'room-42', content: 'Rolled 3 dice', sourceExtId: 'core.chat' })

  cmd.register({
    name: 'slow',
    source: 'ext',
    timeoutMs: 20,
    handler: () => new Promise((resolve) => setTimeout(() => resolve({ type: 'none' }), 100))
  })
  const timedOut = await cmd.execute('slow')
  assert.equal(timedOut.content, 'Command timed out')
})

test('platform plugin exposes runtime and viewport category', async () => {
  const platform = (await platformPlugin.client.context(testContext({})))(testContext({}))
  assert.equal(platform.runtime, 'web')
  assert.equal(platform.category(), 'desktop')
  assert.equal(typeof platform.staleBuild.handleStaleChunkError, 'function')

  const originalWidth = globalThis.innerWidth
  const originalHeight = globalThis.innerHeight
  try {
    globalThis.innerWidth = 834
    globalThis.innerHeight = 1112
    assert.equal(platform.category(), 'mobile')
    globalThis.innerWidth = 1112
    globalThis.innerHeight = 834
    assert.equal(platform.category(), 'desktop')
    globalThis.innerWidth = 900
    globalThis.innerHeight = 600
    assert.equal(platform.category(), 'tablet')
  } finally {
    globalThis.innerWidth = originalWidth
    globalThis.innerHeight = originalHeight
  }
})

test('resolveHostServices wires X25519 proxy fetch (fail-closed when disabled), storage, secrets, and corePlugins gating', async () => {
  const serverPriv = crypto.getRandomValues(new Uint8Array(32))
  const serverPub = x25519.getPublicKey(serverPriv)
  const serverPubB64 = Buffer.from(serverPub).toString('base64url')

  let proxyKey = serverPubB64
  const fetchCalls = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url, init })
    return { ok: true, status: 200, json: async () => ({ status: 200 }) }
  }

  try {
    const extRows = new Map()
    const extStorage = {
      get: async (extensionId, key) => extRows.get(`${extensionId}:${key}`) ?? null,
      upsert: async (row) => extRows.set(`${row.extension_id}:${row.key}`, row),
      remove: async (extensionId, key) => extRows.delete(`${extensionId}:${key}`),
      all: async () => [...extRows.values()]
    }
    const instanceContext = {
      platform: (await platformPlugin.client.context(testContext({})))(testContext({})),
      storage: { openSqlite: async () => ({ repos: { extStorage } }) },
      secureStorage: (await secureStoragePlugin.client.context(testContext({})))(testContext({})),
      preferences: (await preferencesPlugin.client.context(testContext({})))(testContext({})),
      i18n: (await i18nPlugin.context(testContext({})))(testContext({})),
      router: routerPlugin.client.context(testContext({}))(testContext({})),
      storeActions: storeActionsPlugin.client.context(testContext({ store: createFrameworkStore({ user: null }) }))(testContext({})),
      capabilities: { get: async () => ({ extension_proxy_key: proxyKey }) },
      auth: { session: () => ({ user_id: 'u-1' }) },
      crypto: { ready: () => true }
    }

    const services = resolveHostServices(testContext(instanceContext))

    const rss = defineExtension({
      id: 'vendor.rss',
      apiVersion: '1.0.0',
      hostApi: '^1.0',
      permissions: ['network', 'storage'],
      domains: ['feeds.example.com'],
      detail: { route: 'rss', component: 'x-rss-view', title: 'RSS' },
      settings: [{ key: 'apiKey', type: 'secret', label: 'API Key' }]
    })
    const chat = defineExtension({
      id: 'core.chat',
      apiVersion: '1.0.0',
      hostApi: '^1.0',
      permissions: ['storage'],
      detail: { route: 'chat', component: 'chat-view', title: 'Chat' }
    })

    const registry = new ExtensionRegistry()
    registry.add(rss)
    registry.add(chat)
    const runtime = new ExtensionRuntime({ registry, services })

    const rssCtx = runtime.createCtxFor('vendor.rss')
    const chatCtx = runtime.createCtxFor('core.chat')

    // Core plugin gating
    assert.equal(chatCtx.crypto.ready(), true)
    assert.equal(rssCtx.crypto, undefined)

    // X25519 proxy fetch seals with extension-proxy-v1
    await rssCtx.fetch('https://feeds.example.com/feed.xml', { method: 'GET' })
    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, '/api/v1/extensions/proxy')
    const envelope = JSON.parse(fetchCalls[0].init.body)
    const opened = JSON.parse(await open(envelope, serverPriv, 'extension-proxy-v1'))
    assert.equal(opened.url, 'https://feeds.example.com/feed.xml')
    assert.equal(opened.extension_id, 'vendor.rss')
    assert.equal(opened.user_url, false)

    // Fail-closed when extension_proxy_key is null
    proxyKey = null
    await assert.rejects(() => rssCtx.fetch('https://feeds.example.com/feed.xml'), /Extension proxy is disabled/)

    // Storage + write-only secret
    await rssCtx.storage.set('cursor', 'c1')
    assert.equal(await rssCtx.storage.get('cursor'), 'c1')
    rssCtx.preferences.set('apiKey', 'secret-123')
    assert.equal(await rssCtx.preferences.get('apiKey'), true)

    // Session signals are subscribed on the real server event, filtered by session
    const signalHandlers = {}
    const sessionServices = resolveHostServices(testContext({
      ...instanceContext,
      session: {},
      socket: { on: (event, cb) => { signalHandlers[event] = cb; return () => { delete signalHandlers[event] } } }
    }))
    const received = []
    const unSignal = sessionServices.sessionTransport.onSignal('r1', 's1', (event) => received.push(event))
    signalHandlers['session.signal']({ room_id: 'r1', session_id: 's1', payload: 'a' })
    signalHandlers['session.signal']({ room_id: 'r1', session_id: 's2', payload: 'b' })
    signalHandlers['session.signal']({ room_id: 'r2', session_id: 's1', payload: 'c' })
    assert.deepEqual(received.map((event) => event.payload), ['a'])
    unSignal()
    assert.equal(signalHandlers['session.signal'], undefined)

    // openExternal blocks javascript: protocol
    assert.throws(() => rssCtx.openExternal('javascript:alert(1)'), /Blocked non-HTTP/)
  } finally {
    globalThis.fetch = origFetch
  }
})

test('extension storage persists through the ext_storage repository', async () => {
  const rows = new Map()
  const repo = {
    get: async (extensionId, key) => rows.get(`${extensionId}:${key}`) ?? null,
    upsert: async (row) => rows.set(`${row.extension_id}:${row.key}`, row),
    remove: async (extensionId, key) => rows.delete(`${extensionId}:${key}`),
    all: async () => [...rows.values()]
  }
  const services = resolveHostServices(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    storage: { openSqlite: async () => ({ repos: { extStorage: repo } }) }
  }))

  await services.storage.set('ext:core.rss:cursor', { seq: 3 })
  assert.deepEqual(await services.storage.get('ext:core.rss:cursor'), { seq: 3 })
  assert.equal(rows.get('core.rss:cursor').extension_id, 'core.rss')

  await services.storage.set('ext:core.links:filter', 'docs')
  await services.storage.clear('ext:core.rss:')
  assert.equal(await services.storage.get('ext:core.rss:cursor'), null)
  assert.equal(await services.storage.get('ext:core.links:filter'), 'docs')

  await services.storage.delete('ext:core.links:filter')
  assert.equal(await services.storage.get('ext:core.links:filter'), null)
})


test('resolveHostServices forwards raw bot/capsule plugins to core extensions and a safe bot facade to standard extensions', async () => {
  const bot = {
    enabled: async () => true,
    listCapsules: async () => [],
    listOperatorBots: async () => [{ bot_id: 'bot_1' }],
    listQueue: async () => []
  }
  const capsule = { validateSource: () => ({ valid: true }) }
  const services = resolveHostServices(testContext({ bot, capsule }))
  assert.equal(services.corePlugins.bot, bot)
  assert.equal(services.corePlugins.capsule, capsule)
  const { createCtx } = await import('@atoll/extend')
  const base = { apiVersion: '1.0.0', hostApi: '^1.0', detail: { route: 'x', component: 'x-view', title: 'X' } }
  const coreCtx = createCtx({
    extension: { ...base, id: 'core.bots' },
    services
  })
  assert.equal(coreCtx.bot, bot)
  assert.equal(coreCtx.capsule, capsule)
  const vendorCtx = createCtx({
    extension: { ...base, id: 'vendor.test' },
    services
  })
  assert.equal(vendorCtx.capsule, undefined)
  assert.equal(vendorCtx.bot.listCapsules, undefined)
  assert.equal(vendorCtx.bot.api, undefined)
  assert.equal(await vendorCtx.bot.enabled(), true)
  assert.deepEqual(await vendorCtx.bot.listOperatorBots(), [{ bot_id: 'bot_1' }])
  assert.deepEqual(await vendorCtx.bot.listQueue('bot_1', 'pending'), [])
})
