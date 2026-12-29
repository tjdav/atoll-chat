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
  const factory = await authPlugin.client.context({})
  return factory({ secureStorage, storeActions })
}

test('auth boot clears a rejected token and records the HTTP status', async () => {
  clearSessionToken()
  setSessionToken('rejected-token')
  const secureStorage = createSecureStorage({ session_token: 'rejected-token' })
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
    assert.deepEqual(secureStorage.deleted, ['session_token'])
    assert.equal(secureStorage.values.has('session_token'), false)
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
