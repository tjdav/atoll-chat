import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  KEY_PACKAGE_LOW_WATER,
  KEY_PACKAGE_ROTATION_MS,
  KEY_PACKAGE_TARGET,
  ensureKeyPackages,
  keyPackageCountForClient
} from '../src/lib/crypto/mls-sync.js'
import { createTestCoreCryptoEngine } from './helpers/corecrypto-node.js'
import { createMemoryKv } from './helpers/memory-kv.js'

const DAY = 24 * 60 * 60 * 1000
const CLIENT = 'client_a_123456789'

const createMeta = () => {
  const values = new Map()
  return {
    values,
    get: (key) => values.get(key) ?? null,
    put: (key, value) => { values.set(key, value) }
  }
}

const createFetch = ({ count = 0, upload = (calls) => ({ ok: true, status: 201, json: async () => ({ uploaded: calls.at(-1)?.body?.packages?.length ?? 0 }) }), remove = () => ({ ok: true, status: 200, json: async () => ({ deleted: 3 }) }) } = {}) => {
  const calls = []
  const fetchFn = async (url, options = {}) => {
    const method = options.method ?? 'GET'
    calls.push({ url, method, body: options.body ? JSON.parse(options.body) : null })
    if (url === '/api/v1/keypackages/count') {
      return { ok: true, status: 200, json: async () => ({ total: count, by_client: { [CLIENT]: count } }) }
    }
    if (url === '/api/v1/keypackages' && method === 'POST') return upload(calls)
    if (url === '/api/v1/keypackages' && method === 'DELETE') return remove(calls)
    return { ok: false, status: 404, json: async () => ({}) }
  }
  return { fetchFn, calls }
}

let sharedMlsPromise = null
const sharedMls = () => {
  sharedMlsPromise ??= createTestCoreCryptoEngine({ userId: 'u-1', clientId: CLIENT })
  return sharedMlsPromise
}

const run = async (options = {}) => ensureKeyPackages({
  mls: await sharedMls(),
  meta: createMeta(),
  userId: 'u-1',
  clientId: CLIENT,
  token: 'token',
  targetCount: 4,
  lowWater: 2,
  sleep: async () => {},
  ...options
})

test('documented lifecycle defaults are exported', () => {
  assert.equal(KEY_PACKAGE_TARGET, 20)
  assert.equal(KEY_PACKAGE_LOW_WATER, 5)
  assert.equal(KEY_PACKAGE_ROTATION_MS, 30 * DAY)
})

test('a fresh device uploads the target and starts the rotation clock', async () => {
  const meta = createMeta()
  const { fetchFn, calls } = createFetch({ count: 0 })
  const result = await run({ meta, fetchFn, now: 1000 })
  assert.equal(result.uploaded, 4)
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1)
  assert.equal(calls.find((call) => call.method === 'POST').body.packages.length, 4)
  assert.equal(meta.values.get('key_packages_rotated_at'), '1000')
})

test('the pool is only topped up below the low-water mark', async () => {
  const meta = createMeta()
  meta.put('key_packages_rotated_at', '1000')

  const healthy = createFetch({ count: 6 })
  const noop = await run({ meta, fetchFn: healthy.fetchFn, now: 2000 })
  assert.equal(noop.uploaded, 0)
  assert.equal(healthy.calls.filter((call) => call.method === 'POST').length, 0)

  const low = createFetch({ count: 1 })
  const topped = await run({ meta, fetchFn: low.fetchFn, now: 2000 })
  assert.equal(topped.uploaded, 3)
  assert.equal(low.calls.find((call) => call.method === 'POST').body.packages.length, 3)
})

test('an explicit minCount keeps the fill-when-below behavior', async () => {
  const meta = createMeta()
  const { fetchFn, calls } = createFetch({ count: 1 })
  const result = await run({ meta, fetchFn, minCount: 3, now: 1000 })
  assert.equal(result.uploaded, 2)
  assert.equal(calls.find((call) => call.method === 'POST').body.packages.length, 2)
  // Once the pool holds 3, nothing more is uploaded.
  const filled = createFetch({ count: 3 })
  const again = await run({ meta, fetchFn: filled.fetchFn, minCount: 3, now: 2000 })
  assert.equal(again.uploaded, 0)
  assert.equal(filled.calls.filter((call) => call.method === 'POST').length, 0)
})

