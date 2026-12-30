import { x25519 } from '@noble/curves/ed25519.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
const enc = new TextEncoder()
const dec = new TextDecoder()
export const BOT_ENVELOPE_ALG = 'x25519-hkdf-sha256-aes256gcm'
export const BOT_INFO = Object.freeze({ command: 'bot-command-v1', capsuleConfig: 'bot-capsule-config-v1', settings: 'bot-settings-v1', userMessage: 'bot-user-message-v1', state: 'bot-state-v1' })
export const bytesToB64u = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const b64uToBytes = (v) => { let s = String(v ?? '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) }
async function derive (shared, info, usages) {
  const raw = hkdf(sha256, shared, undefined, enc.encode(info), 32)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, usages)
}
export async function sealBotEnvelope (plaintext, recipientPublicKey, info, options = {}) {
  const eph = options.ephemeralSecret ?? crypto.getRandomValues(new Uint8Array(32))
  const ephPub = x25519.getPublicKey(eph)
  const recipient = typeof recipientPublicKey === 'string' ? b64uToBytes(recipientPublicKey) : recipientPublicKey
  const shared = x25519.getSharedSecret(eph, recipient)
  const key = await derive(shared, info, ['encrypt'])
  const nonce = options.nonce ?? crypto.getRandomValues(new Uint8Array(12))
  const body = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext instanceof Uint8Array ? plaintext : enc.encode(JSON.stringify(plaintext))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, body))
  return { alg: BOT_ENVELOPE_ALG, info, ephemeralPubkey: bytesToB64u(ephPub), nonce: bytesToB64u(nonce), ciphertext: bytesToB64u(ciphertext) }
}
export async function openBotEnvelope (envelope, recipientSecret, info) {
  if (envelope?.alg && envelope.alg !== BOT_ENVELOPE_ALG) throw new Error('unsupported envelope alg')
  const secret = typeof recipientSecret === 'string' ? b64uToBytes(recipientSecret) : recipientSecret
  const shared = x25519.getSharedSecret(secret, b64uToBytes(envelope.ephemeralPubkey))
  const key = await derive(shared, info, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64uToBytes(envelope.nonce), tagLength: 128 }, key, b64uToBytes(envelope.ciphertext))
  return dec.decode(plaintext)
}
export const sealCommandPayload = (payload, pubkey) => sealBotEnvelope(payload, pubkey, BOT_INFO.command)
export const openBotCommandPayload = async (env, secret) => JSON.parse(await openBotEnvelope(env, secret, BOT_INFO.command))
export const sealJson = (v, pubkey, info) => sealBotEnvelope(JSON.stringify(v), pubkey, info)
export const openJson = async (env, secret, info) => JSON.parse(await openBotEnvelope(env, secret, info))

export const BOT_INFO_EXTRA = Object.freeze({ assetContentKey: 'bot-asset-content-key-v1' })
export const bytesToB64uJson = (value) => bytesToB64u(enc.encode(JSON.stringify(value)))
export const b64uToJson = (value) => JSON.parse(dec.decode(b64uToBytes(value)))

export function generateUserKeyPair () {
  const secretKey = crypto.getRandomValues(new Uint8Array(32))
  const publicKey = bytesToB64u(x25519.getPublicKey(secretKey))
  return { secretKey, publicKey }
}

export function publicKeyForSecret (secretKey) {
  const secret = typeof secretKey === 'string' ? b64uToBytes(secretKey) : secretKey
  return bytesToB64u(x25519.getPublicKey(secret))
}

export const sealSettingForBot = async (value, botCommandPubkey) =>
  JSON.stringify(await sealJson(value, botCommandPubkey, BOT_INFO.settings))

export const openSettingForBot = async (envelopeJson, botCommandSecret) =>
  openJson(typeof envelopeJson === 'string' ? JSON.parse(envelopeJson) : envelopeJson, botCommandSecret, BOT_INFO.settings)

export const sealSettingForClient = async (value, clientPublicKey) =>
  JSON.stringify(await sealJson(value, clientPublicKey, BOT_INFO.settings))

export const openClientSetting = async (envelopeOrJson, clientSecret) => {
  const env = typeof envelopeOrJson === 'string' ? JSON.parse(envelopeOrJson) : envelopeOrJson
  return openJson(env, clientSecret, BOT_INFO.settings)
}

export async function prepareSettingWrite ({ declaration, value, botCommandPubkey, clientPublicKey } = {}) {
  if (!declaration || typeof declaration !== 'object') throw new Error('setting declaration required')
  if (!botCommandPubkey) throw new Error('bot command public key required')
  const valueEncryptedBot = await sealSettingForBot(value, botCommandPubkey)
  if (declaration.secret) {
    return { value_encrypted_bot: valueEncryptedBot }
  }
  if (!clientPublicKey) throw new Error('client public key required for non-secret settings')
  const valueEncryptedClient = await sealSettingForClient(value, clientPublicKey)
  return {
    value_encrypted_bot: valueEncryptedBot,
    value_encrypted_client: valueEncryptedClient
  }
}

export const openCommandResult = async (resultCiphertext, userSecret) => {
  const envelope = b64uToJson(resultCiphertext)
  return openJson(envelope, userSecret, BOT_INFO.userMessage)
}

export const openBotUserMessage = async (messageCiphertext, userSecret) => {
  const envelope = b64uToJson(messageCiphertext)
  return openJson(envelope, userSecret, BOT_INFO.userMessage)
}
