/**
 * Room role → allowed action matrix (client spec §7.4.2, server spec §3.2).
 *
 * The matrix is the single source of truth for role-based UI: components ask
 * `canDo(role, action, moderationMode)` instead of scattering `role === 'owner'`
 * checks. The server enforces the same rules; this only decides what to show.
 *
 * Actions are camelCase so they read like the calls the components make. The
 * owner row deliberately lists administrative actions only and inherits the
 * member row (an owner can still send, react and leave).
 */

export const ROLE_ACTIONS = Object.freeze({
  owner: Object.freeze([
    'kick',
    'promoteMember',
    'demoteMember',
    'transferOwnership',
    'deleteRoom',
    'deleteAnyMessage',
    'editMetadata',
    'changeRetention',
    'changeDisappearingTimer',
    'createSession',
    'deleteSession',
    'grantBots'
  ]),
  moderator: Object.freeze([
    'kick',
    'deleteAnyMessage',
    'createSession',
    'deleteSession',
    'grantBots'
  ]),
  member: Object.freeze([
    'sendMessage',
    'uploadAttachment',
    'addMember',
    'createInvite',
    'leave',
    'deleteOwnMessage',
    'addReaction',
    'editOwnMessage',
    'createSession'
  ])
})

/** Roles the member row may play; anything else is unknown (fails closed). */
export const ROOM_ROLES = Object.freeze(['owner', 'moderator', 'member'])

/**
 * Normalizes the server's moderation mode. Unknown or missing values fall
 * back to `messenger`, which is also the server default.
 *
 * @param {unknown} value
 * @returns {'messenger' | 'discord'}
 */
export function normalizeModerationMode(value) {
  return String(value ?? '').trim().toLowerCase() === 'discord' ? 'discord' : 'messenger'
}

/**
 * Reads the moderation mode from a `/api/v1/capabilities` payload.
 *
 * @param {object | null | undefined} capabilities
 */
export function moderationModeFromCapabilities(capabilities) {
  return normalizeModerationMode(capabilities?.moderation_mode)
}

/**
 * Member actions, with the two mode-dependent exceptions:
 * - members may create sessions in Messenger mode only;
 * - moderators get kick/moderation powers in Discord mode only.
 *
 * @param {string} action
 * @param {'messenger' | 'discord'} mode
 */
function memberAllows(action, mode) {
  if (action === 'createSession') return mode === 'messenger'
  return ROLE_ACTIONS.member.includes(action)
}

/**
 * True when `role` may perform `action` under `moderationMode`.
 * Owners inherit member actions; moderators additionally inherit member
 * actions in Discord mode; unknown roles/actions are denied.
 *
 * @param {string | null | undefined} role
 * @param {string} action
 * @param {string | null | undefined} moderationMode
 * @returns {boolean}
 */
export function canDo(role, action, moderationMode = 'messenger') {
  const mode = normalizeModerationMode(moderationMode)
  const normalizedRole = String(role ?? '').trim().toLowerCase()
  if (!ROOM_ROLES.includes(normalizedRole)) return false
  if (!action) return false

  if (normalizedRole === 'owner') {
    return ROLE_ACTIONS.owner.includes(action) || memberAllows(action, mode)
  }
  if (normalizedRole === 'moderator') {
    if (mode === 'discord' && ROLE_ACTIONS.moderator.includes(action)) return true
    return memberAllows(action, mode)
  }
  return memberAllows(action, mode)
}
