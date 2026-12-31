export const CHUNK_SIZE = 16384
export const TAG_SIZE = 16
export const HEADER_SIZE = 56
const encoder = new TextEncoder()

export const DEFAULT_BUCKETS = Object.freeze([
  65536, 524288, 2097152, 4194304, 16777216, 33554432, 67108864, 134217728
])

export const PURPOSE = Object.freeze({
  MESSAGE: 'message',
  ROOM_AVATAR: 'room-avatar',
  USER_AVATAR: 'user-avatar',
  SESSION_ICON: 'session-icon',
  STICKER: 'sticker'
})

export class AttachmentTooLargeError extends Error {
  constructor(size, topBucket) {
    super(`File of ${size} bytes exceeds the standard upload ceiling of ${topBucket} bytes; use P2P`)
    this.name = 'AttachmentTooLargeError'
    this.size = size
    this.topBucket = topBucket
  }
}

export function padToBucket(size, buckets = DEFAULT_BUCKETS) {
  for (const bucket of buckets) {
    if (size <= bucket) return bucket
  }
  throw new AttachmentTooLargeError(size, buckets[buckets.length - 1] ?? 0)
}

/**
 * Picks the upload padding ladder for a server: the capabilities list when
 * advertised, otherwise the client defaults, filtered by the room's limit.
 */
export function selectAttachmentBuckets(advertised, maxFileSize = null) {
  const source = Array.isArray(advertised)
    ? advertised.map((value) => Number(value))
    : []
  const normalized = source
    .filter((value) => Number.isSafeInteger(value) && value > 0)
    .sort((a, b) => a - b)
    .filter((value, index, list) => index === 0 || value !== list[index - 1])
  const base = normalized.length > 0 ? normalized : [...DEFAULT_BUCKETS]
  const limit = Number(maxFileSize)
  if (!Number.isSafeInteger(limit) || limit <= 0) return base
  // The room limit applies to the full encrypted payload, so include the
  // C2SP header and per-chunk authentication tags when choosing a bucket.
  return base.filter((value) => value + c2spOverhead(value) <= limit)
}

/** Inclusive encrypted end byte needed to decrypt the original plaintext. */
export function requiredEncryptedEnd(originalPlaintextSize, paddedSize, encryptedSize) {
  const original = Number(originalPlaintextSize)
  const padded = Number(paddedSize)
  const encrypted = Number(encryptedSize)
  const plaintext = Number.isSafeInteger(original) && original > 0
    ? original
    : (Number.isSafeInteger(padded) && padded > 0 ? padded : null)
  if (plaintext == null) {
    return {
      end: Number.isSafeInteger(encrypted) && encrypted > 0 ? encrypted - 1 : 0,
      chunks: null
    }
  }
  const chunks = Math.max(1, Math.ceil(plaintext / CHUNK_SIZE))
  const computedEnd = HEADER_SIZE + chunks * (CHUNK_SIZE + TAG_SIZE) - 1
  const end = Number.isSafeInteger(encrypted) && encrypted > 0
    ? Math.min(computedEnd, encrypted - 1)
    : computedEnd
  return { end, chunks }
}

export function c2spOverhead(paddedSize) {
  return HEADER_SIZE + TAG_SIZE * Math.ceil(paddedSize / CHUNK_SIZE)
}

export function maxEncryptedSize(paddedSize, tolerance = 256) {
  return paddedSize + c2spOverhead(paddedSize) + tolerance
}

export function validateEncryptedSize(paddedSize, encryptedSize, tolerance = 256) {
  return encryptedSize >= paddedSize && encryptedSize <= maxEncryptedSize(paddedSize, tolerance)
}

const concat = (...parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}

const toHex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export const fromBase64Url = (str) => {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4)
  const bin = atob(padded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

export const bytesToBase64Url = toBase64Url

/** XOR the last 4 bytes of the base nonce with the chunk counter. */
export const xorNonce = (baseNonce, counter) => {
  const nonce = baseNonce.slice()
  const counterBytes = new Uint8Array(4)
  new DataView(counterBytes.buffer).setUint32(0, counter >>> 0, false)
  for (let i = 0; i < 4; i += 1) {
    nonce[baseNonce.length - 4 + i] ^= counterBytes[i]
  }
  return nonce
}

const c2spInfo = (salt, purpose, roomId) => concat(
  encoder.encode('c2sp.org/chunked-encryption@v1+'),
  encoder.encode('AEAD_AES_256_GCM'),
  new Uint8Array([0]),
  salt,
  encoder.encode('attachment'),
  new Uint8Array([0]),
  encoder.encode(purpose),
  new Uint8Array([0]),
  encoder.encode(roomId)
)

/** Translate a plaintext byte range to the encrypted byte range (v3.0.6 56-byte header). */
export function translateRange(plaintextStart, plaintextEnd) {
  const ENCRYPTED_CHUNK_SIZE = CHUNK_SIZE + TAG_SIZE
  const startChunk = Math.floor(plaintextStart / CHUNK_SIZE)
  const endChunk = Math.floor(plaintextEnd / CHUNK_SIZE)
  return {
    encryptedStart: HEADER_SIZE + startChunk * ENCRYPTED_CHUNK_SIZE,
    encryptedEnd: HEADER_SIZE + (endChunk + 1) * ENCRYPTED_CHUNK_SIZE - 1,
    startChunk,
    endChunk
  }
}

/** Encrypt an attachment with C2SP chunk layout and bucket-aligned plaintext. */
export async function encryptAttachment(originalPlaintext, options = {}) {
  const { buckets = DEFAULT_BUCKETS, purpose = 'message', roomId = '' } = options
  const paddedSize = padToBucket(originalPlaintext.length, buckets)
  const padded = new Uint8Array(paddedSize)
  padded.set(originalPlaintext)

  const salt = crypto.getRandomValues(new Uint8Array(24))
  const inputKey = crypto.getRandomValues(new Uint8Array(32))
  const ikm = await crypto.subtle.importKey('raw', inputKey, 'HKDF', false, ['deriveBits'])
  const material = new Uint8Array(await crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: c2spInfo(salt, purpose, roomId)
  }, ikm, (32 + 12 + 32) * 8))

  const fileKey = material.slice(0, 32)
  const baseNonce = material.slice(32, 44)
  const commitment = material.slice(44, 76)

  const header = concat(salt, commitment) // 24 + 32 = 56 bytes
  const key = await crypto.subtle.importKey('raw', fileKey, 'AES-GCM', false, ['encrypt'])
  const chunks = []
  const chunkCount = Math.ceil(paddedSize / CHUNK_SIZE)
  for (let index = 0; index < chunkCount; index += 1) {
    const chunk = padded.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE)
    chunks.push(new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: xorNonce(baseNonce, index), tagLength: 128 }, key, chunk
    )))
  }

  const ciphertext = concat(header, ...chunks)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext))

  return {
    ciphertext,
    fileId: toHex(digest),
    inputKey,
    salt,
    paddedSize,
    originalPlaintextSize: originalPlaintext.length,
    chunkCount,
    noncePrefix: salt.slice(0, 7),
    baseCounter: 0,
    encryptedSize: ciphertext.byteLength,
    purpose,
    roomId
  }
}

