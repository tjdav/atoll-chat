import {
  ATOLL_MLS_CIPHERSUITE_ID,
  deserializeMlsValue,
  serializeMlsValue
} from './mls-engine.js'

const KP_META_KEY = 'mls_keypackages'
const groupMetaKey = (roomId) => `mls_group:${roomId}`

const authHeaders = (token, extra = {}) => (
  token ? { ...extra, authorization: `Bearer ${token}` } : extra
)

/**
 * Load locally persisted private KeyPackages from per-user encrypted storage.
 */
async function loadLocalKeyPackages(db) {
  if (!db || typeof db.get !== 'function') return []
  const raw = await db.get('meta', KP_META_KEY)
  if (!raw) return []
  try {
    return deserializeMlsValue(raw)
  } catch {
    return []
  }
}

async function saveLocalKeyPackages(db, list) {
  if (!db || typeof db.put !== 'function') return
  await db.put('meta', KP_META_KEY, serializeMlsValue(list))
}

/**
 * Persist an MLS group's ClientState snapshot into per-user encrypted storage.
 */
export async function persistRoomGroup({ mls, db, roomId }) {
  if (!db || typeof db.put !== 'function') return
  const snapshot = mls.exportGroupState(roomId)
  if (snapshot) {
    await db.put('meta', groupMetaKey(roomId), snapshot)
  }
}

/**
 * Restore an MLS group's ClientState snapshot from per-user encrypted storage.
 */
export async function restoreRoomGroup({ mls, db, roomId }) {
  if (mls.hasGroup(roomId)) return true
  if (!db || typeof db.get !== 'function') return false
  const snapshot = await db.get('meta', groupMetaKey(roomId))
  if (!snapshot) return false
  return mls.importGroupState(roomId, snapshot)
}

/**
 * Ensure the device has at least `minCount` unconsumed KeyPackages uploaded on the server.
 */
export async function ensureKeyPackages({
  mls,
  db,
  userId,
  clientId,
  token,
  minCount = 5,
  fetchFn = globalThis.fetch
}) {
  if (!token || !clientId || typeof fetchFn !== 'function') return { uploaded: 0 }

  let existingCount = 0
  try {
    const countRes = await fetchFn('/api/v1/keypackages/count', { headers: authHeaders(token) })
    if (countRes.ok) {
      const body = await countRes.json().catch(() => ({}))
      const match = Array.isArray(body.devices)
        ? body.devices.find((d) => d.client_id === clientId)
        : null
      existingCount = Number(match?.unconsumed_count ?? body.unconsumed_count ?? 0)
    }
  } catch {}

  const needed = Math.max(0, minCount - existingCount)
  if (needed === 0) return { uploaded: 0, unconsumed_count: existingCount }

  const stored = await loadLocalKeyPackages(db)
  const batch = []

  for (let i = 0; i < needed; i++) {
    const kp = await mls.generateKeyPackage(`${userId}:${clientId}`)
    stored.push({
      keyPackage: kp.keyPackage,
      privateKeyPackage: kp.privateKeyPackage,
      encodedKeyPackage: kp.encodedKeyPackage
    })
    batch.push({
      client_id: clientId,
      cipher_suite: ATOLL_MLS_CIPHERSUITE_ID,
      key_package_data: kp.encodedKeyPackage,
      is_last_resort: existingCount === 0 && i === needed - 1
    })
  }

  await saveLocalKeyPackages(db, stored)

  const uploadRes = await fetchFn('/api/v1/keypackages', {
    method: 'POST',
    headers: authHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify({ packages: batch })
  })
  if (!uploadRes.ok) {
    throw new Error(`KeyPackage upload failed with ${uploadRes.status}`)
  }
  return uploadRes.json().catch(() => ({ uploaded: batch.length }))
}

/**
 * Initialize a new MLS group for a room and persist its state.
 */
export async function createEncryptedRoomGroup({ mls, db, roomId, userId }) {
  const creatorKp = await mls.generateKeyPackage(userId)
  const info = await mls.createGroup(roomId, creatorKp)
  await persistRoomGroup({ mls, db, roomId })
  return info
}

/**
 * Claim a target user's KeyPackage, add them to the room's MLS group,
 * deliver the Welcome via POST /api/v1/rooms/{id}/members, and submit the Commit.
 */
export async function addMemberByUserId({
  mls,
  db,
  roomId,
  targetUserId,
  clientId,
  token,
  fetchFn = globalThis.fetch
}) {
  await restoreRoomGroup({ mls, db, roomId })

  const claimRes = await fetchFn('/api/v1/keypackages/claim', {
    method: 'POST',
    headers: authHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify({ user_id: targetUserId })
  })
  if (!claimRes.ok) {
    throw new Error(`KeyPackage claim failed with ${claimRes.status}`)
  }
  const claimed = await claimRes.json()

  const added = await mls.addMember(roomId, claimed.key_package_data)

  const memberRes = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/members`, {
    method: 'POST',
    headers: authHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify({
      user_id: targetUserId,
      welcome_data: added.encodedWelcome
    })
  })
  if (!memberRes.ok) {
    throw new Error(`Add room member failed with ${memberRes.status}`)
  }

  const commitRes = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify({
      sender_client_id: clientId,
      epoch: added.previousEpoch,
      content_type: 'commit',
      ciphertext: added.encodedCommit,
      transcript_hash: added.transcriptHash
    })
  })
  if (!commitRes.ok) {
    throw new Error(`MLS commit submit failed with ${commitRes.status}`)
  }

  await persistRoomGroup({ mls, db, roomId })
  return {
    roomId,
    epoch: added.epoch,
    targetUserId,
    claimedKeyPackageId: claimed.id
  }
}

/**
 * Poll GET /api/v1/welcomes, join each pending MLS group using stored local KeyPackages,
 * persist the joined ClientState, and consume each Welcome on the server.
 */
export async function pollAndJoinWelcomes({
  mls,
  db,
  token,
  fetchFn = globalThis.fetch
}) {
  if (!token || typeof fetchFn !== 'function') return []

  const listRes = await fetchFn('/api/v1/welcomes', { headers: authHeaders(token) })
  if (!listRes.ok) return []
  const listBody = await listRes.json().catch(() => ({}))
  const pending = Array.isArray(listBody.welcomes) ? listBody.welcomes : []
  if (pending.length === 0) return []

  const localKps = await loadLocalKeyPackages(db)
  const joinedRooms = []

  for (const item of pending) {
    const detailRes = await fetchFn(`/api/v1/welcomes/${encodeURIComponent(item.id)}`, {
      headers: authHeaders(token)
    })
    if (!detailRes.ok) continue
    const detail = await detailRes.json().catch(() => null)
    if (!detail?.welcome_data || !detail?.room_id) continue

    const { welcome, ratchetTree } = mls.decodeWelcomeEnvelope(detail.welcome_data)

    let joined = null
    for (const kp of localKps) {
      try {
        joined = await mls.joinFromWelcome(detail.room_id, {
          welcome,
          keyPackage: kp.keyPackage,
          privateKeyPackage: kp.privateKeyPackage,
          ratchetTree
        })
        break
      } catch {
        // Try next stored KeyPackage
      }
    }

    if (joined) {
      await persistRoomGroup({ mls, db, roomId: detail.room_id })
      await fetchFn(`/api/v1/welcomes/${encodeURIComponent(item.id)}/consume`, {
        method: 'POST',
        headers: authHeaders(token)
      }).catch(() => {})
      joinedRooms.push(joined)
    }
  }

  return joinedRooms
}
