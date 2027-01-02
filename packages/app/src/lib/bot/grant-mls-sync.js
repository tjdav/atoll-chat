import { expandCapabilities } from './management.js'

/** True when the grant's effective capability closure includes MLS content. */
export function grantRequiresMls (scopes = []) {
  return expandCapabilities(scopes).includes('read_content')
}

/**
 * Runs the post-grant MLS pending-add flow for a bot and shares the room key
 * once the bot has been added (or is already in the room group).
 *
 * Returns `{ status: 'synced' | 'pending', ... }`; callers can poll/retry while
 * pending (for example while the runtime uploads its first KeyPackage).
 */
export async function syncGrantMls ({
  mlsSync,
  shareRoomKey,
  getGrant = null,
  roomId,
  botId
} = {}) {
  if (!roomId || !botId || !mlsSync || typeof mlsSync.processPendingAdds !== 'function') {
    return { status: 'pending', sharedRoomKey: false }
  }
  const botClientId = `bot-${botId}`
  let result = null
  try {
    result = await mlsSync.processPendingAdds({ roomId })
  } catch {
    result = null
  }
  const targets = Array.isArray(result?.targets) ? result.targets : []
  const touchedBot = targets.includes(botClientId) || targets.includes(botId)
  const added = touchedBot && Number(result?.added ?? 0) > 0
  const processed = touchedBot && Number(result?.processed ?? 0) > 0

  let grant = null
  if (typeof getGrant === 'function') {
    try { grant = await getGrant(roomId, botId) } catch {}
  }
  const state = grant?.mls_state ?? grant?.mlsState ?? null
  const shouldShare = added || (processed && !added) || state === 'welcome-ready' || state === 'joined'
  if (!shouldShare) {
    return { status: 'pending', sharedRoomKey: false, result, state, added, processed }
  }
  if (result?.sharedRoomKey === true) {
    return { status: 'synced', sharedRoomKey: true, result, state, added, processed }
  }
  let shared = false
  if (typeof shareRoomKey === 'function') {
    try { shared = Boolean(await shareRoomKey(roomId)) } catch {}
  }
  return {
    status: shared ? 'synced' : 'pending',
    sharedRoomKey: shared,
    result,
    state,
    added,
    processed
  }
}
