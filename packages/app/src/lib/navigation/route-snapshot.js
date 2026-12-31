/**
 * Device-local navigation memory: the last stable route plus its primary
 * scroll positions. The snapshot is scoped to the active account/instance and
 * never contains message content or credentials.
 */

export const ROUTE_SNAPSHOT_KEY = 'atoll_navigation_v1'
export const ROUTE_SNAPSHOT_VERSION = 1
export const ROUTE_KEYS = Object.freeze(['rail', 'list', 'detail', 'overlay', 'id'])
export const ITEM_SCROLL_ATTRS = Object.freeze([
  'data-room-id',
  'data-media-id',
  'data-link-url',
  'data-call-id',
  'data-bot-item',
  'data-session-id',
  'data-settings-section',
  'data-section'
])

const MAX_PARAMS = 32
const MAX_STRING = 1024

const clampNumber = (value, min, max, fallback) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

const cleanString = (value, max = MAX_STRING) => (
  typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null
)

const normalizeParams = (params) => {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return {}
  const out = {}
  let count = 0
  for (const [key, value] of Object.entries(params)) {
    if (count >= MAX_PARAMS) break
    if (!key || key.length > 128 || ROUTE_KEYS.includes(key)) continue
    if (typeof value === 'string') out[key] = value.slice(0, 512)
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value)
    else continue
    count += 1
  }
  return out
}

export function normalizeRoute(route) {
  if (!route || typeof route !== 'object' || Array.isArray(route)) return null
  return {
    rail: cleanString(route.rail, 128) || 'core.chat',
    list: cleanString(route.list, 128),
    detail: cleanString(route.detail, 128),
    overlay: cleanString(route.overlay, 128),
    id: cleanString(route.id, 512),
    params: normalizeParams(route.params)
  }
}

/** Snapshot routes never include overlays; the stable screen is the base route. */
export function stableRouteOf(route) {
  const normalized = normalizeRoute(route)
  if (!normalized) return null
  return { ...normalized, overlay: null }
}

export function routeKey(route) {
  const normalized = normalizeRoute(route)
  if (!normalized) return ''
  const params = Object.keys(normalized.params)
    .sort()
    .map((key) => [key, normalized.params[key]])
  return JSON.stringify([
    normalized.rail,
    normalized.list,
    normalized.detail,
    normalized.overlay,
    normalized.id,
    params
  ])
}

/** True when the launch URL already carries an explicit route. */
export function hasExplicitRoute(search = '') {
  if (typeof search !== 'string' || !search) return false
  let params
  try {
    params = new URLSearchParams(search)
  } catch {
    return false
  }
  return ROUTE_KEYS.some((key) => Boolean((params.get(key) ?? '').trim()))
}

/** Active call screens are live sessions and are replaced by Calls history in memory. */
export function isActiveCallRoute(route) {
  const normalized = normalizeRoute(route)
  if (!normalized || normalized.overlay) return false
  return normalized.rail === 'core.calls' && normalized.detail === 'call' && Boolean(normalized.id)
}

/** Overlays and live calls are never restored or persisted as the last screen. */
export function isTransientRoute(route) {
  const normalized = normalizeRoute(route)
  if (!normalized) return true
  if (normalized.overlay) return true
  return isActiveCallRoute(normalized)
}

export function normalizeScrollState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null
  if (state.type === 'chat') {
    return {
      type: 'chat',
      atBottom: Boolean(state.atBottom),
      anchorMessageId: cleanString(state.anchorMessageId, 512),
      anchorLocalId: cleanString(state.anchorLocalId, 512),
      anchorOffset: clampNumber(state.anchorOffset, -100000, 100000, 0),
      anchorTimestamp: Number.isFinite(Number(state.anchorTimestamp)) && Number(state.anchorTimestamp) > 0
        ? Math.trunc(Number(state.anchorTimestamp))
        : null,
      pageSize: Math.trunc(clampNumber(state.pageSize, 50, 500, 50))
    }
  }
  if (state.type === 'item') {
    if (!ITEM_SCROLL_ATTRS.includes(state.attr)) return null
    const value = cleanString(state.value, 1024)
    if (!value) return null
    return {
      type: 'item',
      attr: state.attr,
      value,
      offset: clampNumber(state.offset, -100000, 100000, 0),
      top: clampNumber(state.top, 0, 100000000, 0)
    }
  }
  if (state.type === 'offset') {
    return {
      type: 'offset',
      top: clampNumber(state.top, 0, 100000000, 0)
    }
  }
  return null
}

export function normalizeScrollSnapshot(scroll) {
  if (!scroll || typeof scroll !== 'object' || Array.isArray(scroll)) return {}
  const out = {}
  const list = normalizeScrollState(scroll.list)
  const detail = normalizeScrollState(scroll.detail)
  if (list) out.list = list
  if (detail) out.detail = detail
  return out
}

export function normalizeOwner(owner) {
  if (!owner || typeof owner !== 'object') return null
  const userId = cleanString(owner.userId, 512)
  const instance = cleanString(owner.instance, 1024)
  if (!userId || !instance) return null
  return { userId, instance }
}

export function readRouteSnapshot(storage = globalThis.localStorage) {
  let raw = null
  try {
    raw = storage?.getItem?.(ROUTE_SNAPSHOT_KEY) ?? null
  } catch {
    return null
  }
  if (!raw) return null
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || parsed.version !== ROUTE_SNAPSHOT_VERSION) return null
  const owner = normalizeOwner(parsed.owner)
  const route = stableRouteOf(parsed.route)
  if (!owner || !route) return null
  return {
    version: ROUTE_SNAPSHOT_VERSION,
    owner,
    route,
    scroll: normalizeScrollSnapshot(parsed.scroll)
  }
}

export function writeRouteSnapshot(snapshot, storage = globalThis.localStorage) {
  const owner = normalizeOwner(snapshot?.owner)
  const route = stableRouteOf(snapshot?.route)
  if (!owner || !route) return false
  const record = {
    version: ROUTE_SNAPSHOT_VERSION,
    owner,
    route,
    scroll: normalizeScrollSnapshot(snapshot?.scroll)
  }
  try {
    storage?.setItem?.(ROUTE_SNAPSHOT_KEY, JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

export function clearRouteSnapshot(storage = globalThis.localStorage) {
  try {
    storage?.removeItem?.(ROUTE_SNAPSHOT_KEY)
    return true
  } catch {
    return false
  }
}

export function snapshotOwnerMatches(snapshot, owner) {
  const stored = normalizeOwner(snapshot?.owner)
  const current = normalizeOwner(owner)
  return Boolean(
    stored &&
    current &&
    stored.userId === current.userId &&
    stored.instance === current.instance
  )
}
