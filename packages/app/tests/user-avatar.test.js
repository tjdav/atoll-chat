import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PURPOSE, bytesToBase64Url, encryptAttachment } from '../src/lib/c2sp.js'
import {
  USER_AVATAR_LIMITS,
  USER_AVATAR_PURPOSE,
  decodeUserProfile,
  deleteUserAvatar,
  encodeUserProfile,
  loadUserAvatar,
  uploadUserAvatar,
  validateUserAvatarSource
} from '../src/lib/profile/user-avatar.js'

test('user avatar profile payload round-trips and malformed input degrades safely', () => {
  const meta = {
    id: 'att-user-1',
    serverAttachmentId: 'att-user-1',
    inputKey: 'key',
    originalPlaintextSize: 123,
    encryptedSize: 65536,
    mimeType: 'image/avif',
    purpose: USER_AVATAR_PURPOSE,
    roomId: ''
  }
  assert.deepEqual(decodeUserProfile(encodeUserProfile({ avatarMeta: meta })), { avatarMeta: meta })
  assert.deepEqual(decodeUserProfile('not json'), { avatarMeta: null })
  assert.deepEqual(decodeUserProfile(''), { avatarMeta: null })
  assert.deepEqual(decodeUserProfile('{}'), { avatarMeta: null })
})

test('user avatar validation reuses the room avatar limits', () => {
  assert.equal(USER_AVATAR_LIMITS.size, 512)
  assert.equal(validateUserAvatarSource({ type: 'image/png', size: 1024, width: 256, height: 256 }).ok, true)
  assert.equal(validateUserAvatarSource({ type: 'image/png', size: 1024, width: 64, height: 64 }).ok, false)
  assert.equal(validateUserAvatarSource({ type: 'text/plain', size: 1024, width: 256, height: 256 }).ok, false)
  assert.equal(validateUserAvatarSource({ type: 'image/png', size: 21 * 1024 * 1024, width: 256, height: 256 }).ok, false)
})

test('uploadUserAvatar posts an encrypted multipart user-avatar attachment and returns its manifest', async () => {
  const originalFetch = globalThis.fetch
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
  const processed = {
    blob: new Blob([bytes], { type: 'image/avif' }),
    mimeType: 'image/avif',
    width: 512,
    height: 512,
    quality: 'transcoded'
  }
  let captured = null
  globalThis.fetch = async (url, options) => {
    captured = { url, options }
    return {
      ok: true,
      status: 201,
      json: async () => ({ id: 'att-user-1' })
    }
  }
  try {
    const meta = await uploadUserAvatar(new Blob([bytes], { type: 'image/png' }), {
      token: 'session-token',
      processAttachment: async () => processed
    })
    assert.equal(captured.url, '/api/v1/users/me/avatar')
    assert.equal(captured.options.method, 'POST')
    assert.equal(captured.options.headers.authorization, 'Bearer session-token')
    const form = captured.options.body
    assert.equal(form.get('content_type'), 'image/avif')
    assert.equal(form.get('claimed_id').length, 64)
    assert.equal(form.get('plaintext_size'), '65536')
    assert.equal(form.get('encrypted_size'), String(form.get('file').size))
    assert.equal(meta.id, 'att-user-1')
    assert.equal(meta.serverAttachmentId, 'att-user-1')
    assert.equal(meta.purpose, PURPOSE.USER_AVATAR)
    assert.equal(meta.roomId, '')
    assert.equal(meta.mimeType, 'image/avif')
    assert.equal(meta.originalPlaintextSize, bytes.length)
    assert.match(meta.inputKey, /^[A-Za-z0-9_-]+$/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('loadUserAvatar downloads and decrypts the user-avatar attachment', async () => {
  const originalFetch = globalThis.fetch
  const plaintext = new Uint8Array([9, 8, 7, 6, 5])
  const encrypted = await encryptAttachment(plaintext, {
    purpose: PURPOSE.USER_AVATAR,
    roomId: ''
  })
  const seen = []
  globalThis.fetch = async (url, options) => {
    seen.push([url, options])
    return {
      ok: true,
      arrayBuffer: async () => encrypted.ciphertext.buffer.slice(
        encrypted.ciphertext.byteOffset,
        encrypted.ciphertext.byteOffset + encrypted.ciphertext.byteLength
      )
    }
  }
  try {
    const meta = {
      id: 'att-load-user-1',
      serverAttachmentId: 'att-load-user-1',
      inputKey: bytesToBase64Url(encrypted.inputKey),
      originalPlaintextSize: encrypted.originalPlaintextSize,
      encryptedSize: encrypted.encryptedSize,
      mimeType: 'image/avif',
      purpose: PURPOSE.USER_AVATAR,
      roomId: ''
    }
    const url = await loadUserAvatar(meta, { token: 'session-token' })
    assert.match(url, /^blob:/)
    assert.equal(seen.length, 1)
    assert.equal(seen[0][0], '/api/v1/attachments/att-load-user-1')
    assert.equal(seen[0][1].headers.authorization, 'Bearer session-token')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('deleteUserAvatar sends an authenticated DELETE request', async () => {
  const originalFetch = globalThis.fetch
  let captured = null
  globalThis.fetch = async (url, options) => {
    captured = { url, options }
    return { ok: true, status: 204 }
  }
  try {
    assert.equal(await deleteUserAvatar({ token: 'session-token' }), true)
    assert.equal(captured.url, '/api/v1/users/me/avatar')
    assert.equal(captured.options.method, 'DELETE')
    assert.equal(captured.options.headers.authorization, 'Bearer session-token')
  } finally {
    globalThis.fetch = originalFetch
  }
})
