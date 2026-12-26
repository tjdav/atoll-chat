import { ristretto255 } from '@noble/curves/ed25519.js'
import { blind, finalize } from '../oprf.js'

const encoder = new TextEncoder()

export const PENDING_RECOVERY_KEY = 'atoll_pending_recovery_codes'
export const PENDING_USERNAME_KEY = 'atoll_pending_username'
const SAVED_INSTANCES_KEY = 'atoll_saved_instances'

const LOOKUP_TOKEN_RE = /^[A-Za-z0-9_-]{86}$/

export function bytesToBase64Url(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function stringToBase64Url(value) {
  return String(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlToBytes(value) {
  const padded = String(value).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(value).length + 3) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

export function isPrecomputedLookupToken(value) {
  return LOOKUP_TOKEN_RE.test(String(value ?? '').trim())
}

/**
 * Resolves a human username (e.g. "alice" or "coral-quiet-dolphin-lagoon-4729") into
 * the server's 86-character base64url OPRF lookup token via POST /api/v1/oprf/blind.
 * Pre-computed 86-character base64url tokens are returned unchanged.
 */
export async function resolveUsernameToken(username, fetchImpl = globalThis.fetch) {
  const { lookupToken } = await resolveUsernameKeys(username, fetchImpl)
  return lookupToken
}

/**
 * Resolves both the OPRF token and the server lookup token. The raw token is
 * memory-only; callers use it to derive the symmetric keys (client spec §3.3).
 *
 * @returns {Promise<{ token: string, lookupToken: string }>}
 */
export async function resolveUsernameKeys(username, fetchImpl = globalThis.fetch) {
  const trimmed = String(username ?? '').trim()
  if (!trimmed) {
    const err = new Error('Username is required')
    err.kind = 'error'
    throw err
  }
  if (isPrecomputedLookupToken(trimmed)) {
    return { token: '', lookupToken: trimmed }
  }

  const input = encoder.encode(trimmed)
  let blindBytes
  let blindedPoint
  while (true) {
    blindBytes = crypto.getRandomValues(new Uint8Array(32))
    blindBytes[31] &= 0x0f
    try {
      blindedPoint = blind(input, blindBytes)
      break
    } catch {}
  }

  const response = await fetchImpl('/api/v1/oprf/blind', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ blinded: bytesToBase64Url(blindedPoint.toBytes()) })
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const classified = classifyAuthError(response.status, payload)
    const err = new Error(classified.message)
    err.kind = classified.kind
    err.code = classified.code
    err.status = response.status
    err.retryAfterSec = classified.retryAfterSec
    throw err
  }

  const evaluatedPoint = ristretto255.Point.fromBytes(base64UrlToBytes(payload.evaluated))
  const output = finalize(input, blindBytes, evaluatedPoint)
  const key = await crypto.subtle.importKey('raw', output, 'HKDF', false, ['deriveBits'])
  const lookupBits = await crypto.subtle.deriveBits({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(0),
    info: encoder.encode('username-lookup-v1')
  }, key, 512)
  return {
    token: bytesToBase64Url(output),
    lookupToken: bytesToBase64Url(new Uint8Array(lookupBits))
  }
}

const CAPABILITIES_FALLBACK = Object.freeze({
  altcha: Object.freeze({ enabled: false }),
  username_oprf_enabled: true,
  // Fail closed: when capabilities cannot be loaded, keep the invite gate
  // visible rather than silently omitting a required field.
  registration: Object.freeze({ invite_required: true })
})

export async function fetchAuthCapabilities(fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl('/api/v1/capabilities')
    if (!res.ok) return { ...CAPABILITIES_FALLBACK, altcha: { ...CAPABILITIES_FALLBACK.altcha }, registration: { ...CAPABILITIES_FALLBACK.registration } }
    return await res.json()
  } catch {
    return { ...CAPABILITIES_FALLBACK, altcha: { ...CAPABILITIES_FALLBACK.altcha }, registration: { ...CAPABILITIES_FALLBACK.registration } }
  }
}

/**
 * Validate a server invite code without consuming it. When ALTCHA is enabled,
 * the solved payload is required by the server; a successful response carries
 * a short-lived invite_ticket accepted by register/start and register/finish.
 */
export async function validateInviteCode(code, altcha = null, fetchImpl = globalThis.fetch) {
  const body = { code: String(code ?? '').trim() }
  const payload = String(altcha ?? '').trim()
  if (payload) body.altcha = payload
  return postAuthJson('/api/v1/invites/validate', body, fetchImpl)
}

export function classifyAuthError(status, payload = {}, err = null) {
  if (err && (err.name === 'TypeError' || /failed to fetch|network/i.test(String(err.message ?? '')))) {
    return { kind: 'network-error', code: null, message: 'Could not reach the server. Check your connection.', retryAfterSec: 0 }
  }
  if (status === 429) {
    const retryAfterSec = Number(payload?.retry_after ?? payload?.retryAfter ?? 120)
    return {
      kind: 'rate-limited',
      code: String(payload?.error ?? 'rate_limited'),
      message: `Too many attempts. Try again in ${Math.max(1, Math.ceil(retryAfterSec / 60))} minute(s).`,
      retryAfterSec
    }
  }
  const code = payload?.error === undefined || payload?.error === null ? null : String(payload.error)
  return {
    kind: 'error',
    code,
    message: code ?? payload?.message ?? err?.message ?? 'Authentication failed',
    retryAfterSec: 0
  }
}

