const INSTANCE_STORAGE_KEY = 'atoll_instance_origin'
const SAVED_INSTANCES_KEY = 'atoll_saved_instances'

export const ATOLL_DOMAIN = 'atoll.chat'
export const RESERVED_ISLAND_SLUGS = Object.freeze([
  'api',
  'ws',
  'rtc',
  'turn',
  'stats',
  'search',
  'origin',
  'www',
  'control'
])

const ISLAND_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

const instanceError = (message, code) => Object.assign(new Error(message), { code })

export function isLoopbackHostname(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}

export function isLoopbackOrigin(origin) {
  try {
    return isLoopbackHostname(new URL(origin).hostname)
  } catch {
    return false
  }
}

export function isLocalPageOrigin(origin) {
  try {
    const hostname = new URL(origin).hostname.toLowerCase()
    return isLoopbackHostname(hostname) || hostname.endsWith('.localhost')
  } catch {
    return false
  }
}

export function isNativeRuntime(scope = globalThis) {
  return Boolean(
    scope?.Capacitor?.isNativePlatform?.() ||
    scope?.__TAURI__ ||
    scope?.__TAURI_INTERNALS__
  )
}

/**
 * Validates and normalizes a user-entered Atoll server host/URL.
 * Allows https:// for any host, and http:// for localhost / 127.0.0.1 / [::1].
 *
 * @param {string} input
 * @param {{ allowLoopback?: boolean }} [options]
 * @returns {string} Normalized origin (no trailing slash).
 */
export function normalizeInstanceOrigin(input, options = {}) {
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

  const isLocal = isLoopbackHostname(parsed.hostname)
  if (isLocal && options.allowLoopback === false) {
    throw instanceError('Localhost servers are only available in development', 'loopback_disabled')
  }
  if (parsed.protocol === 'http:' && !isLocal) {
    throw instanceError('Remote Atoll instances must use https://', 'invalid_instance')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw instanceError(`Unsupported protocol '${parsed.protocol}'`, 'invalid_instance')
  }

  return parsed.origin
}

function islandError (code, message) {
  return instanceError(message, code)
}

/**
 * Parses a bare island slug or an *.atoll.chat host/URL.
 *
 * @param {string} input
 */
export function parseAtollIslandInput(input) {
  const trimmed = String(input ?? '').trim().toLowerCase()
  if (!trimmed) {
    throw islandError('island_invalid', 'Enter an Atoll Chat island name')
  }

  let slug
  if (/^[a-z0-9-]+$/.test(trimmed)) {
    slug = trimmed
  } else {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`
    let parsed
    try {
      parsed = new URL(candidate)
    } catch {
      throw islandError('island_invalid', 'Invalid Atoll Chat island name')
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
      throw islandError('island_invalid', 'Invalid Atoll Chat island address')
    }
    const host = parsed.hostname.toLowerCase()
    if (!host.endsWith(`.${ATOLL_DOMAIN}`)) {
      throw islandError('island_custom_hint', 'Use the Custom domain tab for domains outside atoll.chat')
    }
    const label = host.slice(0, -(ATOLL_DOMAIN.length + 1))
    if (!label || label.includes('.')) {
      throw islandError('island_invalid', 'Enter a single Atoll Chat island name')
    }
    slug = label
  }

  if (!ISLAND_SLUG_RE.test(slug)) {
    throw islandError(
      'island_invalid',
      'Atoll Chat island names must be 3–30 lowercase letters, numbers, or hyphens, with no leading or trailing hyphen'
    )
  }
  if (RESERVED_ISLAND_SLUGS.includes(slug)) {
    throw islandError('island_reserved', `The Atoll Chat island name '${slug}' is reserved`)
  }

  const host = `${slug}.${ATOLL_DOMAIN}`
  return { mode: 'island', origin: `https://${host}`, host, slug }
}

/**
 * Parses a custom domain or HTTPS URL. An *.atoll.chat island returns mode
 * 'island' so the picker can switch tabs and prefill the slug.
 *
 * @param {string} input
 */
export function parseCustomDomainInput(input) {
  const trimmed = String(input ?? '').trim().toLowerCase()
  if (!trimmed) {
    throw islandError('custom_invalid', 'Enter a custom domain')
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw islandError('custom_invalid', 'Invalid custom domain')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw islandError('custom_invalid', 'Custom domains must use https://')
  }
  if (parsed.port && parsed.port !== '443') {
    throw islandError('custom_invalid', 'Custom domains must use the standard HTTPS port')
  }
  const host = parsed.hostname.toLowerCase()
  if (!host) throw islandError('custom_invalid', 'Invalid custom domain')
  if (isLoopbackHostname(host) || host.endsWith('.localhost')) {
    throw islandError('loopback_disabled', 'Localhost servers are only available in development')
  }
  if (host === ATOLL_DOMAIN) {
    throw islandError('island_custom_hint', 'Use the Atoll Chat island tab for atoll.chat islands')
  }
  if (host.endsWith(`.${ATOLL_DOMAIN}`)) {
    return parseAtollIslandInput(host)
  }
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.') || !HOST_LABEL_RE.test(host.split('.').pop() ?? '')) {
    throw islandError('custom_invalid', 'Invalid custom domain')
  }
  for (const label of host.split('.')) {
    if (!HOST_LABEL_RE.test(label)) {
      throw islandError('custom_invalid', 'Invalid custom domain')
    }
  }
  return { mode: 'custom', origin: `https://${host}`, host }
}

