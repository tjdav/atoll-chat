import { ed25519 } from '@noble/curves/ed25519.js'
import { deriveP2pSignalKey } from './rmk.js'

/**
 * P2P file-transfer signaling (client spec §10.3).
 *
 * Signaling travels through the server as an opaque envelope. It is sealed
 * with an RMK-derived key (so only room members can read it) and signed with
 * the sender's Ed25519 identity key (so receivers can attribute it before
 * trusting SDP/ICE). The room id and client ids are bound as AAD; the transfer
 * id travels inside the encrypted payload.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toBytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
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

const aad = (roomId, senderUserId, senderClientId, targetClientId) =>
  encoder.encode([roomId, senderUserId, senderClientId, targetClientId ?? ''].join('\u0000'))

/**
 * @param {{ rmk: Uint8Array, signal: object, roomId: string, senderUserId: string,
 *   senderClientId: string, targetClientId?: string | null, privateKey: Uint8Array }} params
 */
export async function sealP2pSignal({
  rmk,
  signal,
  roomId,
  senderUserId,
  senderClientId,
  targetClientId = null,
  privateKey
}) {
  const key = await crypto.subtle.importKey('raw', deriveP2pSignalKey(rmk), 'AES-GCM', false, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = encoder.encode(JSON.stringify({
    room_id: roomId,
    sender_user_id: senderUserId,
    sender_client_id: senderClientId,
    signal
  }))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      tagLength: 128,
      additionalData: aad(roomId, senderUserId, senderClientId, targetClientId)
    },
    key,
    plaintext
  ))
  const signature = ed25519.sign(concat(nonce, ciphertext), toBytes(privateKey))
  return toBase64Url(concat(signature, nonce, ciphertext))
}

/**
 * @param {{ rmk: Uint8Array, wire: string, roomId: string, senderUserId: string,
 *   senderClientId: string, targetClientId?: string | null, publicKey: Uint8Array }} params
 */
export async function openP2pSignal({
  rmk,
  wire,
  roomId,
  senderUserId,
  senderClientId,
  targetClientId = null,
  publicKey
}) {
  const bytes = toBytes(wire)
  if (bytes.length < 64 + 12 + 16) throw new Error('P2P signal is truncated')
  const signature = bytes.slice(0, 64)
  const nonce = bytes.slice(64, 76)
  const ciphertext = bytes.slice(76)

  if (!ed25519.verify(signature, concat(nonce, ciphertext), toBytes(publicKey))) {
    throw new Error('P2P signal signature is invalid')
  }

  const key = await crypto.subtle.importKey('raw', deriveP2pSignalKey(rmk), 'AES-GCM', false, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      tagLength: 128,
      additionalData: aad(roomId, senderUserId, senderClientId, targetClientId)
    },
    key,
    ciphertext
  )
  const parsed = JSON.parse(decoder.decode(plaintext))
  if (parsed.room_id !== roomId || parsed.sender_user_id !== senderUserId || parsed.sender_client_id !== senderClientId) {
    throw new Error('P2P signal context mismatch')
  }
  return parsed.signal
}
