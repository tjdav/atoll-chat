import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  classifyInstanceOrigin,
  forgetInstance,
  getActiveInstance,
  getDevInstanceOrigin,
  installInstanceFetch,
  instanceDbKey,
  isLoopbackOrigin,
  listSavedInstances,
  normalizeInstanceOrigin,
  parseAtollIslandInput,
  parseCustomDomainInput,
  rememberInstance,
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


const memoryStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: (key) => { values.delete(key) },
    value: (key) => values.get(key) ?? null
  }
}

test('parseAtollIslandInput accepts slugs and atoll.chat hosts and rejects invalid/reserved names', () => {
  assert.deepEqual(parseAtollIslandInput('wake'), {
    mode: 'island',
    origin: 'https://wake.atoll.chat',
    host: 'wake.atoll.chat',
    slug: 'wake'
  })
  assert.deepEqual(parseAtollIslandInput(' WAKE.atoll.chat '), {
    mode: 'island',
    origin: 'https://wake.atoll.chat',
    host: 'wake.atoll.chat',
    slug: 'wake'
  })
  assert.equal(parseAtollIslandInput('https://my-island.atoll.chat/path').origin, 'https://my-island.atoll.chat')

  for (const bad of ['ab', '-wake', 'wake-', 'two words', 'a'.repeat(31), 'two.islands.atoll.chat', 'http://wake.atoll.chat']) {
    assert.throws(() => parseAtollIslandInput(bad), (err) => err.code === 'island_invalid', bad)
  }
  assert.throws(() => parseAtollIslandInput('chat.example.com'), (err) => err.code === 'island_custom_hint')
  assert.throws(() => parseAtollIslandInput('api'), (err) => err.code === 'island_reserved')
})

test('parseCustomDomainInput normalizes domains and returns islands for *.atoll.chat', () => {
  assert.deepEqual(parseCustomDomainInput('chat.example.com'), {
    mode: 'custom',
    origin: 'https://chat.example.com',
    host: 'chat.example.com'
  })
  assert.equal(
    parseCustomDomainInput('https://Chat.Example.com/login?next=1#frag').origin,
    'https://chat.example.com'
  )
  assert.equal(parseCustomDomainInput('wake.atoll.chat').mode, 'island')
  assert.equal(parseCustomDomainInput('https://wake.atoll.chat/').slug, 'wake')

  for (const bad of ['http://chat.example.com', 'chat.example.com:8443', 'not a domain', 'https://-bad.example.com']) {
    assert.throws(() => parseCustomDomainInput(bad), (err) => err.code === 'custom_invalid', bad)
  }
  assert.throws(() => parseCustomDomainInput('localhost'), (err) => err.code === 'loopback_disabled')
  assert.throws(() => parseCustomDomainInput('dev.localhost'), (err) => err.code === 'loopback_disabled')
  assert.throws(() => parseCustomDomainInput('api.atoll.chat'), (err) => err.code === 'island_reserved')
})

test('classifyInstanceOrigin identifies islands, custom domains, and development origins', () => {
  assert.equal(classifyInstanceOrigin('https://wake.atoll.chat'), 'island')
  assert.equal(classifyInstanceOrigin('https://chat.example.com'), 'custom')
  assert.equal(classifyInstanceOrigin('http://localhost:8080'), 'development')
  assert.equal(isLoopbackOrigin('http://127.0.0.1:8080'), true)
  assert.equal(isLoopbackOrigin('https://wake.atoll.chat'), false)
})

test('dev instance query is only honored on local dev page origins and only for loopback', () => {
  assert.equal(
    getDevInstanceOrigin({ pageOrigin: 'http://localhost:5173', search: '?instance=http://localhost:8080' }),
    'http://localhost:8080'
  )
  assert.equal(
    getDevInstanceOrigin({ pageOrigin: 'https://tauri.localhost', search: '?instance=localhost:8080' }),
    'http://localhost:8080'
  )
  assert.equal(
    getDevInstanceOrigin({ pageOrigin: 'https://wake.atoll.chat', search: '?instance=http://localhost:8080' }),
    ''
  )
  assert.equal(
    getDevInstanceOrigin({ pageOrigin: 'http://localhost:5173', search: '?instance=https://wake.atoll.chat' }),
    ''
  )
  assert.equal(getDevInstanceOrigin({ pageOrigin: 'http://localhost:5173', search: '' }), '')
})

test('saved instances are filtered per origin and exclude loopback', () => {
  const storage = memoryStorage()
  rememberInstance('https://chat.example.com', { localStorage: storage })
  rememberInstance('https://wake.atoll.chat', { localStorage: storage })
  rememberInstance('http://localhost:8080', { localStorage: storage })
  assert.deepEqual(listSavedInstances({ localStorage: storage }), [
    'https://wake.atoll.chat',
    'https://chat.example.com'
  ])
  forgetInstance('https://chat.example.com', { localStorage: storage })
  assert.deepEqual(listSavedInstances({ localStorage: storage }), ['https://wake.atoll.chat'])
})

test('getActiveInstance uses dev query, ignores stale loopback storage in production, and leaves native unset', () => {
  assert.equal(
    getActiveInstance({
      localStorage: memoryStorage({ atoll_instance_origin: 'https://chat.example.com' }),
      location: { origin: 'http://localhost:5173', search: '?instance=http://localhost:8080' },
      scope: {}
    }),
    'http://localhost:8080'
  )
  assert.equal(
    getActiveInstance({
      localStorage: memoryStorage({ atoll_instance_origin: 'http://localhost:9999' }),
      location: { origin: 'https://wake.atoll.chat', search: '' },
      scope: {}
    }),
    'https://wake.atoll.chat'
  )
  assert.equal(
    getActiveInstance({
      localStorage: memoryStorage(),
      location: { origin: 'https://localhost', search: '' },
      scope: { Capacitor: { isNativePlatform: () => true } }
    }),
    ''
  )
})
