import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import cryptoPlugin from '../src/plugins/crypto-plugin.js'
import ktPlugin from '../src/plugins/kt-plugin.js'
import securityPlugin from '../src/plugins/security-plugin.js'

const ok = (body = {}) => ({ ok: true, status: 200, json: async () => body })

function stubFetch(responses) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return responses.shift() ?? ok()
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

test('MLS two-phase commit merges on 2xx', async () => {
  const api = (await cryptoPlugin.client.context(testContext({})))(testContext({}))
  const { calls, restore } = stubFetch([ok({ epoch: 1 }), ok()])
  try {
    const result = await api.commitPendingProposals('room-1', ['proposal-1'])
    assert.equal(result.status, 'merged')
    assert.deepEqual(calls.map((call) => call.url), [
      '/api/v1/rooms/room-1/mls/commit',
      '/api/v1/rooms/room-1/mls/commit/merge'
    ])
  } finally {
    restore()
  }
})

test('MLS commit on 409 clears, processes winner, and retries', async () => {
  const api = (await cryptoPlugin.client.context(testContext({})))(testContext({}))
  const conflict = { ok: false, status: 409, json: async () => ({ winner: 'remote-commit' }) }
  const { calls, restore } = stubFetch([conflict, ok(), ok({ epoch: 2 }), ok()])
  const winners = []
  try {
    const result = await api.commitPendingProposals('room-2', ['proposal-2'], (winner) => winners.push(winner))
    assert.equal(result.status, 'merged')
    assert.deepEqual(winners, [{ winner: 'remote-commit' }])
    assert.deepEqual(calls.map((call) => call.url), [
      '/api/v1/rooms/room-2/mls/commit',
      '/api/v1/rooms/room-2/mls/commit/clear',
      '/api/v1/rooms/room-2/mls/commit',
      '/api/v1/rooms/room-2/mls/commit/merge'
    ])
  } finally {
    restore()
  }
})

test('KT leaf hash prefixes 0x00 and internal hash prefixes 0x01', async () => {
  const api = ktPlugin.client.context(testContext({}))(testContext({}))
  const leaf = new Uint8Array([1, 2, 3])
  const left = new Uint8Array([4, 5])
  const right = new Uint8Array([6, 7])

  const prefixed = new Uint8Array([0x00, 1, 2, 3])
  const node = new Uint8Array([0x01, 4, 5, 6, 7])
  const expectedLeaf = new Uint8Array(await crypto.subtle.digest('SHA-256', prefixed))
  const expectedNode = new Uint8Array(await crypto.subtle.digest('SHA-256', node))

  assert.deepEqual([...await api.leafHash(leaf)], [...expectedLeaf])
  assert.deepEqual([...await api.internalHash(left, right)], [...expectedNode])
})

test('KT verifyLeaf compares against the server-computed hash', async () => {
  const api = ktPlugin.client.context(testContext({}))(testContext({}))
  const leaf = new Uint8Array([9, 8, 7])
  const hash = await api.leafHash(leaf)
  const hex = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert.equal(await api.verifyLeaf(leaf, hex), true)
  assert.equal(await api.verifyLeaf(leaf, '00'.repeat(32)), false)
})

test('security plugin derives a stable safety number and reports identity changes', async () => {
  const api = (await securityPlugin.client.context(testContext({})))(testContext({}))
  const publicKey = new Uint8Array(32).fill(7)
  const ownKey = new Uint8Array(32).fill(9)
  const first = await api.safetyNumber(publicKey, ownKey)
  const second = await api.safetyNumber(publicKey, ownKey)
  assert.equal(first, second)
  assert.equal(first.split(' ').length, 12)

  const controller = new AbortController()
  const changes = []
  api.onIdentityChange((info) => changes.push(info), controller.signal)
  api.identityChanged({ reason: 'password-change' })
  assert.deepEqual(changes, [{ reason: 'password-change' }])
})

test('MLS operations require CoreCrypto and fail closed with a clear error', async () => {
  const api = (await cryptoPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'user_1' }) }
  }))
  await assert.rejects(
    () => api.mlsSync.ensureKeyPackages({
      token: 'tok',
      clientId: 'client-web-123456',
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({}) })
    }),
    (error) => error?.code === 'corecrypto_unavailable' && /CoreCrypto/.test(error.message)
  )
  await assert.rejects(
    () => api.mlsSync.processPendingAdds({ roomId: 'room-1', token: 'tok', clientId: 'client-web-123456' }),
    (error) => error?.code === 'corecrypto_unavailable' && /CoreCrypto/.test(error.message)
  )
})
