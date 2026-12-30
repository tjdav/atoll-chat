/**
 * Shared test helpers for the bot platform crypto contract (bot-spec-v1 §2).
 *
 * Pure Node WebCrypto + @noble primitives, matching `server/crates/bot-proto`
 * exactly: X25519 ECDH, HKDF-SHA256 (empty salt), AES-256-GCM, base64url unpadded.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { x25519, ed25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const BOT_ENVELOPE_ALG = 'x25519-hkdf-sha256-aes256gcm'
export const BOT_INFO = {
  capsuleConfig: 'bot-capsule-config-v1',
  command: 'bot-command-v1',
  settings: 'bot-settings-v1',
  userMessage: 'bot-user-message-v1',
  state: 'bot-state-v1',
  assetContentKey: 'bot-asset-content-key-v1'
}

export const bytesToB64u = (bytes) => Buffer.from(bytes).toString('base64url')
export const b64uToBytes = (value) => new Uint8Array(Buffer.from(value, 'base64url'))

export function loadCommandEnvelopeVector () {
  const here = dirname(fileURLToPath(import.meta.url))
  return JSON.parse(readFileSync(
    resolve(here, '../../../../server/crates/bot-proto/fixtures/vectors/command-envelope.json'),
    'utf8'
  ))
}

export function createBotKeyBundle (seeds = {}) {
  const identitySeed = seeds.identitySeed ?? crypto.getRandomValues(new Uint8Array(32))
  const commandSecret = seeds.commandSecret ?? crypto.getRandomValues(new Uint8Array(32))
  const mlsSeed = seeds.mlsSeed ?? crypto.getRandomValues(new Uint8Array(32))
  return {
    identitySeed,
    commandSecret,
    mlsSeed,
    identityPublicKey: ed25519.getPublicKey(identitySeed),
    commandPublicKey: x25519.getPublicKey(commandSecret),
    mlsPublicKey: ed25519.getPublicKey(mlsSeed)
  }
}

export function publicBundleFromSecrets (bundle) {
  return {
    botIdentityPubkey: bytesToB64u(ed25519.getPublicKey(bundle.identitySeed)),
    botCommandPubkey: bytesToB64u(x25519.getPublicKey(bundle.commandSecret)),
    botMlsIdentityPubkey: bytesToB64u(ed25519.getPublicKey(bundle.mlsSeed))
  }
}

async function deriveAesKey (sharedSecret, info, usages) {
  const raw = hkdf(sha256, sharedSecret, undefined, encoder.encode(info), 32)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, usages)
}

export async function sealBotEnvelope (plaintext, recipientPublicKey, info, options = {}) {
  const ephemeralSecret = options.ephemeralSecret ?? crypto.getRandomValues(new Uint8Array(32))
  const ephemeralPublic = x25519.getPublicKey(ephemeralSecret)
  const recipientPublic = typeof recipientPublicKey === 'string'
    ? b64uToBytes(recipientPublicKey)
    : recipientPublicKey
  const shared = x25519.getSharedSecret(ephemeralSecret, recipientPublic)
  const key = await deriveAesKey(shared, info, ['encrypt'])
  const nonce = options.nonce ?? crypto.getRandomValues(new Uint8Array(12))
  const body = typeof plaintext === 'string'
    ? encoder.encode(plaintext)
    : plaintext instanceof Uint8Array
      ? plaintext
      : encoder.encode(JSON.stringify(plaintext))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, body
  ))
  return {
    alg: BOT_ENVELOPE_ALG,
    info,
    ephemeralPubkey: bytesToB64u(ephemeralPublic),
    nonce: bytesToB64u(nonce),
    ciphertext: bytesToB64u(ciphertext)
  }
}

export async function openBotEnvelope (envelope, recipientSecret, info) {
  if (envelope.alg && envelope.alg !== BOT_ENVELOPE_ALG) throw new Error('unsupported envelope alg')
  const shared = x25519.getSharedSecret(
    typeof recipientSecret === 'string' ? b64uToBytes(recipientSecret) : recipientSecret,
    b64uToBytes(envelope.ephemeralPubkey)
  )
  const key = await deriveAesKey(shared, info, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64uToBytes(envelope.nonce), tagLength: 128 },
    key,
    b64uToBytes(envelope.ciphertext)
  )
  return decoder.decode(plaintext)
}

export async function sealJson (value, recipientPublicKey, info, options) {
  const envelope = await sealBotEnvelope(JSON.stringify(value), recipientPublicKey, info, options)
  return envelope
}

export async function openJson (envelope, recipientSecret, info) {
  return JSON.parse(await openBotEnvelope(envelope, recipientSecret, info))
}
