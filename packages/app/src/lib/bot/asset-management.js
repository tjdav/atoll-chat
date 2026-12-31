/**
 * Capsule asset slot/binding view models and upload payload helpers.
 */

const SCOPE_VALUES = new Set(['room', 'session', 'user'])

export function normalizeAssetSlots (meta = {}) {
  const raw = Array.isArray(meta) ? meta : (meta?.assetSlots ?? meta?.asset_slots ?? [])
  return raw
    .filter((slot) => slot && typeof slot === 'object' && typeof slot.id === 'string' && slot.id.trim())
    .map((slot) => ({
      id: slot.id.trim(),
      type: typeof slot.type === 'string' ? slot.type : 'file',
      scope: SCOPE_VALUES.has(slot.scope) ? slot.scope : 'room',
      required: Boolean(slot.required),
      multiple: Boolean(slot.multiple),
      label: typeof slot.label === 'string' ? slot.label : '',
      description: typeof slot.description === 'string' ? slot.description : '',
      mimeTypes: Array.isArray(slot.mimeTypes) ? slot.mimeTypes.filter((mime) => typeof mime === 'string' && mime.trim()) : [],
      maxBytes: Number.isFinite(Number(slot.maxBytes)) ? Number(slot.maxBytes) : 0
    }))
}

export function normalizeAssetBindings (raw = []) {
  const list = Array.isArray(raw) ? raw : (raw?.bindings ?? [])
  return list
    .filter((binding) => binding && typeof binding === 'object')
    .map((binding) => {
      const asset = binding.asset && typeof binding.asset === 'object' ? binding.asset : {}
      return {
        slotId: binding.slotId ?? binding.slot_id ?? '',
        scopeKind: binding.scopeKind ?? binding.scope_kind ?? '',
        scopeKey: binding.scopeKey ?? binding.scope_key ?? '',
        assetId: binding.assetId ?? binding.asset_id ?? asset.id ?? '',
        mimeType: asset.mimeType ?? asset.mime_type ?? binding.mimeType ?? '',
        sizeBytes: Number(asset.sizeBytes ?? asset.size_bytes ?? binding.sizeBytes ?? 0) || 0,
        updatedBy: binding.updatedBy ?? binding.updated_by ?? null,
        updatedAt: binding.updatedAt ?? binding.updated_at ?? null
      }
    })
}

export function findAssetBinding (bindings, slot, scopeKey = null) {
  if (!slot?.id) return null
  const matches = (Array.isArray(bindings) ? bindings : []).filter((binding) =>
    binding.slotId === slot.id &&
    (!binding.scopeKind || binding.scopeKind === slot.scope) &&
    (scopeKey === null || scopeKey === undefined || !binding.scopeKey || binding.scopeKey === scopeKey)
  )
  return matches.find((binding) => scopeKey != null && binding.scopeKey === scopeKey) ?? matches[0] ?? null
}

export function assetSlotAccept (slot = {}) {
  if (Array.isArray(slot.mimeTypes) && slot.mimeTypes.length > 0) return slot.mimeTypes.join(',')
  if (slot.type === 'image') return 'image/*'
  if (slot.type === 'audio') return 'audio/*'
  if (slot.type === 'video') return 'video/*'
  if (slot.type === 'font') return '.ttf,.otf,.woff,.woff2'
  return ''
}

export function defaultMimeTypeForSlot (slot = {}, fileMimeType = '') {
  const provided = String(fileMimeType ?? '').trim()
  if (provided) return provided
  if (slot.type === 'image') return 'image/png'
  if (slot.type === 'audio') return 'audio/mpeg'
  if (slot.type === 'video') return 'video/mp4'
  if (slot.type === 'font') return 'font/ttf'
  return 'application/octet-stream'
}

export function validateAssetFileForSlot (slot = {}, file = null) {
  if (!file) return { valid: false, code: 'file_required' }
  const size = Number(file.size ?? file.bytes?.length ?? 0)
  if (slot.maxBytes > 0 && size > slot.maxBytes) return { valid: false, code: 'file_too_large' }
  const mime = String(file.mimeType ?? file.type ?? '').trim()
  if (mime && Array.isArray(slot.mimeTypes) && slot.mimeTypes.length > 0 && !slot.mimeTypes.includes(mime)) {
    return { valid: false, code: 'mime_not_allowed' }
  }
  return { valid: true, code: null }
}

/**
 * Builds session-scope selector options for asset slot bindings from rooms and
 * their room sessions. Existing bindings that are no longer listed remain
 * selectable so a stored scope key is never hidden.
 */
export function buildSessionScopeOptions ({ rooms = [], sessionsByRoom = {}, currentScopeKey = '' } = {}) {
  const out = []
  const seen = new Set()
  const add = (entry) => {
    if (!entry?.value || seen.has(entry.value)) return
    seen.add(entry.value)
    out.push(entry)
  }
  const sessionMap = sessionsByRoom instanceof Map
    ? sessionsByRoom
    : new Map(Object.entries(sessionsByRoom ?? {}))
  for (const room of Array.isArray(rooms) ? rooms : []) {
    const roomId = room?.id
    if (!roomId) continue
    const roomName = String(room.name ?? roomId)
    const sessions = sessionMap.get(roomId)
    for (const session of Array.isArray(sessions) ? sessions : []) {
      const value = session?.id
      if (!value) continue
      const sessionName = String(session.name ?? session.title ?? value)
      add({
        value: String(value),
        label: `${roomName} · ${sessionName}`,
        roomId: String(roomId),
        sessionName
      })
    }
  }
  const existing = String(currentScopeKey ?? '').trim()
  if (existing && !seen.has(existing)) {
    out.unshift({ value: existing, label: existing, roomId: null, sessionName: '' })
  }
  return out
}
