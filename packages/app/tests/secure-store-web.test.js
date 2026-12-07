import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createWebSecureStore, openRecord, sealRecord } from '../src/lib/storage/secure-store-web.js'

test('sealed records round-trip and reject the wrong key', async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const other = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])

  const record = await sealRecord(key, 'session-token-value')
  assert.equal(typeof record.iv, 'string')
  assert.equal(typeof record.ct, 'string')
  assert.ok(!JSON.stringify(record).includes('session-token-value'))

  assert.equal(await openRecord(key, record), 'session-token-value')
  await assert.rejects(() => openRecord(other, record))
})

test('without IndexedDB the store falls back to memory', async () => {
  const store = createWebSecureStore({ indexedDB: undefined })
  assert.equal(store.backend, 'memory')
  assert.equal(await store.get('missing'), null)
  await store.set('a', 'one')
  await store.set('b', 'two')
  assert.equal(await store.get('a'), 'one')
  await store.delete('a')
  assert.equal(await store.get('a'), null)
  await store.clear()
  assert.equal(await store.get('b'), null)
})
