/**
 * Bot management view models: capability checklist/dependencies, grants,
 * setting declaration forms, and role/manageability helpers.
 */

export const ALL_CAPABILITIES = Object.freeze([
  'read_commands',
  'read_metadata',
  'read_content',
  'read_history',
  'post_message',
  'post_attachment',
  'post_reaction',
  'edit_message',
  'delete_message',
  'manage_state',
  'manage_schedules',
  'network_http',
  'receive_webhooks',
  'manage_surfaces',
  'manage_sessions',
  'send_direct_messages',
  'use_llm',
  'use_operator_queue'
])

export const CAPABILITY_DEPENDENCIES = Object.freeze({
  read_history: 'read_content',
  post_attachment: 'post_message',
  post_reaction: 'read_content',
  edit_message: 'read_content',
  delete_message: 'read_content',
  send_direct_messages: 'read_commands',
  use_operator_queue: 'read_commands'
})

export function expandCapabilities (scopes = []) {
  const out = new Set()
  for (const scope of scopes) {
    let current = scope
    while (current && !out.has(current)) {
      out.add(current)
      current = CAPABILITY_DEPENDENCIES[current]
    }
  }
  return [...out].sort()
}

export function denyCapability (scopes = [], scope) {
  const keep = new Set(scopes)
  keep.delete(scope)
  // Remove dependents whose dependency closure is no longer satisfied.
  let changed = true
  while (changed) {
    changed = false
    for (const [cap, dep] of Object.entries(CAPABILITY_DEPENDENCIES)) {
      if (keep.has(cap) && !keep.has(dep)) {
        keep.delete(cap)
        changed = true
      }
    }
  }
  return expandCapabilities([...keep])
}

export function deriveCapabilityMode (scopes = []) {
  if (scopes.some((c) => ['read_content', 'read_history', 'post_reaction', 'edit_message', 'delete_message', 'manage_sessions'].includes(c))) {
    return 'member'
  }
  if (scopes.includes('read_metadata')) return 'observer'
  return 'write_only'
}

export function buildCapabilityChecklist ({ ceiling = ALL_CAPABILITIES, selected = [] } = {}) {
  const allowed = new Set(ceiling)
  const active = new Set(expandCapabilities(selected.filter((s) => allowed.has(s))))
  return ALL_CAPABILITIES
    .filter((cap) => allowed.has(cap))
    .map((cap) => {
      const dependency = CAPABILITY_DEPENDENCIES[cap] ?? null
      const blocked = Boolean(dependency && !allowed.has(dependency))
      return {
        id: cap,
        selected: active.has(cap),
        dependency,
        blocked,
        requires: dependency && active.has(cap) ? dependency : null
      }
    })
}

export function buildGrantView (grant = {}) {
  const scopes = expandCapabilities(grant.scopes ?? [])
  return {
    id: grant.id ?? null,
    roomId: grant.room_id ?? grant.roomId ?? null,
    botId: grant.bot_id ?? grant.botId ?? null,
    capsuleId: grant.capsule_id ?? grant.capsuleId ?? null,
    name: grant.capsule_name ?? grant.capsuleName ?? '',
    handle: grant.capsule_handle ?? grant.capsuleHandle ?? '',
    status: grant.status ?? 'pending',
    scopes,
    mode: grant.mode ?? deriveCapabilityMode(scopes),
    version: grant.version ?? null,
    requestedBy: grant.requested_by ?? grant.requestedBy ?? null,
    grantedBy: grant.granted_by ?? grant.grantedBy ?? null,
    revokeGraceUntil: grant.revoke_grace_until ?? grant.revokeGraceUntil ?? null,
    mlsState: grant.mls_state ?? grant.mlsState ?? 'none',
    mlsDetail: grant.mls_detail ?? grant.mlsDetail ?? null,
    mlsFailureCount: Number(grant.mls_failure_count ?? grant.mlsFailureCount ?? 0),
    mlsLastError: grant.mls_last_error ?? grant.mlsLastError ?? null,
    mlsRepairRequested: Boolean(grant.mls_repair_requested ?? grant.mlsRepairRequested),
    mlsJoinedAt: grant.mls_joined_at ?? grant.mlsJoinedAt ?? null
  }
}

export function buildSettingFields (declarations = [], values = {}) {
  const normalize = (value) => {
    if (value && typeof value === 'object' && 'value' in value) return value.value
    return value
  }
  return (Array.isArray(declarations) ? declarations : []).map((decl) => {
    const secret = Boolean(decl.secret)
    const value = normalize(values[decl.key])
    const isSet = value !== undefined && value !== null && value !== ''
    return {
      key: decl.key,
      type: decl.type ?? 'text',
      scope: decl.scope ?? 'user',
      label: decl.label ?? decl.key,
      description: decl.description ?? '',
      required: Boolean(decl.required),
      secret,
      value: secret ? '' : (value ?? decl.default ?? ''),
      isSet,
      default: secret ? null : (decl.default ?? null)
    }
  })
}

export function validateSettingFields (fields = [], values = {}) {
  const errors = {}
  for (const field of fields) {
    const raw = values[field.key]
    const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
    if (field.required && empty && !field.secret) errors[field.key] = 'required'
    if (empty || field.type === 'text' || field.type === 'markdown' || field.type === 'textarea') continue
    if (field.type === 'number' && !Number.isFinite(Number(raw))) errors[field.key] = 'number'
    if (field.type === 'boolean' && typeof raw !== 'boolean') errors[field.key] = 'boolean'
  }
  return { valid: Object.keys(errors).length === 0, errors }
}

export function canManageRoomBots (role) {
  return role === 'owner' || role === 'admin'
}

export function canManageOwnedCapsules (user, capsule) {
  const userId = user?.id ?? user?.user_id ?? null
  const ownerId = capsule?.owner_user_id ?? capsule?.ownerUserId ?? null
  return Boolean(userId && ownerId && userId === ownerId)
}

export function deriveBotPermissionState ({ capabilities = {}, role = null, isOwner = false, isOperator = false } = {}) {
  const botsEnabled = Boolean(capabilities.bots_enabled)
  const capsulesEnabled = Boolean(capabilities.capsules_enabled)
  return {
    visible: botsEnabled || capsulesEnabled,
    canManageRoom: botsEnabled && canManageRoomBots(role),
    canManageCapsules: capsulesEnabled && isOwner,
    canOperate: botsEnabled && isOperator,
    canInvoke: botsEnabled && Boolean(role)
  }
}
