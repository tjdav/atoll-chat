/**
 * Room publisher keys: deterministic per-epoch X25519 key derivation from the
 * room RMK, signed publication metadata, room ciphertext sealing/opening and
 * surface snapshot decryption (shared publisher ciphertext + user overlay).
 */
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import {
  BOT_INFO,
  b64uToBytes,
  bytesToB64u,
  openBotEnvelope,
  sealBotEnvelope
} from './crypto.js'

const enc = new TextEncoder()
const dec = new TextDecoder()

export const PUBLISHER_KEY_INFO = 'room-publisher-key-v1'
export const ROOM_MESSAGE_INFO = 'bot-room-message-v1'

export function derivePublisherKeyPair (rmk, epoch = 0) {
  if (!(rmk instanceof Uint8Array) || rmk.length === 0) throw new Error('room RMK required')
  const normalizedEpoch = Number.isFinite(Number(epoch)) ? Number(epoch) : 0
  const secretKey = hkdf(sha256, rmk, undefined, enc.encode(`${PUBLISHER_KEY_INFO}:${normalizedEpoch}`), 32)
  return {
    epoch: normalizedEpoch,
    secretKey,
    publicKey: bytesToB64u(x25519.getPublicKey(secretKey))
  }
}

export function publisherKeySigningBytes ({ roomId, epoch = 0, publicKey } = {}) {
  if (!roomId || !publicKey) throw new Error('roomId and publicKey required')
  return enc.encode(`atoll-publisher-key-v1\0${roomId}\0${Number(epoch) || 0}\0${publicKey}`)
}

export function signPublisherKey (identitySecret, descriptor = {}) {
  if (!identitySecret || typeof identitySecret.length !== 'number' || identitySecret.length !== 32) {
    throw new Error('identity secret key required')
  }
  const signature = ed25519.sign(publisherKeySigningBytes(descriptor), identitySecret)
  return bytesToB64u(signature)
}

export function verifyPublisherKeySignature (signature, identityPublicKey, descriptor = {}) {
  try {
    const sig = typeof signature === 'string' ? b64uToBytes(signature) : signature
    const pub = typeof identityPublicKey === 'string' ? b64uToBytes(identityPublicKey) : identityPublicKey
    return ed25519.verify(sig, publisherKeySigningBytes(descriptor), pub)
  } catch {
    return false
  }
}

export async function sealRoomCiphertext (payload, publicKey, info = ROOM_MESSAGE_INFO) {
  const envelope = await sealBotEnvelope(JSON.stringify(payload), publicKey, info)
  return bytesToB64u(enc.encode(JSON.stringify(envelope)))
}

export async function openRoomCiphertext (encodedCiphertext, secretKey, info = ROOM_MESSAGE_INFO) {
  if (!encodedCiphertext) return null
  let envelope
  try {
    if (encodedCiphertext && typeof encodedCiphertext === 'object' && !(encodedCiphertext instanceof Uint8Array)) {
      envelope = encodedCiphertext
    } else {
      const bytes = encodedCiphertext instanceof Uint8Array
        ? encodedCiphertext
        : b64uToBytes(encodedCiphertext)
      envelope = JSON.parse(dec.decode(bytes))
    }
  } catch {
    throw new Error('invalid_room_ciphertext')
  }
  const plaintext = await openBotEnvelope(envelope, secretKey, info)
  try {
    return JSON.parse(plaintext)
  } catch {
    return plaintext
  }
}

/** Opens a bot room-message ciphertext using the room RMK for the message epoch. */
export async function openRoomMessageCiphertext (ciphertext, rmk, epoch = 0, info = ROOM_MESSAGE_INFO) {
  const pair = derivePublisherKeyPair(rmk, epoch)
  return openRoomCiphertext(ciphertext, pair.secretKey, info)
}

function durableUserCiphertext (encoded) {
  if (!encoded) return null
  return JSON.parse(dec.decode(b64uToBytes(encoded)))
}

export async function openUserCiphertext (encodedCiphertext, userSecret, info = BOT_INFO.userMessage) {
  if (!encodedCiphertext) return null
  const envelope = durableUserCiphertext(encodedCiphertext)
  const plaintext = await openBotEnvelope(envelope, userSecret, info)
  try {
    return JSON.parse(plaintext)
  } catch {
    return plaintext
  }
}

function mergeObjects (shared, overlay) {
  const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (isPlain(shared) && isPlain(overlay)) return { ...shared, ...overlay }
  return overlay !== null && overlay !== undefined ? overlay : shared
}

export async function decryptSurfaceSnapshot ({
  snapshot,
  sharedSecret = null,
  userSecret = null,
  info = ROOM_MESSAGE_INFO
} = {}) {
  if (!snapshot || typeof snapshot !== 'object') throw new Error('surface snapshot required')
  const sharedCiphertext = snapshot.shared_ciphertext ?? snapshot.sharedCiphertext ?? null
  const overlayCiphertext = snapshot.overlay_ciphertext ?? snapshot.overlayCiphertext ?? null
  let shared = null
  let overlay = null
  if (sharedCiphertext) {
    if (!sharedSecret) throw Object.assign(new Error('publisher_secret_required'), { code: 'publisher_secret_required' })
    shared = await openRoomCiphertext(sharedCiphertext, sharedSecret, info)
  }
  if (overlayCiphertext) {
    if (!userSecret) throw Object.assign(new Error('user_secret_required'), { code: 'user_secret_required' })
    overlay = await openUserCiphertext(overlayCiphertext, userSecret, BOT_INFO.userMessage)
  }
  return {
    shared,
    overlay,
    state: mergeObjects(shared, overlay),
    sequence: Number(snapshot.sequence ?? 0),
    expiresAt: snapshot.expires_at ?? snapshot.expiresAt ?? null
  }
}
