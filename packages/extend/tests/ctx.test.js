import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCtx, defineExtension } from '../src/index.js'

function makeBackings() {
  const store = new Map()
  const prefs = new Map()
  const secrets = new Map()
  const fetchCalls = []

  return {
    store,
    prefs,
    secrets,
    fetchCalls,
    services: {
      platform: 'desktop',
      runtime: 'web',
      storage: {
        get: (k) => store.get(k) ?? null,
        set: (k, v) => store.set(k, v),
        delete: (k) => store.delete(k),
        clear: (prefix) => {
          for (const k of [...store.keys()]) {
            if (k.startsWith(prefix)) store.delete(k)
          }
        }
      },
      preferences: {
        get: (k) => prefs.get(k) ?? null,
        set: (k, v) => prefs.set(k, v),
        delete: (k) => prefs.delete(k),
        subscribe: () => () => {}
      },
      secureStorage: {
        get: (k) => secrets.get(k) ?? null,
        set: (k, v) => secrets.set(k, v),
        delete: (k) => secrets.delete(k)
      },
      fetch: async (url, init) => {
        fetchCalls.push({ url, init })
        return { ok: true, status: 200 }
      },
      corePlugins: {
        auth: { session: () => 'secret-session' },
        crypto: { mls: () => 'mls-engine' },
        chat: { send: () => {} },
        bot: { enabled: async () => true },
        capsule: { validateSource: () => ({ valid: true }) }
      }
    }
  }
}

test('createCtx gates raw corePlugins strictly to core.* extensions', async () => {
  const { services } = makeBackings()

  const coreExt = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'chat', component: 'chat-view', title: 'Chat' }
  })
  const thirdPartyExt = defineExtension({
    id: 'vendor.rss',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'rss', component: 'x-rss-view', title: 'RSS' }
  })

  const coreCtx = createCtx({ extension: coreExt, services })
  const thirdCtx = createCtx({ extension: thirdPartyExt, services })

  assert.equal(coreCtx.auth.session(), 'secret-session')
  assert.equal(coreCtx.crypto.mls(), 'mls-engine')
  assert.equal(await coreCtx.bot.enabled(), true)
  assert.equal(coreCtx.capsule.validateSource().valid, true)
  assert.equal(thirdCtx.auth, undefined)
  assert.equal(thirdCtx.crypto, undefined)
  assert.equal(thirdCtx.chat, undefined)
  assert.equal(thirdCtx.bot, undefined)
  assert.equal(thirdCtx.capsule, undefined)
})

test('createCtx enforces network permission and static domain allowlist on fetch', async () => {
  const { services, fetchCalls } = makeBackings()

  const noNetExt = defineExtension({
    id: 'core.chat',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    permissions: [],
    detail: { route: 'chat', component: 'chat-view', title: 'Chat' }
  })
  const noNetCtx = createCtx({ extension: noNetExt, services })
  await assert.rejects(() => noNetCtx.fetch('https://api.example.com/v1'), /does not declare the 'network' permission/)

  const netExt = defineExtension({
    id: 'vendor.rss',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    permissions: ['network'],
    domains: ['api.example.com', '*.feeds.org'],
    detail: { route: 'rss', component: 'x-rss-view', title: 'RSS' }
  })
  const netCtx = createCtx({ extension: netExt, services })
  await netCtx.fetch('https://api.example.com/items')
  await netCtx.fetch('https://news.feeds.org/rss.xml')
  assert.equal(fetchCalls.length, 2)

  await assert.rejects(() => netCtx.fetch('https://evil.com/steal'), /cannot fetch 'evil.com'/)
})

test('createCtx enforces storage permission, ext: prefixing, and configurable maxStorageBytes', () => {
  const { services, store } = makeBackings()

  const ext = defineExtension({
    id: 'vendor.notes',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    permissions: ['storage'],
    detail: { route: 'notes', component: 'x-notes-view', title: 'Notes' }
  })

  const ctx = createCtx({ extension: ext, services, limits: { maxStorageBytes: 20 } })
  ctx.storage.set('draft', 'hello')
  assert.equal(store.get('ext:vendor.notes:draft'), 'hello')
  assert.equal(ctx.storage.get('draft'), 'hello')

  assert.throws(() => ctx.storage.set('big', 'x'.repeat(30)), /exceeded its ctx\.storage quota of 20 bytes/)

  // Infinity disables the cap
  const unlimitedCtx = createCtx({ extension: ext, services, limits: { maxStorageBytes: Infinity } })
  assert.doesNotThrow(() => unlimitedCtx.storage.set('big', 'x'.repeat(100)))
})

test('createCtx prefixes preferences, enforces maxPreferenceValueBytes, and isolates secrets as write-only', async () => {
  const { services, prefs, secrets } = makeBackings()

  const ext = defineExtension({
    id: 'vendor.rss',
    apiVersion: '1.0.0',
    hostApi: '^1.0',
    detail: { route: 'rss', component: 'x-rss-view', title: 'RSS' },
    settings: [
      { key: 'feedUrl', type: 'text', label: 'Feed URL' },
      { key: 'apiToken', type: 'secret', label: 'API Token' }
    ]
  })

  const ctx = createCtx({ extension: ext, services, limits: { maxPreferenceValueBytes: 32 } })

  ctx.preferences.set('feedUrl', 'https://a.test')
  assert.equal(prefs.get('ext:vendor.rss:feedUrl'), 'https://a.test')
  assert.equal(await ctx.preferences.get('feedUrl'), 'https://a.test')

  assert.throws(() => ctx.preferences.set('_internal', 'x'), /reserved '_'/)
  assert.throws(() => ctx.preferences.set('app:theme', 'dark'), /reserved prefix 'app:'/)
  assert.throws(() => ctx.preferences.set('feedUrl', 'x'.repeat(64)), /exceeds the 32-byte limit/)

  // Secret setting routes to secureStorage and never returns plaintext
  assert.equal(await ctx.preferences.get('apiToken'), false)
  ctx.preferences.set('apiToken', 'super-secret-value')
  assert.equal(secrets.get('ext:vendor.rss:apiToken'), 'super-secret-value')
  assert.equal(prefs.has('ext:vendor.rss:apiToken'), false)
  assert.equal(await ctx.preferences.get('apiToken'), true)
  assert.throws(() => ctx.preferences.subscribe('apiToken', () => {}), /write-only secret/)
})
