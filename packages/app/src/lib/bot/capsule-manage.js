/**
 * Owned Capsule management helpers: metadata validation/patch construction
 * and immutable version-list normalization.
 */

export const CAPSULE_NAME_MAX = 80
export const CAPSULE_DESCRIPTION_MAX = 500
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]*$/

export function validateCapsuleMetadata ({ name = '', handle = '', description = '' } = {}) {
  const errors = {}
  const trimmedName = String(name ?? '').trim()
  const trimmedHandle = String(handle ?? '').trim()
  const trimmedDescription = String(description ?? '').trim()
  if (!trimmedName) errors.name = 'required'
  else if (trimmedName.length > CAPSULE_NAME_MAX) errors.name = 'too_long'
  if (trimmedHandle && !HANDLE_PATTERN.test(trimmedHandle)) errors.handle = 'invalid'
  if (trimmedDescription.length > CAPSULE_DESCRIPTION_MAX) errors.description = 'too_long'
  return { valid: Object.keys(errors).length === 0, errors }
}

export function buildCapsulePatch (capsule = {}, changes = {}) {
  const original = {
    name: String(capsule.name ?? '').trim(),
    handle: String(capsule.handle ?? '').trim(),
    description: String(capsule.description ?? '').trim()
  }
  const next = {
    name: changes.name !== undefined ? String(changes.name ?? '').trim() : original.name,
    handle: changes.handle !== undefined ? String(changes.handle ?? '').trim() : original.handle,
    description: changes.description !== undefined ? String(changes.description ?? '').trim() : original.description
  }
  const validation = validateCapsuleMetadata(next)
  if (!validation.valid) {
    const err = new Error(`invalid_capsule_metadata:${Object.keys(validation.errors).join(',')}`)
    err.code = 'invalid_capsule_metadata'
    err.errors = validation.errors
    throw err
  }
  const patch = {}
  if (next.name !== original.name) patch.name = next.name
  if (next.handle && next.handle !== original.handle) patch.handle = next.handle
  if (next.description !== original.description) patch.description = next.description
  return patch
}

export function normalizeVersions (raw = []) {
  const list = Array.isArray(raw) ? raw : (raw?.versions ?? [])
  return list.map((item) => ({
    id: item.id ?? item.versionId ?? item.version ?? '',
    version: String(item.version ?? item.id ?? ''),
    status: item.status ?? 'unknown',
    capabilities: Array.isArray(item.capabilities) ? [...item.capabilities] : [],
    createdAt: item.created_at ?? item.createdAt ?? null,
    activatedAt: item.activated_at ?? item.activatedAt ?? null
  })).filter((item) => item.version)
}

export function versionIsActive (version, capsule = {}) {
  if (!version) return false
  if (version.status === 'active') return true
  const active = capsule.active_version ?? capsule.activeVersion ?? null
  return Boolean(active && String(active) === String(version.version))
}