export async function postAuthJson(path, body, fetchImpl = globalThis.fetch) {
  let response
  try {
    response = await fetchImpl(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  } catch (err) {
    const classified = classifyAuthError(0, {}, err)
    const wrapped = new Error(classified.message)
    wrapped.kind = classified.kind
    wrapped.code = classified.code
    wrapped.status = 0
    throw wrapped
  }
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const classified = classifyAuthError(response.status, payload)
    const wrapped = new Error(classified.message)
    wrapped.kind = classified.kind
    wrapped.code = classified.code
    wrapped.status = response.status
    wrapped.retryAfterSec = classified.retryAfterSec
    throw wrapped
  }
  return payload
}

/**
 * Solves a server ALTCHA challenge (SHA-256 / standard challenge format) and
 * returns a base64-encoded JSON payload for registration.
 */
function hexToBytes(hex) {
  const clean = String(hex ?? '').replace(/^0x/i, '')
  if (!clean || clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) {
    throw new Error('Invalid ALTCHA hex parameter')
  }
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function bytesToHex(bytes) {
  let hex = ''
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, '0')
  return hex
}

function counterPassword(nonceBytes, counter) {
  const password = new Uint8Array(nonceBytes.length + 4)
  password.set(nonceBytes)
  const view = new DataView(password.buffer)
  view.setUint32(nonceBytes.length, counter >>> 0, false)
  return password
}

async function solveAltchaV2(challenge, params) {
  const algorithm = String(params.algorithm ?? 'PBKDF2/SHA-256').toUpperCase()
  const hash = algorithm.endsWith('SHA-384')
    ? 'SHA-384'
    : algorithm.endsWith('SHA-512')
      ? 'SHA-512'
      : 'SHA-256'
  if (!algorithm.startsWith('PBKDF2/')) throw new Error(`Unsupported ALTCHA algorithm: ${algorithm}`)
  const cost = Number(params.cost)
  const keyLength = Number(params.keyLength)
  const keyPrefix = String(params.keyPrefix ?? '').toLowerCase()
  if (!Number.isSafeInteger(cost) || cost < 1) throw new Error('Invalid ALTCHA cost')
  if (!Number.isSafeInteger(keyLength) || keyLength < 1) throw new Error('Invalid ALTCHA keyLength')
  const saltBytes = hexToBytes(params.salt)
  const nonceBytes = hexToBytes(params.nonce)

  for (let counter = 0; counter <= 0xffffffff; counter += 1) {
    const key = await crypto.subtle.importKey(
      'raw',
      counterPassword(nonceBytes, counter),
      'PBKDF2',
      false,
      ['deriveBits']
    )
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash, salt: saltBytes, iterations: cost },
      key,
      keyLength * 8
    )
    const derivedKey = bytesToHex(new Uint8Array(bits))
    if (!keyPrefix || derivedKey.startsWith(keyPrefix)) {
      return btoa(JSON.stringify({ challenge, solution: { counter, derivedKey } }))
    }
  }
  throw new Error('Could not solve verification challenge')
}

export async function solveAltchaChallenge(challenge) {
  const params = challenge?.parameters ?? challenge
  if (!params?.salt) throw new Error('Invalid ALTCHA challenge')
  if (params.nonce && params.keyPrefix !== undefined && params.keyLength) {
    return solveAltchaV2(challenge, params)
  }

  const maxNumber = Number(params.maxnumber ?? params.cost ?? 100_000)
  const targetHex = String(params.challenge ?? params.keyPrefix ?? '').toLowerCase()
  const salt = String(params.salt)
  const algorithm = String(params.algorithm ?? 'SHA-256').toUpperCase()

  for (let number = 0; number <= maxNumber; number += 1) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`${salt}${number}`)))
    const hex = bytesToHex(digest)
    if (!targetHex || hex === targetHex || hex.startsWith(targetHex)) {
      const solution = {
        algorithm,
        challenge: targetHex || hex,
        number,
        salt,
        signature: challenge?.signature ?? ''
      }
      return btoa(JSON.stringify(solution))
    }
  }
  throw new Error('Could not solve verification challenge')
}

export { generateUsernames } from '../username/generator.js'
export function normalizeRecoveryCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function lastTwoWords(username) {
  const parts = String(username ?? '').trim().split('-').filter(Boolean)
  if (parts.length <= 2) return parts.join('-')
  return parts.slice(-2).join('-')
}

export function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function savePendingRecoveryCodes(codes) {
  if (!Array.isArray(codes) || codes.length === 0) return
  try {
    globalThis.sessionStorage?.setItem?.(PENDING_RECOVERY_KEY, JSON.stringify(codes))
  } catch {}
}

export function readPendingRecoveryCodes() {
  try {
    const raw = globalThis.sessionStorage?.getItem?.(PENDING_RECOVERY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function clearPendingRecoveryCodes() {
  try {
    globalThis.sessionStorage?.removeItem?.(PENDING_RECOVERY_KEY)
  } catch {}
}

export function savePendingUsername(username) {
  if (!username) return
  try {
    globalThis.sessionStorage?.setItem?.(PENDING_USERNAME_KEY, String(username))
  } catch {}
}

export function readPendingUsername() {
  try {
    return globalThis.sessionStorage?.getItem?.(PENDING_USERNAME_KEY) ?? ''
  } catch {
    return ''
  }
}

export function clearPendingUsername() {
  try {
    globalThis.sessionStorage?.removeItem?.(PENDING_USERNAME_KEY)
  } catch {}
}

export function listSavedInstances() {
  try {
    const raw = globalThis.localStorage?.getItem?.(SAVED_INSTANCES_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function rememberInstance(origin) {
  try {
    const list = listSavedInstances().filter((item) => item !== origin)
    list.unshift(origin)
    globalThis.localStorage?.setItem?.(SAVED_INSTANCES_KEY, JSON.stringify(list.slice(0, 6)))
  } catch {}
}
