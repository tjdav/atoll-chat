const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const toBase64 = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

export const fromBase64 = (value) => {
  let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4 !== 0) base64 += '='
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

const toBase64Url = (bytes) => toBase64(bytes)
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '')

/**
 * Derives an AES-256-GCM key via HKDF-SHA256 from raw export key material.
 *
 * @param {Uint8Array} rawKey
 * @param {string} [info]
 */
export async function deriveAesGcmKey(rawKey, info = 'atoll-preferences-v1') {
  const baseKey = await crypto.subtle.importKey('raw', rawKey, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode(info) },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encrypts a preference value with AES-256-GCM for cross-device sync.
 */
export async function encryptPreferenceValue(value, cryptoKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, encoder.encode(JSON.stringify(value)))
  )
  return { iv: toBase64Url(iv), ciphertext: toBase64Url(ciphertext) }
}

/**
 * Decrypts a synced preference envelope with AES-256-GCM.
 */
export async function decryptPreferenceValue(envelope, cryptoKey) {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(envelope.iv) },
    cryptoKey,
    fromBase64(envelope.ciphertext)
  )
  return JSON.parse(decoder.decode(plaintext))
}
