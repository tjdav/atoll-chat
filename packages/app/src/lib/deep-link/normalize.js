import { parseScheme } from './parse-scheme.js'
import { parseUniversal } from './parse-universal.js'

const RESERVED = new Set(['rail', 'list', 'detail', 'overlay', 'id'])

/**
 * Canonical router shape from a parsed link. Short rail names are namespaced
 * (`chat` -> `core.chat`); path segments supply the rail and id when the query
 * does not.
 */
export function normalizeDeepLink({ path, params } = {}) {
  const parts = String(path ?? '').replace(/^\/+/, '').split('/').filter(Boolean)
  if (parts[0] === 'app') parts.shift()

  const rawRail = params?.rail ?? parts[0] ?? null
  const rail = rawRail ? (rawRail.includes('.') ? rawRail : `core.${rawRail}`) : null
  const extra = {}
  for (const [key, value] of Object.entries(params ?? {})) {
    if (!RESERVED.has(key)) extra[key] = value
  }

  return {
    rail,
    list: params?.list ?? null,
    detail: params?.detail ?? null,
    overlay: params?.overlay ?? null,
    id: params?.id ?? (parts.length > 1 ? parts.at(-1) : null),
    params: extra
  }
}

/**
 * Parses any supported deep-link shape into `{ route, key }`, or null when it
 * is malformed or carries no routing information.
 */
export function parseDeepLink(urlString, base = 'https://local') {
  const raw = String(urlString ?? '').trim()
  if (!raw) return null

  let parsed = parseScheme(raw)
  if (!parsed) {
    // Only absolute http(s) links and app-relative paths/query strings are valid.
    const relative = raw.startsWith('/') || raw.startsWith('?')
    if (!relative && !/^https?:\/\//i.test(raw)) return null
    parsed = parseUniversal(raw, base)
  }
  if (!parsed) return null

  const route = normalizeDeepLink(parsed)
  if (!route.rail && !route.detail && !route.id && !route.overlay) return null

  return {
    route,
    key: JSON.stringify([route.rail, route.list, route.detail, route.overlay, route.id, route.params])
  }
}