test('packages rotate after 30 days: upload first, then delete the old ones', async () => {
  const meta = createMeta()
  const old = 1000
  meta.put('key_packages_rotated_at', String(old))
  const now = old + 31 * DAY
  const { fetchFn, calls } = createFetch({ count: 4 })

  const result = await run({ meta, fetchFn, now })
  assert.equal(result.rotated, true)
  assert.equal(result.deleted, 3)
  assert.equal(meta.values.get('key_packages_rotated_at'), String(now))

  const methods = calls.map((call) => `${call.method} ${call.url}`)
  assert.deepEqual(methods, [
    'GET /api/v1/keypackages/count',
    'POST /api/v1/keypackages',
    'DELETE /api/v1/keypackages'
  ])
  // The cutoff is the rotation start: only older packages are deleted.
  const deleteCall = calls.find((call) => call.method === 'DELETE')
  assert.equal(deleteCall.body.client_id, CLIENT)
  assert.equal(new Date(deleteCall.body.before).getTime(), now)
})

test('quota pressure deletes before uploading', async () => {
  const meta = createMeta()
  meta.put('key_packages_rotated_at', '1000')
  const { fetchFn, calls } = createFetch({ count: 49 })
  await run({ meta, fetchFn, now: 1000 + 31 * DAY })
  assert.deepEqual(calls.map((call) => call.method), ['GET', 'DELETE', 'POST', 'DELETE'])
})

test('a failed upload is retried three times and never deletes or re-clocks', async () => {
  const meta = createMeta()
  meta.put('key_packages_rotated_at', '1000')
  const sleeps = []
  let attempts = 0
  const { fetchFn, calls } = createFetch({
    count: 4,
    upload: () => {
      attempts += 1
      return { ok: false, status: 500, json: async () => ({}) }
    }
  })

  await assert.rejects(run({
    meta,
    fetchFn,
    now: 1000 + 31 * DAY,
    sleep: async (ms) => { sleeps.push(ms) }
  }), /upload failed/i)

  assert.equal(attempts, 3)
  assert.deepEqual(sleeps, [250, 500])
  assert.equal(calls.filter((call) => call.method === 'DELETE').length, 0)
  assert.equal(meta.values.get('key_packages_rotated_at'), '1000')
})

test('a quota error is not retried and a count failure skips work', async () => {
  const meta = createMeta()
  meta.put('key_packages_rotated_at', '1000')
  let attempts = 0
  const quota = createFetch({
    count: 4,
    upload: () => {
      attempts += 1
      return { ok: false, status: 409, json: async () => ({}) }
    }
  })
  await assert.rejects(run({ meta, fetchFn: quota.fetchFn, now: 1000 + 31 * DAY }), /409/)
  assert.equal(attempts, 1)

  const failingCount = async () => ({ ok: false, status: 503, json: async () => ({}) })
  assert.deepEqual(await run({ meta, fetchFn: failingCount }), { uploaded: 0, reason: 'count_failed' })
})

test('a client missing from by_client counts as zero, not the user total', async () => {
  assert.equal(keyPackageCountForClient({ total: 20, by_client: { 'other-device': 20 } }, CLIENT), 0)
  assert.equal(keyPackageCountForClient({ total: 20, by_client: { [CLIENT]: 3, other: 17 } }, CLIENT), 3)
  assert.deepEqual(
    keyPackageCountForClient({ devices: [{ client_id: CLIENT, unconsumed_count: 2 }] }, CLIENT),
    2
  )
  assert.equal(keyPackageCountForClient({ devices: [{ client_id: 'other', unconsumed_count: 2 }] }, CLIENT), 0)
  assert.equal(keyPackageCountForClient({ total: 5 }, CLIENT), 5)

  const meta = createMeta()
  meta.put('key_packages_rotated_at', '1000')
  const calls = []
  const fetchFn = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null })
    if (url === '/api/v1/keypackages/count') {
      return { ok: true, status: 200, json: async () => ({ total: 20, by_client: { 'other-device': 20 } }) }
    }
    if (url === '/api/v1/keypackages' && options.method === 'POST') {
      return { ok: true, status: 201, json: async () => ({ uploaded: 4 }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const result = await run({ meta, fetchFn, now: 2000 })
  assert.equal(result.uploaded, 4)
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1)
})

test('no token, client id or fetch means no work', async () => {
  assert.deepEqual(await ensureKeyPackages({ mls: await sharedMls() }), { uploaded: 0, reason: 'unavailable' })
  assert.deepEqual(await run({ token: null }), { uploaded: 0, reason: 'unavailable' })
  assert.deepEqual(await run({ clientId: null }), { uploaded: 0, reason: 'unavailable' })
})
