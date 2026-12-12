import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

/**
 * Device-linking crypto (docs/device-linking.md).
 *
 * The server relays an AES-GCM sealed bundle between the new device's
 * ephemeral X25519 key and the approving device's ephemeral key. Both sides
 * derive the same key; the server only ever sees public keys and ciphertext.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export const LINK_CONTEXT = 'device-link-v1'

export function toBase64Url (bytes) {
  let binary = ''
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url (value) {
  let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4) base64 += '='
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

const concat = (...parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Fresh ephemeral X25519 keypair for one link. */
export function createLinkKeys () {
  const privateKey = crypto.getRandomValues(new Uint8Array(32))
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) }
}

/** 128-bit link secret: proves possession when polling the relay. */
export function createLinkSecret () {
  return crypto.getRandomValues(new Uint8Array(32))
}

/** base64url SHA-256, matching what the server stores. */
export async function secretHash (secret) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', secret))
  return toBase64Url(digest)
}

/**
 * Eight-character Crockford code from the new device's public key. Must match
 * the server derivation (`server/src/routes/device_links.rs::link_code`).
 */
export function linkCode (publicKey) {
  const digest = sha256(new Uint8Array(publicKey)).slice(0, 5)
  let bits = 0n
  for (const byte of digest) bits = (bits << 8n) | BigInt(byte)
  let code = ''
  for (let index = 7; index >= 0; index -= 1) {
    code += CROCKFORD[Number((bits >> BigInt(index * 5)) & 0x1fn)]
    if (index === 4) code += '-'
  }
  return code
}

const aad = (linkId, newPublicKey, approverPublicKey) => concat(
  encoder.encode('device-link-aad-v1'),
  encoder.encode('\u0000'),
  encoder.encode(String(linkId ?? '')),
  encoder.encode('\u0000'),
  new Uint8Array(newPublicKey),
  new Uint8Array(approverPublicKey)
)

const deriveKey = async (sharedSecret, usages) => {
  const raw = hkdf(sha256, sharedSecret, undefined, encoder.encode(LINK_CONTEXT), 32)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, usages)
}

/**
 * Approving device: seals the bundle for the new device.
 *
 * @returns {{ approverPublicKey: string, sealed: string }}
 */
export async function sealBundle ({ bundle, linkId, newDevicePublicKey, approverPrivateKey }) {
  const approverPublicKey = x25519.getPublicKey(approverPrivateKey)
  const shared = x25519.getSharedSecret(approverPrivateKey, new Uint8Array(newDevicePublicKey))
  const key = await deriveKey(shared, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: aad(linkId, newDevicePublicKey, approverPublicKey) },
    key,
    encoder.encode(JSON.stringify(bundle))
  ))
  return { approverPublicKey: toBase64Url(approverPublicKey), sealed: toBase64Url(concat(nonce, ciphertext)) }
}

/** New device: opens the sealed bundle with its ephemeral private key. */
export async function openBundle ({ sealed, linkId, newDevicePrivateKey, approverPublicKey }) {
  const newPublicKey = x25519.getPublicKey(newDevicePrivateKey)
  const shared = x25519.getSharedSecret(newDevicePrivateKey, new Uint8Array(approverPublicKey))
  const key = await deriveKey(shared, ['decrypt'])
  const bytes = fromBase64Url(sealed)
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad(linkId, newPublicKey, approverPublicKey) },
    key,
    bytes.slice(12)
  )
  return JSON.parse(decoder.decode(plaintext))
}
