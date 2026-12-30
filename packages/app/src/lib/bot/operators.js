/**
 * Operator console client crypto: decrypt operator payload wraps and encrypt
 * first-response payloads to the bot command key.
 */
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { openJson, sealJson, b64uToBytes, bytesToB64u } from './crypto.js'

const enc = new TextEncoder()
const dec = new TextDecoder()
export const OPERATOR_PAYLOAD_INFO = 'bot-operator-payload-v1'
export const OPERATOR_RESPONSE_INFO = 'bot-operator-response-v1'
const BODY_PREFIX = 'atoll-operator-payload-v1\0'
const BODY_KEY_INFO = 'atoll-operator-payload-body-v1'

async function deriveBodyKey (contentKey) {
  const raw = hkdf(sha256, contentKey, undefined, enc.encode(BODY_KEY_INFO), 32)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function encryptOperatorBody (payload, contentKey) {
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    await deriveBodyKey(contentKey),
    enc.encode(JSON.stringify(payload))
  ))
  const combined = new Uint8Array(BODY_PREFIX.length + nonce.length + ciphertext.length)
  combined.set(enc.encode(BODY_PREFIX), 0)
  combined.set(nonce, BODY_PREFIX.length)
  combined.set(ciphertext, BODY_PREFIX.length + nonce.length)
  return bytesToB64u(combined)
}

export async function createOperatorPayloadWrap ({ payload, operatorUserId, operatorPublicKey, contentKey = crypto.getRandomValues(new Uint8Array(32)) }) {
  const body = await encryptOperatorBody(payload, contentKey)
  const envelope = await sealJson({
    contentKey: bytesToB64u(contentKey),
    body
  }, operatorPublicKey, OPERATOR_PAYLOAD_INFO)
  return { operator_user_id: operatorUserId, envelope, contentKey }
}

export async function openOperatorWrap (wrap, operatorSecret) {
  const envelope = wrap?.envelope ?? wrap
  if (!envelope) throw new Error('operator wrap missing envelope')
  const wrapped = await openJson(envelope, operatorSecret, OPERATOR_PAYLOAD_INFO)
  const contentKey = b64uToBytes(wrapped.contentKey)
  const raw = b64uToBytes(wrapped.body)
  const prefix = enc.encode(BODY_PREFIX)
  if (raw.length < prefix.length + 12) throw new Error('invalid operator body')
  for (let i = 0; i < prefix.length; i += 1) {
    if (raw[i] !== prefix[i]) throw new Error('invalid operator body')
  }
  const nonce = raw.slice(prefix.length, prefix.length + 12)
  const ciphertext = raw.slice(prefix.length + 12)
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    await deriveBodyKey(contentKey),
    ciphertext
  )
  return JSON.parse(dec.decode(plaintext))
}

export async function openQueueEntryPayload (entry, operatorSecret) {
  const wrap = entry?.operator_wrap ?? entry?.operatorWrap
    ?? (Array.isArray(entry?.payload_wraps ?? entry?.payloadWraps)
      ? (entry.payload_wraps ?? entry.payloadWraps)[0]
      : null)
  return openOperatorWrap(wrap, operatorSecret)
}

export async function sealOperatorResponse (response, botCommandPubkey) {
  const envelope = await sealJson(response, botCommandPubkey, OPERATOR_RESPONSE_INFO)
  return bytesToB64u(enc.encode(JSON.stringify(envelope)))
}

export function createOperatorConsole ({ api, botId, operatorSecret } = {}) {
  return {
    async list (status = 'pending') {
      const entries = await api.listQueue(botId, status)
      return Array.isArray(entries) ? entries : (entries?.entries ?? [])
    },
    async open (requestId, { decrypt = true } = {}) {
      const entry = await api.getQueueEntry(botId, requestId)
      if (!decrypt) return { entry, payload: null }
      let payload = null
      let error = null
      try {
        payload = await openQueueEntryPayload(entry, operatorSecret)
      } catch (err) {
        error = err?.message ?? String(err)
      }
      return { entry, payload, error }
    },
    async respond (requestId, response, { note = null, botCommandPubkey = null, getBot = null } = {}) {
      let pubkey = botCommandPubkey
      if (!pubkey) {
        const meta = typeof getBot === 'function' ? await getBot(botId) : await api.getBot?.(botId)
        pubkey = meta?.keyBundle?.botCommandPubkey ?? null
      }
      if (!pubkey) throw new Error('bot command key unavailable')
      const ciphertext = await sealOperatorResponse(response, pubkey)
      const updated = await api.respondQueue(botId, requestId, ciphertext, note)
      return { entry: updated, ciphertext }
    }
  }
}
