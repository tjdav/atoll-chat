const INSTANCE_STORAGE_KEY = 'atoll_instance_origin'

const instanceError = (message, code) => Object.assign(new Error(message), { code })

/**
 * Validates and normalizes a user-entered Atoll server host/URL.
 * Allows https:// for any host, and http:// for localhost / 127.0.0.1 / [::1].
 *
 * @param {string} input
 * @returns {string} Normalized origin (no trailing slash).
 */
export function normalizeInstanceOrigin(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw instanceError('Server address is required', 'invalid_instance')
  }
  const trimmed = input.trim()
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)
  const candidate = hasScheme ? trimmed : `${isLocalHost ? 'http' : 'https'}://${trimmed}`

  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw instanceError(`Invalid server URL: '${input}'`, 'invalid_instance')
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1'
  if (parsed.protocol === 'http:' && !isLocal) {
    throw instanceError('Remote Atoll instances must use https://', 'invalid_instance')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw instanceError(`Unsupported protocol '${parsed.protocol}'`, 'invalid_instance')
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
  let res
  try {
    res = await fetchImpl(`${origin}/api/v1/capabilities`)
  } catch (err) {
    throw instanceError(err?.message ?? 'Could not reach server', 'instance_unreachable')
  }
  if (!res.ok) {
    throw instanceError(`Instance returned HTTP ${res.status}`, 'instance_unreachable')
  }
  let capabilities
  try {
    capabilities = await res.json()
  } catch (err) {
    throw instanceError(err?.message ?? 'Invalid capabilities response', 'instance_unreachable')
  }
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


/**
 * Rewrites a server API path onto the active instance origin when the page is
 * not served by that instance (e.g. the Capacitor bundle at https://localhost
 * talking to a self-hosted server). Local app assets are left alone.
 *
 * @param {string | URL | Request} input
 * @param {{ origin?: string, pageOrigin?: string }} [options]
 * @returns {string | URL | Request}
 */
export function resolveInstanceUrl(input, options = {}) {
  const origin = options.origin ?? getActiveInstance()
  const pageOrigin = options.pageOrigin ?? globalThis.location?.origin
  if (!origin || !pageOrigin || origin === pageOrigin) return input
  const raw = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : typeof Request !== 'undefined' && input instanceof Request
        ? input.url
        : null
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return input
  const isServerPath = raw.startsWith('/api/') || raw.startsWith('/ws/') || raw === '/api' || raw === '/ws'
  if (!isServerPath) return input
  const resolved = `${origin.replace(/\/+$/, '')}${raw}`
  if (typeof input === 'string') return resolved
  if (input instanceof URL) return new URL(resolved)
  if (typeof Request !== 'undefined' && input instanceof Request) return new Request(resolved, input)
  return resolved
}

/**
 * Resolves a relative server endpoint (for example a capabilities
 * `auth_endpoint`) against the active instance origin.
 *
 * @param {string} path
 * @param {string} [origin]
 */
export function resolveInstanceEndpoint(path, origin = getActiveInstance()) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return path
  if (!origin) return path
  return `${origin.replace(/\/+$/, '')}${path}`
}

/**
 * Installs a one-time fetch wrapper that routes relative server requests to
 * the active instance. Safe to call on every platform; a no-op when the page
 * origin already is the active instance.
 *
 * @param {{ fetchImpl?: typeof fetch, pageOrigin?: string, origin?: string }} [options]
 */
export function installInstanceFetch(options = {}) {
  const marker = '__atollInstanceFetchInstalled'
  if (globalThis[marker]) return false
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') return false
  globalThis.fetch = (input, init) => fetchImpl(resolveInstanceUrl(input, options), init)
  globalThis[marker] = true
  return true
}
