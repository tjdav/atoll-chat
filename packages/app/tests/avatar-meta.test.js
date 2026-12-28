import assert from 'node:assert/strict'
import { test } from 'node:test'

import { USER_AVATAR_PURPOSE, normalizeUserAvatarMeta } from '../src/lib/profile/avatar-meta.js'

test('user avatar manifests normalize only the required bounded fields', () => {
  const normalized = normalizeUserAvatarMeta({
    id: 'att-1',
    inputKey: 'abc_DEF-123',
    originalPlaintextSize: 2048,
    mimeType: 'image/webp',
    purpose: 'something-else',
    roomId: 'room-1',
    extra: 'drop'
  })
  assert.deepEqual(normalized, {
    id: 'att-1',
    serverAttachmentId: 'att-1',
    inputKey: 'abc_DEF-123',
    originalPlaintextSize: 2048,
    mimeType: 'image/webp',
    purpose: USER_AVATAR_PURPOSE,
    roomId: ''
  })
})

test('malformed user avatar manifests are rejected', () => {
  assert.equal(normalizeUserAvatarMeta(null), null)
  assert.equal(normalizeUserAvatarMeta({ inputKey: 'k', originalPlaintextSize: 1, mimeType: 'image/png' }), null)
  assert.equal(normalizeUserAvatarMeta({ id: 'bad id', inputKey: 'k', originalPlaintextSize: 1, mimeType: 'image/png' }), null)
  assert.equal(normalizeUserAvatarMeta({ id: 'att', inputKey: '', originalPlaintextSize: 1, mimeType: 'image/png' }), null)
  assert.equal(normalizeUserAvatarMeta({ id: 'att', inputKey: 'k', originalPlaintextSize: 0, mimeType: 'image/png' }), null)
  assert.equal(normalizeUserAvatarMeta({ id: 'att', inputKey: 'k', originalPlaintextSize: 1, mimeType: 'text/plain' }), null)
})
