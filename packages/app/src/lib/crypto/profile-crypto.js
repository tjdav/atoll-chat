import { deriveAesGcmKey } from './preferences-crypto.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const PROFILE_KEY_INFO = 'atoll-profile-v1'

const toBase64Url = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const fromBase64Url = (str) => {
  let b64 = String(str).replace(/-/g, '+').replace(/_/g, '/')
  while (b64.length % 4 !== 0) b64 += '='
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/**
 * Derive the cross-device AES-256-GCM profile encryption key via HKDF-SHA256
 * from the OPAQUE exportKey (base64url string or Uint8Array).
 */
export async function deriveProfileKey(exportKeyOrBytes) {
  const raw = typeof exportKeyOrBytes === 'string'
    ? fromBase64Url(exportKeyOrBytes)
    : new Uint8Array(exportKeyOrBytes)
  return deriveAesGcmKey(raw, PROFILE_KEY_INFO)
}

/**
 * Seal a profile string (e.g. display name) with AES-256-GCM.
 * Returns URL-safe base64 (no padding) of [12-byte IV || ciphertext || 16-byte tag].
 * Always >= 28 decoded bytes, satisfying server/src/identity/display.rs.
 */
export async function sealProfileField(plaintext, cryptoKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, cryptoKey, encoder.encode(String(plaintext)))
  )
  const combined = new Uint8Array(iv.length + ciphertext.length)
  combined.set(iv, 0)
  combined.set(ciphertext, iv.length)
  return toBase64Url(combined)
}

/**
 * Open a sealed profile field produced by sealProfileField.
 * Throws if GCM authentication fails or payload is malformed.
 */
export async function openProfileField(b64url, cryptoKey) {
  const combined = fromBase64Url(b64url)
  if (combined.length < 28) {
    throw new Error('Invalid sealed profile payload: shorter than 28 bytes')
  }
  const iv = combined.subarray(0, 12)
  const ciphertext = combined.subarray(12)
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    cryptoKey,
    ciphertext
  )
  return decoder.decode(plaintext)
}
