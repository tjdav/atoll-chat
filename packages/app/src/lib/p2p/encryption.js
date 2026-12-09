import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

/**
 * Per-recipient P2P file encryption (client spec §10.3): an ephemeral X25519
 * key is generated for every recipient, the shared secret is expanded into an
 * AES-256-GCM key and the file is split into independently sealed chunks.
 */

const encoder = new TextEncoder()
export const DEFAULT_CHUNK_SIZE = 16 * 1024
export const DEFAULT_CONTEXT = 'p2p-file-v1'

const toBytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4 !== 0) base64 += '='
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function deriveKey(sharedSecret, context, usages) {
  const raw = hkdf(sha256, sharedSecret, undefined, encoder.encode(context), 32)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, usages)
}

const chunkAad = (context, index, total) => encoder.encode(`${context}:${index}:${total}`)

/** Fresh X25519 keypair for a transfer. */
export function generateTransferKeyPair() {
  const privateKey = crypto.getRandomValues(new Uint8Array(32))
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) }
}

/**
 * Encrypts `bytes` for one recipient.
 *
 * @param {Uint8Array} bytes
 * @param {Uint8Array | string} recipientPublicKey
 * @param {{ chunkSize?: number, context?: string, privateKey?: Uint8Array }} [options]
 * @returns {Promise<{ ephemeralPublicKey: string, total: number, size: number, chunkSize: number, chunks: Array<{ index: number, nonce: string, data: string }> }>}
 */
export async function encryptForRecipient(bytes, recipientPublicKey, options = {}) {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE
  const context = options.context ?? DEFAULT_CONTEXT
  const privateKey = options.privateKey ?? crypto.getRandomValues(new Uint8Array(32))
  const ephemeralPublicKey = x25519.getPublicKey(privateKey)
  const shared = x25519.getSharedSecret(privateKey, toBytes(recipientPublicKey))
  const key = await deriveKey(shared, context, ['encrypt'])

  const total = Math.max(1, Math.ceil(bytes.length / chunkSize))
  const chunks = []
  for (let index = 0; index < total; index += 1) {
    const slice = bytes.subarray(index * chunkSize, (index + 1) * chunkSize)
    const nonce = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: chunkAad(context, index, total) },
      key,
      slice
    ))
    chunks.push({ index, nonce: toBase64Url(nonce), data: toBase64Url(ciphertext) })
  }

  return {
    ephemeralPublicKey: toBase64Url(ephemeralPublicKey),
    total,
    size: bytes.length,
    chunkSize,
    chunks
  }
}

/**
 * Decrypts an envelope produced by {@link encryptForRecipient}.
 *
 * @param {{ ephemeralPublicKey: string, total: number, size: number, chunkSize: number, chunks: Array<{ index: number, nonce: string, data: string }> }} envelope
 * @param {Uint8Array | string} recipientPrivateKey
 * @param {{ context?: string }} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function decryptChunks(envelope, recipientPrivateKey, options = {}) {
  const context = options.context ?? DEFAULT_CONTEXT
  const shared = x25519.getSharedSecret(toBytes(recipientPrivateKey), toBytes(envelope.ephemeralPublicKey))
  const key = await deriveKey(shared, context, ['decrypt'])

  const output = new Uint8Array(envelope.size)
  const total = envelope.total ?? envelope.chunks.length
  for (const chunk of envelope.chunks) {
    const plaintext = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toBytes(chunk.nonce), additionalData: chunkAad(context, chunk.index, total) },
      key,
      toBytes(chunk.data)
    ))
    output.set(plaintext, chunk.index * envelope.chunkSize)
  }
  return output
}
