import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  instanceDbKey,
  normalizeInstanceOrigin,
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

  assert.equal(instanceDbKey('https://chat.example.com', 'u1'), 'chat.example.com_u1')
  assert.equal(instanceDbKey('http://127.0.0.1:8080', 'u1'), '127.0.0.1_8080_u1')
})
