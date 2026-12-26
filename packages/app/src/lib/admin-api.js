import { getSessionToken } from './auth/token-store.js'
export const ADMIN_SECTIONS = Object.freeze([
  { id: 'config', label: 'Instance Config', labelKey: 'admin.section.config', endpoint: '/api/v1/admin/config' },
  { id: 'limits', label: 'Limits', labelKey: 'admin.section.limits', endpoint: '/api/v1/admin/limits' },
  { id: 'invites', label: 'Invites', labelKey: 'admin.section.invites', endpoint: '/api/v1/admin/invites' },
  { id: 'audit', label: 'Audit Log', labelKey: 'admin.section.audit', endpoint: '/api/v1/admin/audit' },
  { id: 'key-transparency', label: 'Key Transparency', labelKey: 'admin.section.keyTransparency', endpoint: '/api/v1/admin/key-transparency' }
])

const getAuthHeaders = (token, extra = {}) => {
  const resolved = token ?? getSessionToken()
  return resolved ? { ...extra, authorization: `Bearer ${resolved}` } : extra
}

/**
 * Fetch an admin operator section from /api/v1/admin/{section}.
 */
export async function fetchAdminSection(section, { fetchFn = globalThis.fetch, token = null } = {}) {
  const entry = ADMIN_SECTIONS.find((s) => s.id === section) ?? ADMIN_SECTIONS[0]
  const headers = getAuthHeaders(token)

  if (headers.authorization && typeof fetchFn === 'function') {
    try {
      const res = await fetchFn(entry.endpoint, { headers })
      if (res.ok) {
        const data = await res.json().catch(() => ({}))
        return { ok: true, section: entry.id, label: entry.label, endpoint: entry.endpoint, data, remote: true }
      }
      return { ok: false, section: entry.id, label: entry.label, endpoint: entry.endpoint, error: `HTTP ${res.status}`, data: null, remote: true }
    } catch (err) {
      return { ok: false, section: entry.id, label: entry.label, endpoint: entry.endpoint, error: err?.message ?? 'Network error', data: null, remote: false }
    }
  }

  return {
    ok: true,
    section: entry.id,
    label: entry.label,
    endpoint: entry.endpoint,
    data: { status: 'offline-preview', section: entry.id },
    remote: false
  }
}

/**
 * Patch instance configuration via PATCH /api/v1/admin/config.
 */
export async function updateAdminConfig(patch, { fetchFn = globalThis.fetch, token = null } = {}) {
  const res = await fetchFn('/api/v1/admin/config', {
    method: 'PATCH',
    headers: getAuthHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify(patch)
  })
  if (!res.ok) throw new Error(`Admin config update failed with ${res.status}`)
  return res.json().catch(() => ({}))
}

/**
 * Create a new instance invite via POST /api/v1/admin/invites.
 */
export async function createAdminInvite({ maxUses = 1, expiresInHours = 24 } = {}, { fetchFn = globalThis.fetch, token = null } = {}) {
  const headers = getAuthHeaders(token, { 'content-type': 'application/json' })
  if (headers.authorization && typeof fetchFn === 'function') {
    const res = await fetchFn('/api/v1/admin/invites', {
      method: 'POST',
      headers,
      body: JSON.stringify({ max_uses: maxUses, expires_in_hours: expiresInHours })
    })
    if (!res.ok) throw new Error(`Invite creation failed with ${res.status}`)
    return res.json().catch(() => ({}))
  }
  return {
    code: `INV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    max_uses: maxUses,
    expires_in_hours: expiresInHours,
    remote: false
  }
}

/**
 * Revoke an instance invite via DELETE /api/v1/admin/invites/{id}.
 */
export async function revokeAdminInvite(id, { fetchFn = globalThis.fetch, token = null } = {}) {
  const headers = getAuthHeaders(token)
  if (!headers.authorization || typeof fetchFn !== 'function') {
    return { revoked: false, remote: false }
  }
  const res = await fetchFn(`/api/v1/admin/invites/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers
  })
  if (!res.ok) throw new Error(`Invite revocation failed with ${res.status}`)
  return { revoked: true, remote: true }
}
