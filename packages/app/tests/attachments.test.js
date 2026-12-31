import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  AttachmentTooLargeError,
  DEFAULT_BUCKETS,
  PURPOSE,
  buildUploadForm,
  c2spOverhead,
  decryptAttachment,
  downloadRange,
  encryptAttachment,
  maxEncryptedSize,
  padToBucket,
  requiredEncryptedEnd,
  selectAttachmentBuckets,
  translateRange,
  validateEncryptedSize,
  xorNonce
} from '../src/lib/c2sp.js'

test('padToBucket uses the smallest bucket and rejects files above the top bucket', () => {
  assert.equal(padToBucket(1), 65536)
  assert.equal(padToBucket(65536), 65536)
  assert.equal(padToBucket(65537), 524288)
  assert.equal(padToBucket(524289), 2097152)
  assert.equal(padToBucket(2097152), 2097152)
  assert.equal(padToBucket(2097153), 4194304)
  assert.equal(padToBucket(134217728), 134217728)
  assert.throws(() => padToBucket(134217729), AttachmentTooLargeError)
})

test('selectAttachmentBuckets uses server-advertised buckets filtered by room limit', () => {
  const advertised = [65536, 524288, 2097152, 4194304]
  assert.deepEqual(selectAttachmentBuckets(advertised), advertised)
  assert.deepEqual(selectAttachmentBuckets(advertised, 65536), [])
  assert.deepEqual(selectAttachmentBuckets(advertised, 524288), [65536])
  assert.deepEqual(selectAttachmentBuckets(advertised, 524288 + c2spOverhead(524288)), [65536, 524288])
  assert.deepEqual(selectAttachmentBuckets([524288, 65536, 524288, 0, -1, 'bad']), [65536, 524288])
  assert.deepEqual(selectAttachmentBuckets(undefined), [...DEFAULT_BUCKETS])
  assert.deepEqual(selectAttachmentBuckets([], 1048576), [65536, 524288])
})

test('requiredEncryptedEnd only covers chunks up to the original plaintext size', () => {
  const stride = 16384 + 16
  assert.equal(requiredEncryptedEnd(1, 65536, 65536 + 56 + 16 * 4).end, 56 + stride - 1)
  assert.equal(requiredEncryptedEnd(16384, 65536, 65536 + 56 + 16 * 4).end, 56 + stride - 1)
  assert.equal(requiredEncryptedEnd(16385, 65536, 65536 + 56 + 16 * 4).end, 56 + 2 * stride - 1)
  assert.equal(requiredEncryptedEnd(1, 65536, 56 + stride).end, 56 + stride - 1)
  assert.equal(requiredEncryptedEnd(undefined, 65536).chunks, 4)
  assert.equal(requiredEncryptedEnd(undefined, undefined, 200).end, 199)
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

test('C2SP decryptAttachment preserves order across parallel chunk batches and accepts a required-chunks prefix', async () => {
  const original = new Uint8Array(70_000).map((_, index) => index % 251)
  const encrypted = await encryptAttachment(original, { buckets: [131072] })
  const required = requiredEncryptedEnd(original.byteLength, encrypted.paddedSize, encrypted.encryptedSize)
  const prefix = encrypted.ciphertext.slice(0, required.end + 1)
  const decrypted = await decryptAttachment(prefix, {
    inputKey: encrypted.inputKey,
    originalPlaintextSize: original.byteLength
  })
  assert.deepEqual(decrypted, original)
})

test('the KDF binds purpose and room: a mismatched context fails commitment verification', async () => {
  const plaintext = crypto.getRandomValues(new Uint8Array(1024))
  const encrypted = await encryptAttachment(plaintext, {
    purpose: PURPOSE.ROOM_AVATAR,
    roomId: 'room-1'
  })

  const decrypted = await decryptAttachment(encrypted.ciphertext, {
    inputKey: encrypted.inputKey,
    originalPlaintextSize: plaintext.length,
    purpose: PURPOSE.ROOM_AVATAR,
    roomId: 'room-1'
  })
  assert.deepEqual(decrypted.slice(0, plaintext.length), plaintext)

  await assert.rejects(
    () => decryptAttachment(encrypted.ciphertext, {
      inputKey: encrypted.inputKey,
      originalPlaintextSize: plaintext.length,
      purpose: PURPOSE.MESSAGE,
      roomId: 'room-1'
    }),
    /commitment verification failed/i
  )
  await assert.rejects(
    () => decryptAttachment(encrypted.ciphertext, {
      inputKey: encrypted.inputKey,
      originalPlaintextSize: plaintext.length,
      purpose: PURPOSE.ROOM_AVATAR,
      roomId: 'room-2'
    }),
    /commitment verification failed/i
  )
})

test('the per-chunk nonce XORs the counter into the last four bytes', () => {
  const base = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 0xf0, 0xe0, 0xd0, 0xc0])
  assert.deepEqual([...xorNonce(base, 0)], [...base])
  assert.deepEqual([...xorNonce(base, 1)], [1, 2, 3, 4, 5, 6, 7, 8, 0xf0, 0xe0, 0xd0, 0xc1])
  assert.deepEqual([...xorNonce(base, 0x01020304)], [1, 2, 3, 4, 5, 6, 7, 8, 0xf1, 0xe2, 0xd3, 0xc4])
  assert.deepEqual([...base], [1, 2, 3, 4, 5, 6, 7, 8, 0xf0, 0xe0, 0xd0, 0xc0])
})

test('translateRange maps plaintext ranges onto the encrypted layout', () => {
  const header = 56
  const stride = 16384 + 16
  assert.deepEqual(translateRange(0, 10), {
    encryptedStart: header,
    encryptedEnd: header + stride - 1,
    startChunk: 0,
    endChunk: 0
  })
  assert.deepEqual(translateRange(16384, 16384 * 2 + 5), {
    encryptedStart: header + stride,
    encryptedEnd: header + 3 * stride - 1,
    startChunk: 1,
    endChunk: 2
  })
})
