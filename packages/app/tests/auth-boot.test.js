import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import authPlugin from '../src/plugins/auth-plugin.js'
import { clearSessionToken, getSessionToken, setSessionToken } from '../src/lib/auth/token-store.js'

const createSecureStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial))
  const deleted = []
  return {
    values,
    deleted,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value)
      return value
    },
    delete: async (key) => {
      deleted.push(key)
      values.delete(key)
      return true
    },
    clear: async () => {
      values.clear()
      return true
    }
  }
}

const createAuth = async ({ secureStorage = createSecureStorage(), storeActions = { set () {} } } = {}) => {
  const factory = await authPlugin.client.context(testContext({}))
  return factory(testContext({ secureStorage, storeActions }))
}

test('auth boot clears a rejected token and records the HTTP status', async () => {
  clearSessionToken()
  setSessionToken('rejected-token')
  const secureStorage = createSecureStorage({
    session_token: 'rejected-token',
    cached_session_identity: 'stale-cache'
  })
  const previousFetch = globalThis.fetch
  let request = null
  let storedUser = 'before'
  globalThis.fetch = async (url, options = {}) => {
    request = { url, options }
    return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }
  }
  try {
    const auth = await createAuth({
      secureStorage,
      storeActions: { set: (key, value) => { if (key === 'user') storedUser = value } }
    })
    const session = await auth.boot()
    assert.equal(session, null)
    assert.equal(auth.bootStatus(), 401)
    assert.equal(getSessionToken(), null)
    assert.deepEqual(secureStorage.deleted, ['session_token', 'account_username', 'cached_session_identity'])
    assert.equal(secureStorage.values.has('session_token'), false)
    assert.equal(secureStorage.values.has('cached_session_identity'), false)
    assert.equal(storedUser, null)
    assert.equal(request.url, '/api/v1/users/me')
    assert.equal(request.options.headers.authorization, 'Bearer rejected-token')
    assert.ok(request.options.signal instanceof AbortSignal)
  } finally {
    globalThis.fetch = previousFetch
    clearSessionToken()
  }
})

test('auth boot keeps the token on network failure for offline shell boot', async () => {
  clearSessionToken()
  setSessionToken('offline-token')
  const secureStorage = createSecureStorage({ session_token: 'offline-token' })
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
  try {
    const auth = await createAuth({ secureStorage })
    const session = await auth.boot()
    assert.equal(session, null)
    assert.equal(auth.bootStatus(), null)
    assert.equal(getSessionToken(), 'offline-token')
    assert.equal(secureStorage.values.get('session_token'), 'offline-token')
    assert.deepEqual(secureStorage.deleted, [])
  } finally {
    globalThis.fetch = previousFetch
    clearSessionToken()
  }
})


test('auth boot restores the cached identity offline and revalidates it', async () => {
  clearSessionToken()
  setSessionToken('cached-token')
  const secureStorage = createSecureStorage({ session_token: 'cached-token' })
  const previousFetch = globalThis.fetch
  let storedUser = null
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'user-cached', is_owner: true })
    })
    const online = await createAuth({
      secureStorage,
      storeActions: { set: (key, value) => { if (key === 'user') storedUser = value } }
    })
    const first = await online.boot()
    assert.equal(first.user_id, 'user-cached')
    assert.equal(online.isOfflineSession(), false)
    const cached = JSON.parse(secureStorage.values.get('cached_session_identity'))
    assert.equal(cached.version, 1)
    assert.equal(cached.session.user_id, 'user-cached')
    assert.equal(cached.session.is_owner, true)
    assert.ok(cached.tokenHash)

    clearSessionToken()
    storedUser = null
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
    const offline = await createAuth({
      secureStorage,
      storeActions: { set: (key, value) => { if (key === 'user') storedUser = value } }
    })
    const restored = await offline.boot()
    assert.equal(restored.user_id, 'user-cached')
    assert.equal(restored.id, 'user-cached')
    assert.equal(offline.isOfflineSession(), true)
    assert.equal(storedUser.user_id, 'user-cached')
    assert.equal(offline.bootStatus(), null)

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'user-cached', is_owner: true, roles: ['owner'] })
    })
    const updated = await offline.revalidate()
    assert.deepEqual(updated.roles, ['owner'])
    assert.equal(offline.isOfflineSession(), false)
    const refreshed = JSON.parse(secureStorage.values.get('cached_session_identity'))
    assert.deepEqual(refreshed.session.roles, ['owner'])
  } finally {
    globalThis.fetch = previousFetch
    clearSessionToken()
  }
})

