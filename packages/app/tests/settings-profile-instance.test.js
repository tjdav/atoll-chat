import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  installInstanceFetch,
  instanceDbKey,
  normalizeInstanceOrigin,
  resolveInstanceEndpoint,
  resolveInstanceUrl,
  validateInstance
} from '../src/lib/instance.js'

test('normalizeInstanceOrigin enforces https for remote hosts and allows http for localhost', () => {
  assert.equal(normalizeInstanceOrigin('chat.example.com'), 'https://chat.example.com')
  assert.equal(normalizeInstanceOrigin('https://chat.example.com/'), 'https://chat.example.com')
  assert.equal(normalizeInstanceOrigin('127.0.0.1:8080'), 'http://127.0.0.1:8080')
  assert.equal(normalizeInstanceOrigin('http://localhost:3001'), 'http://localhost:3001')

  assert.throws(() => normalizeInstanceOrigin('http://chat.example.com'), /must use https/)
  assert.throws(() => normalizeInstanceOrigin('ftp://chat.example.com'), /Unsupported protocol/)
  assert.throws(() => normalizeInstanceOrigin('javascript:alert(1)'), /Invalid server URL/)
  assert.throws(() => normalizeInstanceOrigin(''), /required/)
})

test('validateInstance probes /api/v1/capabilities and instanceDbKey namespaces per host', async () => {
  const seen = []
  const res = await validateInstance('chat.example.com', async (url) => {
    seen.push(url)
    return { ok: true, status: 200, json: async () => ({ version: '3.0.6' }) }
  })
  assert.equal(res.ok, true)
  assert.equal(res.origin, 'https://chat.example.com')
  assert.equal(seen[0], 'https://chat.example.com/api/v1/capabilities')

  await assert.rejects(
    () => validateInstance('chat.example.com', async () => ({ ok: false, status: 503 })),
    (err) => err.code === 'instance_unreachable'
  )
  await assert.rejects(
    () => validateInstance('chat.example.com', async () => { throw new TypeError('Failed to fetch') }),
    (err) => err.code === 'instance_unreachable'
  )
  await assert.rejects(
    () => validateInstance('http://chat.example.com'),
    (err) => err.code === 'invalid_instance'
  )

  assert.equal(instanceDbKey('https://chat.example.com', 'u1'), 'chat.example.com_u1')
  assert.equal(instanceDbKey('http://127.0.0.1:8080', 'u1'), '127.0.0.1_8080_u1')
})


test('resolveInstanceUrl routes server paths to the active instance and leaves assets local', () => {
  const options = { origin: 'http://127.0.0.1:8080', pageOrigin: 'https://localhost' }
  assert.equal(resolveInstanceUrl('/api/v1/rooms', options), 'http://127.0.0.1:8080/api/v1/rooms')
  assert.equal(resolveInstanceUrl('/ws/auth', options), 'http://127.0.0.1:8080/ws/auth')
  assert.equal(resolveInstanceUrl('/assets/app.js', options), '/assets/app.js')
  assert.equal(resolveInstanceUrl('https://elsewhere.example/api/v1/rooms', options), 'https://elsewhere.example/api/v1/rooms')
  assert.equal(
    resolveInstanceUrl('/api/v1/rooms', { origin: 'https://localhost', pageOrigin: 'https://localhost' }),
    '/api/v1/rooms'
  )
  assert.equal(resolveInstanceEndpoint('/ws/auth', 'http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/ws/auth')
  assert.equal(resolveInstanceEndpoint('https://other/ws/auth', 'http://127.0.0.1:8080'), 'https://other/ws/auth')
})

test('installInstanceFetch rewrites server fetches through the active instance', async () => {
  const seen = []
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  const hadMarker = Object.prototype.hasOwnProperty.call(globalThis, '__atollInstanceFetchInstalled')
  const markerValue = globalThis.__atollInstanceFetchInstalled
  const values = new Map([['atoll_instance_origin', 'http://127.0.0.1:8080']])
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)) }
  }
  try {
    delete globalThis.__atollInstanceFetchInstalled
    installInstanceFetch({
      pageOrigin: 'https://localhost',
      fetchImpl: async (url, init) => { seen.push([String(url), init]); return { ok: true } }
    })
    await globalThis.fetch('/api/v1/capabilities', { headers: { authorization: 'Bearer x' } })
    await globalThis.fetch('/assets/app.js')
    assert.deepEqual(seen, [
      ['http://127.0.0.1:8080/api/v1/capabilities', { headers: { authorization: 'Bearer x' } }],
      ['/assets/app.js', undefined]
    ])
  } finally {
    globalThis.fetch = originalFetch
    if (originalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalStorage
    if (hadMarker) globalThis.__atollInstanceFetchInstalled = markerValue
    else delete globalThis.__atollInstanceFetchInstalled
  }
})
