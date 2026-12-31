import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { normalizeDeepLink, parseDeepLink } from '../src/lib/deep-link/normalize.js'
import { parseScheme } from '../src/lib/deep-link/parse-scheme.js'
import deepLinkPlugin from '../src/plugins/deep-link-plugin.js'

const withGlobals = async (run, { session = null } = {}) => {
  const store = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key)
    }
  })

  const navigations = []
  let currentSession = session
  const sessionListeners = []
  const instanceContext = {
    auth: {
      session: () => currentSession,
      onSessionChange: (callback) => sessionListeners.push(callback)
    },
    router: { navigate: (route, options) => navigations.push({ route, options }) }
  }

  try {
    return await run({
      instanceContext,
      navigations,
      setSession: (next) => {
        currentSession = next
        for (const callback of sessionListeners) callback(next)
      }
    })
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous)
    else delete globalThis.sessionStorage
  }
}

test('deep links normalize universal, scheme, push and path shapes', () => {
  assert.deepEqual(
    parseDeepLink('https://chat.atoll.example/app?rail=chat&detail=chat&id=r_1').route,
    { rail: 'core.chat', list: null, detail: 'chat', overlay: null, id: 'r_1', params: {} }
  )

  const scheme = parseDeepLink('atoll://app/chat/r_1?messageId=m_x')
  assert.equal(scheme.route.rail, 'core.chat')
  assert.equal(scheme.route.id, 'r_1')
  assert.deepEqual(scheme.route.params, { messageId: 'm_x' })

  assert.equal(parseDeepLink('?rail=chat&detail=chat&id=r_1').route.rail, 'core.chat')
  assert.equal(parseDeepLink('garbage'), null)
  assert.equal(parseScheme('https://example.com'), null)
  assert.equal(normalizeDeepLink({ path: '/app', params: { rail: 'core.media' } }).rail, 'core.media')
})

test('the deep-link plugin queues before auth and replays after login', async () => {
  await withGlobals(async ({ instanceContext, navigations, setSession }) => {
    const api = (await deepLinkPlugin.client.context(testContext({})))(testContext(instanceContext))
    assert.equal(await api.receive('https://chat.atoll.example/app?rail=chat&detail=chat&id=r_1'), false)
    assert.equal(navigations.length, 0)
    assert.equal(api.pending().length, 1)

    setSession({ user_id: 'u1' })
    assert.equal(navigations.length, 1)
    assert.equal(navigations[0].route.rail, 'core.chat')
    assert.equal(navigations[0].route.id, 'r_1')
    assert.equal(api.pending().length, 0)
  })
})

test('the deep-link plugin de-duplicates and routes immediately when signed in', async () => {
  await withGlobals(async ({ instanceContext, navigations }) => {
    const api = (await deepLinkPlugin.client.context(testContext({})))(testContext(instanceContext))
    assert.equal(await api.receive('atoll://app/chat/r_1?messageId=m_x'), true)
    assert.equal(await api.receive('atoll://app/chat/r_1?messageId=m_x'), false)
    assert.equal(navigations.length, 1)
    assert.deepEqual(navigations[0].route.params, { messageId: 'm_x' })
  }, { session: { user_id: 'u1' } })
})

test('the deep-link plugin ignores invalid URLs and routes push payloads', async () => {
  await withGlobals(async ({ instanceContext, navigations }) => {
    const api = (await deepLinkPlugin.client.context(testContext({})))(testContext(instanceContext))
    assert.equal(await api.receive('garbage'), false)
    assert.equal(await api.receivePush('?rail=chat&detail=chat&id=r_9'), true)
    assert.equal(navigations.length, 1)
    assert.equal(navigations[0].route.id, 'r_9')
  }, { session: { user_id: 'u1' } })
})

test('the deep-link plugin consumes native URL events once mounted', async () => {
  const bus = new EventTarget()
  const previousAdd = globalThis.addEventListener
  const previousRemove = globalThis.removeEventListener
  globalThis.addEventListener = bus.addEventListener.bind(bus)
  globalThis.removeEventListener = bus.removeEventListener.bind(bus)
  try {
    await withGlobals(async ({ instanceContext, navigations }) => {
      (await deepLinkPlugin.client.context(testContext({})))(testContext(instanceContext))
      bus.dispatchEvent(new CustomEvent('atoll:deep-link', { detail: { url: 'atoll://app/chat/r_5' } }))
      assert.equal(navigations.length, 1)
      assert.equal(navigations[0].route.rail, 'core.chat')
      assert.equal(navigations[0].route.id, 'r_5')
    }, { session: { user_id: 'u1' } })
  } finally {
    if (previousAdd === undefined) delete globalThis.addEventListener
    else globalThis.addEventListener = previousAdd
    if (previousRemove === undefined) delete globalThis.removeEventListener
    else globalThis.removeEventListener = previousRemove
  }
})