test('auth boot uses the cached identity on a server failure and clears it on reauthorization rejection', async () => {
  clearSessionToken()
  setSessionToken('cached-token')
  const secureStorage = createSecureStorage({ session_token: 'cached-token' })
  const previousFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'user-cached' })
    })
    const online = await createAuth({ secureStorage })
    await online.boot()

    clearSessionToken()
    globalThis.fetch = async () => ({
      ok: false,
      status: 503,
      json: async () => ({})
    })
    const offline = await createAuth({ secureStorage })
    const restored = await offline.boot()
    assert.equal(restored.user_id, 'user-cached')
    assert.equal(offline.isOfflineSession(), true)
    assert.equal(offline.bootStatus(), 503)

    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: 'unauthorized' })
    })
    const rejected = await offline.revalidate()
    assert.equal(rejected, null)
    assert.equal(offline.isOfflineSession(), false)
    assert.equal(offline.session(), null)
    assert.equal(getSessionToken(), null)
    assert.equal(secureStorage.values.has('cached_session_identity'), false)
  } finally {
    globalThis.fetch = previousFetch
    clearSessionToken()
  }
})

test('auth boot ignores a cached identity that belongs to another token', async () => {
  clearSessionToken()
  setSessionToken('old-token')
  const secureStorage = createSecureStorage({ session_token: 'old-token' })
  const previousFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'user-old' })
    })
    const first = await createAuth({ secureStorage })
    await first.boot()

    clearSessionToken()
    secureStorage.values.set('session_token', 'new-token')
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
    const second = await createAuth({ secureStorage })
    const restored = await second.boot()
    assert.equal(restored, null)
    assert.equal(second.isOfflineSession(), false)
  } finally {
    globalThis.fetch = previousFetch
    clearSessionToken()
  }
})

test('legacy accounts fall back to the remembered username and backfill encrypted display', async () => {
  clearSessionToken()
  setSessionToken('legacy-token')
  const exportKey = crypto.getRandomValues(new Uint8Array(64))
  const secureStorage = createSecureStorage({
    session_token: 'legacy-token',
    'derived:identity_private_key': Buffer.from(exportKey).toString('base64url')
  })
  const previousFetch = globalThis.fetch
  const requests = []
  try {
    globalThis.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options })
      if (String(url) === '/api/v1/users/me' && (options.method ?? 'GET') === 'GET') {
        return { ok: true, status: 200, json: async () => ({ id: 'user-legacy' }) }
      }
      if (String(url) === '/api/v1/users/me' && options.method === 'PATCH') {
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      return { ok: false, status: 404, json: async () => ({}) }
    }
    const auth = await createAuth({ secureStorage })
    assert.equal(await auth.rememberUsername('grandalf', 'user-legacy'), true)
    const session = await auth.boot()
    assert.equal(session.displayName, 'grandalf')
    const deadline = Date.now() + 500
    while (Date.now() < deadline && !requests.some((call) => call.options?.method === 'PATCH')) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const patch = requests.find((call) => call.options?.method === 'PATCH')
    assert.ok(patch, 'legacy display name was backfilled')
    const body = JSON.parse(patch.options.body)
    assert.equal(typeof body.encrypted_display, 'string')
    assert.ok(body.encrypted_display.length > 20)
  } finally {
    globalThis.fetch = previousFetch
    clearSessionToken()
  }
})

test('auth logout and explicit session changes clear the cached identity', async () => {
  clearSessionToken()
  setSessionToken('cached-token')
  const secureStorage = createSecureStorage({ session_token: 'cached-token' })
  const previousFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'user-cached' })
    })
    const auth = await createAuth({ secureStorage })
    await auth.boot()
    assert.ok(secureStorage.values.has('cached_session_identity'))

    auth.setSession({ session_token: 'next-token', user_id: 'user-next' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(secureStorage.values.has('cached_session_identity'), false)

    await auth.revalidate()
    assert.ok(secureStorage.values.has('cached_session_identity'))
    await auth.logout()
    assert.equal(secureStorage.values.has('cached_session_identity'), false)
    assert.equal(getSessionToken(), null)
  } finally {
    globalThis.fetch = previousFetch
    clearSessionToken()
  }
})