export function classifyInstanceOrigin(origin) {
  try {
    const parsed = new URL(origin)
    if (isLoopbackHostname(parsed.hostname)) return 'development'
    if (parsed.hostname.endsWith(`.${ATOLL_DOMAIN}`)) {
      const slug = parsed.hostname.slice(0, -(ATOLL_DOMAIN.length + 1))
      if (!slug.includes('.') && ISLAND_SLUG_RE.test(slug)) return 'island'
    }
    return 'custom'
  } catch {
    return 'custom'
  }
}

export function isAtollIslandOrigin(origin) {
  return classifyInstanceOrigin(origin) === 'island'
}

/**
 * Reads the local-development instance override from ?instance=.
 * Only honored when the app page itself is served from a local/native-dev
 * origin, and only for loopback targets.
 *
 * @param {{ search?: string, pageOrigin?: string, location?: Location }} [options]
 */
export function getDevInstanceOrigin(options = {}) {
  const location = options.location ?? globalThis.location
  if (!location && !options.pageOrigin) return ''
  const pageOrigin = options.pageOrigin ?? location?.origin ?? ''
  if (!isLocalPageOrigin(pageOrigin)) return ''
  const search = options.search ?? location?.search ?? ''
  let raw = ''
  try {
    raw = new URLSearchParams(search).get('instance') ?? ''
  } catch {
    return ''
  }
  if (!raw.trim()) return ''
  try {
    const origin = normalizeInstanceOrigin(raw)
    return isLoopbackOrigin(origin) ? origin : ''
  } catch {
    return ''
  }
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
 * Returns the currently configured instance origin. Native shells return an
 * empty string until a server is chosen; web pages default to their own origin.
 */
export function getActiveInstance(options = {}) {
  const dev = getDevInstanceOrigin(options)
  if (dev) return dev
  const storage = options.localStorage ?? globalThis.localStorage
  const saved = storage?.getItem?.(INSTANCE_STORAGE_KEY)
  if (saved) {
    try {
      const origin = normalizeInstanceOrigin(saved)
      const pageOrigin = options.pageOrigin ?? options.location?.origin ?? globalThis.location?.origin ?? ''
      if (!isLoopbackOrigin(origin) || !pageOrigin || isLocalPageOrigin(pageOrigin)) return origin
    } catch {}
  }
  if (isNativeRuntime(options.scope ?? globalThis)) return ''
  const location = options.location ?? globalThis.location
  return location?.origin ?? 'https://atoll.chat'
}

/**
 * Persists the chosen instance origin and returns its normalized origin.
 *
 * @param {string} originOrHost
 */
export function setActiveInstance(originOrHost) {
  const origin = normalizeInstanceOrigin(originOrHost)
  globalThis.localStorage?.setItem?.(INSTANCE_STORAGE_KEY, origin)
  return origin
}

export function clearActiveInstance() {
  try {
    globalThis.localStorage?.removeItem?.(INSTANCE_STORAGE_KEY)
  } catch {}
}

export function listSavedInstances(options = {}) {
  const storage = options.localStorage ?? globalThis.localStorage
  try {
    const raw = storage?.getItem?.(SAVED_INSTANCES_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    const out = []
    for (const item of parsed) {
      try {
        const origin = normalizeInstanceOrigin(item)
        if (isLoopbackOrigin(origin) || out.includes(origin)) continue
        out.push(origin)
      } catch {}
    }
    return out
  } catch {
    return []
  }
}

export function rememberInstance(origin, options = {}) {
  let normalized
  try {
    normalized = normalizeInstanceOrigin(origin)
  } catch {
    return
  }
  if (isLoopbackOrigin(normalized)) return
  const storage = options.localStorage ?? globalThis.localStorage
  try {
    const list = listSavedInstances({ localStorage: storage }).filter((item) => item !== normalized)
    list.unshift(normalized)
    storage?.setItem?.(SAVED_INSTANCES_KEY, JSON.stringify(list.slice(0, 6)))
  } catch {}
}

export function forgetInstance(origin, options = {}) {
  let normalized
  try {
    normalized = normalizeInstanceOrigin(origin)
  } catch {
    return
  }
  const storage = options.localStorage ?? globalThis.localStorage
  try {
    const list = listSavedInstances({ localStorage: storage }).filter((item) => item !== normalized)
    storage?.setItem?.(SAVED_INSTANCES_KEY, JSON.stringify(list))
  } catch {}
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
  const origin = options.origin ?? getActiveInstance(options)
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
