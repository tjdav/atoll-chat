/**
 * Capsule surface catalog helpers: normalize manifest surface declarations,
 * filter by room role, and map surface kinds to host presentation contracts.
 */

export const CAPSULE_SURFACE_KINDS = Object.freeze([
  'modal', 'floating', 'sheet', 'popover', 'rail', 'list', 'detail', 'slot'
])

export const SHELL_DOCKED_SURFACE_KINDS = Object.freeze(['rail', 'list', 'detail'])

export function isShellDockedSurfaceKind (kind) {
  return SHELL_DOCKED_SURFACE_KINDS.includes(String(kind ?? ''))
}

const SURFACE_ID_RE = /^[a-z][a-z0-9-]*$/
const ROLE_RANK = Object.freeze({ member: 1, moderator: 2, admin: 2, owner: 3 })

const PRESENTATIONS = Object.freeze({
  modal: Object.freeze({ mode: 'modal', role: 'dialog', ariaModal: true }),
  floating: Object.freeze({ mode: 'floating', role: 'dialog', ariaModal: false }),
  sheet: Object.freeze({ mode: 'sheet', role: 'dialog', ariaModal: true }),
  popover: Object.freeze({ mode: 'popover', role: 'dialog', ariaModal: false }),
  rail: Object.freeze({ mode: 'embedded', role: 'region', ariaModal: false }),
  list: Object.freeze({ mode: 'embedded', role: 'region', ariaModal: false }),
  detail: Object.freeze({ mode: 'embedded', role: 'region', ariaModal: false }),
  slot: Object.freeze({ mode: 'embedded', role: 'region', ariaModal: false })
})

export function normalizeSurfaceDeclarations (input = []) {
  const source = Array.isArray(input)
    ? input
    : (Array.isArray(input?.surfaces) ? input.surfaces
      : (Array.isArray(input?.ui?.surfaces) ? input.ui.surfaces : []))
  const seen = new Set()
  const out = []
  for (const raw of source) {
    if (!raw || typeof raw !== 'object') continue
    const id = String(raw.id ?? '')
    const kind = String(raw.kind ?? '')
    const scope = String(raw.scope ?? '')
    if (!SURFACE_ID_RE.test(id) || seen.has(id)) continue
    if (!CAPSULE_SURFACE_KINDS.includes(kind)) continue
    if (!['room', 'session', 'user'].includes(scope)) continue
    if (kind === 'slot' && !raw.slot) continue
    seen.add(id)
    out.push({
      id,
      kind,
      scope,
      ...(raw.slot ? { slot: String(raw.slot) } : {}),
      ...(raw.label ? { label: String(raw.label) } : {}),
      ...(raw.role ? { role: String(raw.role) } : {}),
      resizable: Boolean(raw.resizable),
      draggable: Boolean(raw.draggable),
      ...(raw.anchor ? { anchor: String(raw.anchor) } : {})
    })
  }
  return out
}

export function roleAllowsSurface (surface, role) {
  if (!surface?.role) return Boolean(role)
  const required = ROLE_RANK[String(surface.role).toLowerCase()] ?? null
  const actual = ROLE_RANK[String(role ?? '').toLowerCase()] ?? 0
  if (!required) return false
  return actual >= required
}

export function surfacePresentation (kind) {
  return PRESENTATIONS[kind] ?? PRESENTATIONS.detail
}

export function surfaceDisabledKey (roomId, botId, surfaceId) {
  return `${roomId}:${botId}:${surfaceId}`
}

export function normalizeDisabledSurfaceKeys (meta = {}) {
  const raw = meta?.disabledCapsuleSurfaces ?? meta?.disabled_capsule_surfaces ?? []
  if (!Array.isArray(raw)) return []
  return [...new Set(raw
    .filter((entry) => typeof entry === 'string' && entry.trim())
    .map((entry) => entry.trim()))]
}

export function setSurfaceDisabled (meta = {}, { roomId, botId, surfaceId, disabled = true } = {}) {
  if (!roomId || !botId || !surfaceId) return { ...(meta ?? {}) }
  const keys = new Set(normalizeDisabledSurfaceKeys(meta))
  const key = surfaceDisabledKey(roomId, botId, surfaceId)
  if (disabled) keys.add(key)
  else keys.delete(key)
  return { ...(meta ?? {}), disabled_capsule_surfaces: [...keys].sort() }
}

export function collectRoomCapsuleSurfaces ({
  grants = [],
  metas = [],
  role = null,
  disabledKeys = []
} = {}) {
  const disabled = new Set(Array.isArray(disabledKeys) ? disabledKeys : [])
  const metasByBot = new Map()
  for (const meta of Array.isArray(metas) ? metas : []) {
    const botId = meta?.botId ?? meta?.bot_id ?? meta?.id
    if (botId) metasByBot.set(botId, meta)
  }
  const out = []
  for (const grant of Array.isArray(grants) ? grants : []) {
    if (grant?.status && grant.status !== 'active') continue
    const botId = grant?.bot_id ?? grant?.botId
    if (!botId) continue
    const meta = metasByBot.get(botId) ?? null
    const roomId = grant?.room_id ?? grant?.roomId ?? null
    const surfaces = normalizeSurfaceDeclarations(meta ?? grant)
    const version = meta?.activeVersion ?? meta?.active_version ?? grant?.version ?? null
    const capsuleId = meta?.capsuleId ?? meta?.capsule_id ?? grant?.capsule_id ?? grant?.capsuleId ?? null
    for (const surface of surfaces) {
      if (!roleAllowsSurface(surface, role)) continue
      if (roomId && disabled.has(surfaceDisabledKey(roomId, botId, surface.id))) continue
      out.push({
        key: `${botId}:${surface.id}`,
        botId,
        capsuleId,
        version,
        botLabel: meta?.displayName ?? meta?.display_name ?? grant?.capsule_name ?? grant?.capsuleName ?? grant?.capsule_handle ?? botId,
        handle: meta?.handle ?? grant?.capsule_handle ?? grant?.capsuleHandle ?? '',
        meta,
        surface
      })
    }
  }
  return out
}

/**
 * Returns the latest server-side runtime metadata row for a declared Capsule
 * surface (scope kind, session id, sequence), if the bot has published state.
 */
export function runtimeSurfaceFor (runtimeSurfaces = [], { botId = '', surfaceId = '' } = {}) {
  if (!botId || !surfaceId) return null
  const rows = Array.isArray(runtimeSurfaces)
    ? runtimeSurfaces
    : (runtimeSurfaces?.surfaces ?? [])
  let latest = null
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const rowBot = row.bot_id ?? row.botId
    const rowSurface = row.surface_id ?? row.surfaceId
    if (rowBot !== botId || rowSurface !== surfaceId) continue
    if (!latest || Number(row.sequence ?? 0) > Number(latest.sequence ?? 0)) latest = row
  }
  if (!latest) return null
  const scopeKind = latest.scope_kind ?? latest.scopeKind ?? ''
  const sessionId = latest.session_id ?? latest.sessionId ?? null
  return {
    botId: latest.bot_id ?? latest.botId,
    surfaceId: latest.surface_id ?? latest.surfaceId,
    scopeKind: scopeKind || null,
    sessionId: sessionId || null,
    sequence: Number(latest.sequence ?? 0) || 0,
    expiresAt: latest.expires_at ?? latest.expiresAt ?? null
  }
}
