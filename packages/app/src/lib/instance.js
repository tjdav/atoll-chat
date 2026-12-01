const INSTANCE_STORAGE_KEY = 'atoll_instance_origin'

/**
 * Validates and normalizes a user-entered Atoll server host/URL.
 * Allows https:// for any host, and http:// for localhost / 127.0.0.1 / [::1].
 *
 * @param {string} input
 * @returns {string} Normalized origin (no trailing slash).
 */
export function normalizeInstanceOrigin(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Server address is required')
  }
  const trimmed = input.trim()
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)
  const candidate = hasScheme ? trimmed : `${isLocalHost ? 'http' : 'https'}://${trimmed}`

  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error(`Invalid server URL: '${input}'`)
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1'
  if (parsed.protocol === 'http:' && !isLocal) {
    throw new Error('Remote Atoll instances must use https://')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported protocol '${parsed.protocol}'`)
  }

  return parsed.origin
}

/**
 * Validates that an Atoll instance responds on /api/v1/capabilities.
 *
 * @param {string} originOrHost
 * @param {typeof fetch} [fetchImpl]
 */
export async function validateInstance(originOrHost, fetchImpl = globalThis.fetch) {
  const origin = normalizeInstanceOrigin(originOrHost)
  const res = await fetchImpl(`${origin}/api/v1/capabilities`)
  if (!res.ok) {
    throw new Error(`Instance returned HTTP ${res.status}`)
  }
  const capabilities = await res.json()
  return { ok: true, origin, capabilities }
}

/**
 * Returns the currently configured instance origin, defaulting to current browser origin.
 */
export function getActiveInstance() {
  const saved = globalThis.localStorage?.getItem?.(INSTANCE_STORAGE_KEY)
  if (saved) return saved
  return globalThis.location?.origin ?? 'https://atoll.chat'
}

/**
 * Persists the chosen instance origin and returns its normalized database namespace key.
 *
 * @param {string} originOrHost
 */
export function setActiveInstance(originOrHost) {
  const origin = normalizeInstanceOrigin(originOrHost)
  globalThis.localStorage?.setItem?.(INSTANCE_STORAGE_KEY, origin)
  return origin
}

/**
 * Computes a per-instance database namespace for a user ID.
 *
 * @param {string} origin
 * @param {string} userId
 */
export function instanceDbKey(origin, userId) {
  const host = new URL(normalizeInstanceOrigin(origin)).host.replace(/[^a-zA-Z0-9._-]/g, '_')
  return `${host}_${userId}`
}