/** Decrypt a C2SP-encrypted attachment, verifying header commitment and removing bucket padding. */
export async function decryptAttachment(ciphertext, options = {}) {
  const { inputKey, originalPlaintextSize, purpose = 'message', roomId = '' } = options
  const bytes = ciphertext instanceof Uint8Array ? ciphertext : new Uint8Array(ciphertext)
  if (bytes.byteLength < HEADER_SIZE + TAG_SIZE) {
    throw new Error('C2SP ciphertext is truncated')
  }
  const keyBytes = typeof inputKey === 'string' ? fromBase64Url(inputKey) : inputKey
  const salt = bytes.slice(0, 24)
  const commitment = bytes.slice(24, HEADER_SIZE)

  const ikm = await crypto.subtle.importKey('raw', keyBytes, 'HKDF', false, ['deriveBits'])
  const material = new Uint8Array(await crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: c2spInfo(salt, purpose, roomId)
  }, ikm, (32 + 12 + 32) * 8))

  const fileKey = material.slice(0, 32)
  const baseNonce = material.slice(32, 44)
  const expectedCommitment = material.slice(44, 76)

  let diff = 0
  for (let i = 0; i < 32; i += 1) diff |= commitment[i] ^ expectedCommitment[i]
  if (diff !== 0) {
    throw new Error('C2SP commitment verification failed')
  }

  const key = await crypto.subtle.importKey('raw', fileKey, 'AES-GCM', false, ['decrypt'])
  const encryptedChunkStride = CHUNK_SIZE + TAG_SIZE
  const body = bytes.slice(HEADER_SIZE)
  const chunkCount = Math.ceil(body.byteLength / encryptedChunkStride)
  // WebCrypto dispatches decryption off the main thread; run a bounded batch
  // in parallel so large videos finish without serialising every chunk.
  const concurrency = 4
  const plainChunks = new Array(chunkCount)
  for (let batchStart = 0; batchStart < chunkCount; batchStart += concurrency) {
    const batchEnd = Math.min(chunkCount, batchStart + concurrency)
    await Promise.all(Array.from({ length: batchEnd - batchStart }, async (_, offset) => {
      const index = batchStart + offset
      const slice = body.slice(index * encryptedChunkStride, (index + 1) * encryptedChunkStride)
      plainChunks[index] = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: xorNonce(baseNonce, index), tagLength: 128 }, key, slice
      ))
    }))
  }

  const paddedPlaintext = concat(...plainChunks)
  if (typeof originalPlaintextSize === 'number' && originalPlaintextSize >= 0) {
    return paddedPlaintext.slice(0, originalPlaintextSize)
  }
  return paddedPlaintext
}

/** V2-81 multipart fields — plaintext_size is the padded bucket value. */
export function buildUploadForm(encrypted, file) {
  const form = new FormData()
  form.append('file', new Blob([encrypted.ciphertext]), file.name)
  form.append('claimed_id', encrypted.fileId)
  form.append('plaintext_size', String(encrypted.paddedSize))
  form.append('encrypted_size', String(encrypted.encryptedSize))
  form.append('chunk_size', String(CHUNK_SIZE))
  form.append('chunk_count', String(encrypted.chunkCount))
  form.append('nonce_prefix', toBase64Url(encrypted.noncePrefix))
  form.append('base_counter', String(encrypted.baseCounter))
  form.append('content_type', file.type || 'application/octet-stream')
  return form
}

/** V2-82 ranged download — returns the Response so callers can read Content-Range. */
export function downloadRange(fileId, start, end, authToken, options = {}) {
  return fetch(`/api/v1/attachments/${encodeURIComponent(fileId)}`, {
    headers: {
      Range: `bytes=${start}-${end}`,
      authorization: `Bearer ${authToken}`
    },
    ...(options.signal ? { signal: options.signal } : {})
  })
}
