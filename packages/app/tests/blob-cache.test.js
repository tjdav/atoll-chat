import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBlobCache } from '../src/lib/blob-cache.js'

const bytes = (length) => new Uint8Array(length)

test('retain stores bytes and creates one object URL per entry', () => {
  let created = 0
  const cache = createBlobCache({ createUrl: (value) => { created += 1; return `blob:${created}` } })

  const url = cache.retain('a', bytes(16), 'image/png')
  assert.equal(url, 'blob:1')
  assert.equal(cache.url('a'), 'blob:1')
  assert.equal(created, 1)
  assert.equal(cache.get('a').byteLength, 16)
  assert.deepEqual(cache.stats(), { entries: 1, bytes: 16, revoked: 0 })
})

test('referenced entries are never evicted; released entries are LRU-evicted', () => {
  const cache = createBlobCache({ maxEntries: 2, createUrl: (value) => `blob:${value.byteLength}` })

  cache.retain('a', bytes(1))
  cache.put('b', bytes(2))
  cache.get('a')
  cache.retain('c', bytes(3)) // over capacity; b is unreferenced so it goes

  assert.equal(cache.get('b'), null)
  assert.ok(cache.get('a'))
  assert.ok(cache.get('c'))

  cache.release('a')
  cache.release('c')
  cache.retain('d', bytes(4))
  assert.equal(cache.get('a'), null)
  assert.ok(cache.get('d'))
})

test('clear revokes every object URL', () => {
  const cache = createBlobCache()
  const originalRevoke = URL.revokeObjectURL
  const revoked = []
  URL.revokeObjectURL = (url) => revoked.push(url)
  try {
    cache.retain('a', bytes(1))
    cache.retain('b', bytes(1))
    cache.url('a')
    cache.url('b')
    cache.clear()
    assert.equal(revoked.length, 2)
    assert.deepEqual(cache.stats(), { entries: 0, bytes: 0, revoked: 2 })
  } finally {
    URL.revokeObjectURL = originalRevoke
  }
})
