/**
 * Pure helpers for the pre-call target list and new-call flow.
 */

/** Initials shown in a call target avatar when there is no custom image. */
export function callTargetInitials(name, fallback = '?') {
  const clean = String(name ?? '').trim()
  if (!clean) return fallback
  const parts = clean.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${[...parts[0]][0] ?? ''}${[...parts[1]][0] ?? ''}`.toUpperCase()
  }
  return [...clean].slice(0, 2).join('').toUpperCase()
}

/** Picks the preselected conversation id, preferring a valid known id. */
export function pickCallTargetId(targets = [], preferredId = null) {
  const list = Array.isArray(targets) ? targets : []
  if (preferredId && list.some((target) => target?.id === preferredId)) return preferredId
  return list[0]?.id ?? null
}


/** Resolves the remote peer user id for a call, or null when unknown. */
export function callPeerUserId(active, remoteStreams = []) {
  const peerKey = remoteStreams?.[0]?.peerKey
  if (peerKey) return String(peerKey).split(':')[0] || null
  if (!active || typeof active !== 'object') return null
  if (active.direction === 'incoming') return active.callerUserId ?? null
  const selfId = active.userId ?? null
  const participants = Array.isArray(active.participants) ? active.participants : []
  const other = participants.find((id) => id && id !== selfId)
  return other ?? active.callerUserId ?? null
}
