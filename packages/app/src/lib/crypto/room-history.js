/**
 * Portable room-history ciphertext envelope.
 *
 * Messages keep their MLS ciphertext as the primary wire payload. An extra
 * AES-GCM copy encrypted under a key derived from the room RMK lets the
 * user's other devices decrypt history even when they lack that device's MLS
 * group state. The envelope is versioned and backward-compatible: raw MLS
 * ciphertext is still accepted by decrypt paths.
 */
import { deriveRoomHistoryKey } from './rmk.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const MAGIC = new Uint8Array([0x41, 0x54, 0x56, 0x32, 0x3a]) // "ATV2:"

const toBase64 = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

const toBase64Url = (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const fromBase64Any = (value) => {
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))
}

const coerceBytes = (input) => {
  if (typeof input === 'string') {
    try { return fromBase64Any(input) } catch { return null }
  }
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (Array.isArray(input)) return new Uint8Array(input)
  return null
}

const hasMagic = (bytes) => {
  if (!bytes || bytes.length < MAGIC.length) return false
  for (let i = 0; i < MAGIC.length; i += 1) {
    if (bytes[i] !== MAGIC[i]) return false
  }
  return true
}

async function historyCryptoKey(rmk, usage) {
  const raw = deriveRoomHistoryKey(rmk)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [usage])
}

/** Encrypts a plaintext copy under the room RMK-derived history key. */
export async function encryptRoomHistoryCopy(rmk, plaintext, roomId = '') {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = typeof plaintext === 'string' ? encoder.encode(plaintext) : plaintext
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(`room-history:${String(roomId ?? '')}`) },
    await historyCryptoKey(rmk, 'encrypt'),
    data
  ))
  return { iv: toBase64Url(iv), ct: toBase64Url(ciphertext) }
}

/** Decrypts the RMK-encrypted history copy. */
export async function decryptRoomHistoryCopy(rmk, copy, roomId = '') {
  if (!copy?.iv || !copy?.ct) throw new Error('Invalid history copy')
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64Any(copy.iv), additionalData: encoder.encode(`room-history:${String(roomId ?? '')}`) },
    await historyCryptoKey(rmk, 'decrypt'),
    fromBase64Any(copy.ct)
  )
  return decoder.decode(plaintext)
}

/** Builds the binary envelope bytes (magic + JSON). */
export function packRoomEnvelope(mlsCiphertext, history) {
  const payload = encoder.encode(JSON.stringify({ v: 2, m: mlsCiphertext, h: history }))
  const out = new Uint8Array(MAGIC.length + payload.length)
  out.set(MAGIC, 0)
  out.set(payload, MAGIC.length)
  return out
}

/** Encodes an envelope for the server's standard-base64 ciphertext field. */
export function encodeRoomEnvelopeBase64(mlsCiphertext, history) {
  return toBase64(packRoomEnvelope(mlsCiphertext, history))
}

/** Returns `{ mls, history }` when input is an envelope, else null. */
export function decodeRoomEnvelope(input) {
  const bytes = coerceBytes(input)
  if (!hasMagic(bytes)) return null
  try {
    const parsed = JSON.parse(decoder.decode(bytes.subarray(MAGIC.length)))
    if (!parsed || parsed.v !== 2 || typeof parsed.m !== 'string') return null
    return { mls: parsed.m, history: parsed.h ?? null }
  } catch {
    return null
  }
}
