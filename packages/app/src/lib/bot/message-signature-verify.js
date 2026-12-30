/**
 * Verification helpers for bot-authored room messages.
 *
 * Runtime messages sign `atoll-bot-message-v1\0<room_id>\0<ciphertext_bytes>`.
 * The server spec also defines a length-prefixed signing encoding (§8.10);
 * both are accepted so clients interoperate with older and newer runtimes.
 */
import { ed25519 } from '@noble/curves/ed25519.js'
import { b64uToBytes } from './crypto.js'

const enc = new TextEncoder()

const asBytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (typeof value === 'string') return b64uToBytes(value)
  return new Uint8Array()
}

const u32 = (n) => {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, Number(n) >>> 0, false)
  return out
}

const u64 = (n) => {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(Math.max(0, Math.trunc(Number(n) || 0))), false)
  return out
}

const concat = (...parts) => {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const variable = (bytes) => concat(u32(bytes.length), bytes)

/** Signing input used by the bot runtime (`message_sign_bytes`). */
export function botMessageSigningBytes ({ roomId = '', ciphertext = new Uint8Array() } = {}) {
  const prefix = enc.encode('atoll-bot-message-v1\0')
  const room = enc.encode(String(roomId))
  const body = enc.encode('\0')
  return concat(prefix, room, body, asBytes(ciphertext))
}

/** Signing input from server spec §8.10 (length-prefixed). */
export function botMessageSpecSigningBytes ({
  roomId = '',
  epoch = 0,
  contentType = 'application',
  ciphertext = new Uint8Array()
} = {}) {
  return concat(
    variable(enc.encode(String(roomId))),
    u64(epoch),
    variable(enc.encode(String(contentType ?? 'application'))),
    variable(asBytes(ciphertext))
  )
}

/**
 * Verifies a bot message signature against a base64url/raw Ed25519 public key.
 * Tries the runtime encoding first, then the §8.10 length-prefixed encoding.
 */
export function verifyBotMessageSignature ({
  signature,
  publicKey,
  roomId,
  ciphertext,
  epoch = 0,
  contentType = 'application',
  mode = 'any'
} = {}) {
  try {
    if (!signature || !publicKey) return false
    const sig = asBytes(signature)
    const pub = asBytes(publicKey)
    if (sig.length !== 64 || pub.length !== 32) return false
    const inputs = []
    if (mode !== 'spec') inputs.push(botMessageSigningBytes({ roomId, ciphertext }))
    if (mode !== 'runtime') {
      inputs.push(botMessageSpecSigningBytes({ roomId, epoch, contentType, ciphertext }))
      if (contentType !== 'bot') {
        inputs.push(botMessageSpecSigningBytes({ roomId, epoch, contentType: 'bot', ciphertext }))
      }
    }
    return inputs.some((input) => {
      try {
        return ed25519.verify(sig, input, pub)
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}
