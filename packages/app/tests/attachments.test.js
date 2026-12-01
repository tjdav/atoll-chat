import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  AttachmentTooLargeError,
  DEFAULT_BUCKETS,
  buildUploadForm,
  c2spOverhead,
  decryptAttachment,
  downloadRange,
  encryptAttachment,
  maxEncryptedSize,
  padToBucket,
  validateEncryptedSize
} from '../src/lib/c2sp.js'

test('padToBucket uses the smallest bucket and rejects files above the top bucket', () => {
  assert.equal(padToBucket(1), 65536)
  assert.equal(padToBucket(65536), 65536)
  assert.equal(padToBucket(65537), 524288)
  assert.equal(padToBucket(134217728), 134217728)
  assert.throws(() => padToBucket(134217729), AttachmentTooLargeError)
})

test('v3.0.6 size bound is plaintext + overhead + 256-byte tolerance', () => {
  const padded = 65536
  assert.equal(c2spOverhead(padded), 120)
  assert.equal(maxEncryptedSize(padded), 65912)
  assert.equal(validateEncryptedSize(padded, padded + 120), true)
  assert.equal(validateEncryptedSize(padded, padded + 120 + 256), true)
  assert.equal(validateEncryptedSize(padded, padded + 120 + 257), false)
})

test('C2SP encryption produces the documented header, length and claimed id', async () => {
  const original = new TextEncoder().encode('hello attachment')
  const encrypted = await encryptAttachment(original, { buckets: DEFAULT_BUCKETS })

  assert.equal(encrypted.paddedSize, 65536)
  assert.equal(encrypted.originalPlaintextSize, original.length)
  assert.equal(encrypted.chunkCount, 4)
  assert.equal(encrypted.encryptedSize, encrypted.ciphertext.byteLength)
  assert.equal(encrypted.encryptedSize, 65536 + 56 + 16 * 4)
  assert.equal(encrypted.noncePrefix.length, 7)
  assert.deepEqual([...encrypted.noncePrefix], [...encrypted.salt.slice(0, 7)])

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encrypted.ciphertext))
  const hex = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert.equal(encrypted.fileId, hex)
  assert.match(encrypted.fileId, /^[0-9a-f]{64}$/)
  assert.equal(validateEncryptedSize(encrypted.paddedSize, encrypted.encryptedSize), true)
})

test('multipart form uses the padded size and actual ciphertext length', async () => {
  const encrypted = await encryptAttachment(new Uint8Array([1, 2, 3]))
  const form = buildUploadForm(encrypted, { name: 'photo.png', type: 'image/png' })

  assert.equal(form.get('claimed_id'), encrypted.fileId)
  assert.equal(form.get('plaintext_size'), String(encrypted.paddedSize))
  assert.equal(form.get('encrypted_size'), String(encrypted.encryptedSize))
  const prefix = form.get('nonce_prefix').replace(/-/g, '+').replace(/_/g, '/')
  assert.equal(Buffer.from(prefix, 'base64').length, 7)
  assert.equal(form.get('content_type'), 'image/png')
})

test('ranged download sends a Range header with auth', async () => {
  const original = globalThis.fetch
  let seen
  globalThis.fetch = async (_url, options) => { seen = options; return { ok: true } }
  try {
    await downloadRange('abc123', 56, 16383, 'token')
    assert.equal(seen.headers.Range, 'bytes=56-16383')
    assert.equal(seen.headers.authorization, 'Bearer token')
  } finally {
    globalThis.fetch = original
  }
})

test('C2SP decryptAttachment round-trips original bytes and rejects tampered headers', async () => {
  const original = new TextEncoder().encode('Top secret C2SP payload for round-trip test!')
  const encrypted = await encryptAttachment(original)

  const decrypted = await decryptAttachment(encrypted.ciphertext, {
    inputKey: encrypted.inputKey,
    originalPlaintextSize: encrypted.originalPlaintextSize
  })
  assert.deepEqual([...decrypted], [...original])

  const tampered = encrypted.ciphertext.slice()
  tampered[25] ^= 0xff
  await assert.rejects(
    () => decryptAttachment(tampered, {
      inputKey: encrypted.inputKey,
      originalPlaintextSize: encrypted.originalPlaintextSize
    }),
    /commitment verification failed/i
  )
})
