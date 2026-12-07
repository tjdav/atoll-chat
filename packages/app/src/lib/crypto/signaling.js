/**
 * Call and session signaling envelopes (client spec §3.11, §3.12).
 *
 * Call signals are encrypted with a per-call key that is wrapped to each
 * participant's ephemeral X25519 key. Session signals are encrypted with an
 * RMK-derived key and signed with the sender's Ed25519 identity key.
 */
import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toBytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (typeof value !== 'string') return new Uint8Array(value)
  let base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4 !== 0) base64 += '='
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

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

const aad = (...parts) => encoder.encode(parts.map((part) => part ?? '').join(''))

const deriveCallKey = (sharedSecret) => hkdf(sha256, sharedSecret, undefined, encoder.encode('call-signaling-v1'), 32)

/**
 * Wraps a call key to a participant's ephemeral X25519 public key.
 *
 * @param {Uint8Array} callKey 32 random bytes
 * @param {Uint8Array} recipientEphemeralPublicKey
 * @param {Uint8Array} senderEphemeralPrivateKey
 */
export async function wrapCallKey(callKey, recipientEphemeralPublicKey, senderEphemeralPrivateKey) {
  const ephemeralPublic = x25519.getPublicKey(senderEphemeralPrivateKey)
  const shared = x25519.getSharedSecret(senderEphemeralPrivateKey, toBytes(recipientEphemeralPublicKey))
  const key = await crypto.subtle.importKey('raw', deriveCallKey(shared), 'AES-GCM', false, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, callKey
  ))
  return {
    ephemeral_pubkey: toBase64Url(ephemeralPublic),
    nonce: toBase64Url(nonce),
    ciphertext: toBase64Url(ciphertext)
  }
}

/**
 * Unwraps a call key with the recipient's ephemeral X25519 private key.
 *
 * @param {{ ephemeral_pubkey: string, nonce: string, ciphertext: string }} envelope
 * @param {Uint8Array} recipientEphemeralPrivateKey
 * @returns {Promise<Uint8Array>}
 */
export async function unwrapCallKey(envelope, recipientEphemeralPrivateKey) {
  const shared = x25519.getSharedSecret(recipientEphemeralPrivateKey, toBytes(envelope.ephemeral_pubkey))
  const key = await crypto.subtle.importKey('raw', deriveCallKey(shared), 'AES-GCM', false, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toBytes(envelope.nonce), tagLength: 128 },
    key,
    toBytes(envelope.ciphertext)
  )
  return new Uint8Array(plaintext)
}

const importAes = (raw, usages) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, usages)

/**
 * Encrypts a call signal. Wire format: base64url(nonce || ciphertext || tag).
 *
 * @param {{ callKey: Uint8Array, signal: object, callId: string, senderUserId: string, targetUserId: string }} params
 */
export async function sealCallSignal({ callKey, signal, callId, senderUserId, targetUserId }) {
  const key = await importAes(callKey, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128, additionalData: aad(callId, senderUserId, targetUserId) },
    key,
    encoder.encode(JSON.stringify(signal))
  ))
  return toBase64Url(concat(nonce, ciphertext))
}

/**
 * Decrypts a call signal.
 *
 * @param {string} wire
 * @param {{ callKey: Uint8Array, callId: string, senderUserId: string, targetUserId: string }} params
 */
export async function openCallSignal(wire, { callKey, callId, senderUserId, targetUserId }) {
  const bytes = toBytes(wire)
  const nonce = bytes.slice(0, 12)
  const ciphertext = bytes.slice(12)
  const key = await importAes(callKey, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128, additionalData: aad(callId, senderUserId, targetUserId) },
    key,
    ciphertext
  )
  return JSON.parse(decoder.decode(plaintext))
}

/**
 * Encrypts and signs a session signal with the RMK-derived session key and the
 * sender's Ed25519 identity key.
 * Wire format: base64url(signature(64) || nonce(12) || ciphertext || tag(16)).
 *
 * @param {{ sessionSignalKey: Uint8Array, signal: { signal_type: string, payload: unknown }, sessionId: string,
 *   senderUserId: string, senderClientId: string, targetClientId?: string | null,
 *   identityPrivateKey: CryptoKey }} params
 */
export async function sealSessionSignal({
  sessionSignalKey,
  signal,
  sessionId,
  senderUserId,
  senderClientId,
  targetClientId = null,
  identityPrivateKey
}) {
  const key = await importAes(sessionSignalKey, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = encoder.encode(JSON.stringify({
    session_id: sessionId,
    sender_user_id: senderUserId,
    sender_client_id: senderClientId,
    signal_type: signal.signal_type,
    payload: signal.payload ?? null
  }))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      tagLength: 128,
      additionalData: aad(sessionId, senderUserId, senderClientId, targetClientId)
    },
    key,
    plaintext
  ))

  const signature = new Uint8Array(await crypto.subtle.sign(
    'Ed25519',
    identityPrivateKey,
    concat(nonce, ciphertext)
  ))
  return toBase64Url(concat(signature, nonce, ciphertext))
}

/**
 * Verifies and decrypts a session signal. The signature is checked against the
 * sender's KT-verified identity public key before any decryption.
 *
 * @param {string} wire
 * @param {{ sessionSignalKey: Uint8Array, sessionId: string, senderUserId: string,
 *   senderClientId: string, targetClientId?: string | null,
 *   identityPublicKey: CryptoKey }} params
 */
export async function openSessionSignal(wire, {
  sessionSignalKey,
  sessionId,
  senderUserId,
  senderClientId,
  targetClientId = null,
  identityPublicKey
}) {
  const bytes = toBytes(wire)
  if (bytes.length < 64 + 12 + 16) throw new Error('Session signal is truncated')

  const signature = bytes.slice(0, 64)
  const nonce = bytes.slice(64, 76)
  const ciphertext = bytes.slice(76)

  const valid = await crypto.subtle.verify('Ed25519', identityPublicKey, signature, concat(nonce, ciphertext))
  if (!valid) throw new Error('Session signal signature is invalid')

  const key = await importAes(sessionSignalKey, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      tagLength: 128,
      additionalData: aad(sessionId, senderUserId, senderClientId, targetClientId)
    },
    key,
    ciphertext
  )
  return JSON.parse(decoder.decode(plaintext))
}
