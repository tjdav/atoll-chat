/**
 * End-to-end encrypted incoming-call preview (call-preview-v1).
 *
 * The caller encrypts a small metadata object for each recipient push
 * subscription using P-256 ECDH + HKDF-SHA256 + AES-256-GCM. The native
 * background handler owns the matching private key and decrypts without
 * unlocking the app. The server only relays ciphertext.
 */
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const CALL_PREVIEW_INFO = 'atoll-call-preview-v1'

export function base64UrlToBytes(value) {
  const base64 = String(value ?? '').replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (char) => char.charCodeAt(0))
}

export function bytesToBase64Url(bytes) {
  let binary = ''
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function callPreviewAad({ subscriptionId, callId, roomId, mode }) {
  return encoder.encode(`atoll-call-preview-v1|${subscriptionId}|${callId}|${roomId}|${mode}`)
}

async function deriveKey({ privateKey, publicKey }) {
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256)
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(CALL_PREVIEW_INFO) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encrypts call preview data for one recipient subscription public key
 * (base64url SPKI P-256). Returns a JSON string envelope.
 */
export async function encryptCallPreview(publicKeySpki, data, context) {
  const recipientKey = await crypto.subtle.importKey(
    'spki',
    base64UrlToBytes(publicKeySpki),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  )
  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )
  const key = await deriveKey({ privateKey: ephemeral.privateKey, publicKey: recipientKey })
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = JSON.stringify(data)
  const padded = encoder.encode(plaintext.length < 512 ? plaintext.padEnd(512, ' ') : plaintext)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: callPreviewAad(context), tagLength: 128 },
    key,
    padded
  ))
  const epk = new Uint8Array(await crypto.subtle.exportKey('spki', ephemeral.publicKey))
  return JSON.stringify({
    v: 1,
    epk: bytesToBase64Url(epk),
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(ciphertext)
  })
}

/** Decrypts a call-preview-v1 envelope (used by tests and foreground JS). */
export async function decryptCallPreview(envelopeJson, privateKey, context) {
  const envelope = typeof envelopeJson === 'string' ? JSON.parse(envelopeJson) : envelopeJson
  if (envelope?.v !== 1) throw new Error('Unsupported call preview version')
  const epk = await crypto.subtle.importKey(
    'spki',
    base64UrlToBytes(envelope.epk),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  )
  const key = await deriveKey({ privateKey, publicKey: epk })
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: base64UrlToBytes(envelope.iv),
      additionalData: callPreviewAad(context),
      tagLength: 128
    },
    key,
    base64UrlToBytes(envelope.ct)
  )
  return JSON.parse(decoder.decode(plaintext).trim())
}

/** Generates a P-256 keypair and returns the public SPKI as base64url. */
export async function generateCallPreviewKeyPair() {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const publicKey = bytesToBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey)))
  return { keyPair, publicKey }
}
