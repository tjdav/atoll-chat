import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

const encoder = new TextEncoder()

const toBytes = (value) => {
  if (typeof value !== 'string') return new Uint8Array(value)
  let base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4 !== 0) base64 += '='
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const deriveKey = async (sharedSecret, context, usages) => {
  const raw = hkdf(sha256, sharedSecret, undefined, encoder.encode(context), 32)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, usages)
}

/** Seal a payload for a recipient X25519 public key. */
export async function seal(plaintext, recipientPublicKey, context = 'link-preview-v1') {
  const ephemeralPrivate = crypto.getRandomValues(new Uint8Array(32))
  const ephemeralPublic = x25519.getPublicKey(ephemeralPrivate)
  const sharedSecret = x25519.getSharedSecret(ephemeralPrivate, toBytes(recipientPublicKey))
  const key = await deriveKey(sharedSecret, context, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const body = typeof plaintext === 'string'
    ? encoder.encode(plaintext)
    : plaintext instanceof Uint8Array || plaintext instanceof ArrayBuffer
      ? new Uint8Array(plaintext)
      : encoder.encode(JSON.stringify(plaintext))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, body
  ))
  return {
    ephemeral_pubkey: toBase64Url(ephemeralPublic),
    nonce: toBase64Url(nonce),
    ciphertext: toBase64Url(ciphertext)
  }
}

/** Open a sealed payload with a recipient X25519 private key. */
export async function open(envelope, recipientPrivateKey, context = 'link-preview-v1') {
  const sharedSecret = x25519.getSharedSecret(toBytes(recipientPrivateKey), toBytes(envelope.ephemeral_pubkey))
  const key = await deriveKey(sharedSecret, context, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toBytes(envelope.nonce), tagLength: 128 },
    key,
    toBytes(envelope.ciphertext)
  )
  return new TextDecoder().decode(plaintext)
}
