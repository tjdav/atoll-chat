import {
  ATOLL_MLS_CIPHERSUITE_ID,
  deserializeMlsValue,
  serializeMlsValue
} from './mls-engine.js'

const KP_META_KEY = 'mls_keypackages'
const KP_ROTATED_META_KEY = 'key_packages_rotated_at'
const groupMetaKey = (roomId) => `mls_group:${roomId}`

/** Keep this many unconsumed KeyPackages on the server per device (V2-89). */
export const KEY_PACKAGE_TARGET = 20
/** Top up once the unconsumed count drops below this. */
export const KEY_PACKAGE_LOW_WATER = 5
/** Rotate the whole set after 30 days. */
export const KEY_PACKAGE_ROTATION_MS = 30 * 24 * 60 * 60 * 1000
/** The server's hard per-device cap (`SERVER_MAX_KEYPACKAGES_PER_DEVICE`). */
const KEY_PACKAGE_SERVER_CAP = 50

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function readMeta(store, key) {
  if (!store || typeof store.get !== 'function') return null
  try {
    return (await store.get(key)) ?? null
  } catch {
    return null
  }
}

async function writeMeta(store, key, value) {
  if (!store || typeof store.put !== 'function') return false
  try {
    await store.put(key, value)
    return true
  } catch {
    return false
  }
}

const authHeaders = (token, extra = {}) => (
  token ? { ...extra, authorization: `Bearer ${token}` } : extra
)

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes))

const fromBase64 = (value) => {
  const base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), (char) => char.charCodeAt(0))
}

/** CoreCrypto owns its keystore and commit delivery; ts-mls needs local snapshots. */
const isCoreEngine = (mls) => mls?.engineKind === 'corecrypto'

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
 * Persist an MLS group's state. CoreCrypto persists itself, so this is a no-op
 * for it; the ts-mls engine writes a ClientState snapshot.
 */
export async function persistRoomGroup({ mls, db, roomId }) {
  if (isCoreEngine(mls)) return
  if (!db || typeof db.put !== 'function') return
  const snapshot = mls.exportGroupState(roomId)
  if (snapshot) {
    await db.put('meta', groupMetaKey(roomId), snapshot)
  }
}

/**
 * Restore an MLS group. CoreCrypto checks its own database; ts-mls imports the
 * stored snapshot.
 */
export async function restoreRoomGroup({ mls, db, roomId }) {
  if (mls.hasGroup(roomId)) return true
  if (typeof mls.ensureGroup === 'function') {
    try {
      return await mls.ensureGroup(roomId)
    } catch {
      return false
    }
  }
  if (!db || typeof db.get !== 'function') return false
  const snapshot = await db.get('meta', groupMetaKey(roomId))
  if (!snapshot) return false
  return mls.importGroupState(roomId, snapshot)
}

/**
 * Keeps the device's server-side KeyPackage pool healthy (V2-89):
 * - tops up to `targetCount` (default 20) once the pool drops below the low
 *   water mark (default 5),
 * - rotates the whole pool every 30 days, uploading replacements before
 *   deleting the old packages,
 * - retries the upload up to three times and never blocks boot on failure.
 *
 * `meta` is a tiny `{ get(key), put(key, value) }` store for the last rotation
 * time (defaults to the `meta` table of `db`).
 */
/**
 * Unconsumed key package count for one client from the server count payload.
 *
 * The server returns `{ total, by_client: { [client_id]: n } }`. A missing
 * entry means zero packages for that client, not the other devices' total;
 * older payloads used `{ devices: [{ client_id, unconsumed_count }] }`.
 */
export function keyPackageCountForClient(body, clientId) {
  if (!body || typeof body !== 'object') return 0
  if (body.by_client && typeof body.by_client === 'object') {
    return Number(body.by_client[clientId] ?? 0)
  }
  if (Array.isArray(body.devices)) {
    const match = body.devices.find((device) => device.client_id === clientId)
    return Number(match?.unconsumed_count ?? 0)
  }
  return Number(body.total ?? body.unconsumed_count ?? 0)
}

export async function ensureKeyPackages({
  mls,
  db,
  meta,
  userId,
  clientId,
  token,
  minCount,
  targetCount = KEY_PACKAGE_TARGET,
  lowWater = KEY_PACKAGE_LOW_WATER,
  rotateAfterMs = KEY_PACKAGE_ROTATION_MS,
  now = Date.now(),
  fetchFn = globalThis.fetch,
  sleep = defaultSleep,
  maxUploadAttempts = 3
} = {}) {
  if (!token || !clientId || typeof fetchFn !== 'function') return { uploaded: 0, reason: 'unavailable' }

  const target = Math.max(1, Number(minCount ?? targetCount) || KEY_PACKAGE_TARGET)
  // An explicit minCount keeps the old "fill whenever below" behavior.
  const water = minCount != null ? target : Math.min(lowWater, target)
  const metaStore = meta ?? (db ? { get: (key) => db.get('meta', key), put: (key, value) => db.put('meta', key, value) } : null)

  let existingCount = 0
  try {
    const countRes = await fetchFn('/api/v1/keypackages/count', { headers: authHeaders(token) })
    if (!countRes.ok) return { uploaded: 0, reason: 'count_failed' }
    const body = await countRes.json().catch(() => ({}))
    existingCount = keyPackageCountForClient(body, clientId)
  } catch {
    return { uploaded: 0, reason: 'count_failed' }
  }

  const core = isCoreEngine(mls)

  /** Generates `needed` packages and uploads them, retrying the same batch. */
  const generateAndUpload = async (needed, existing) => {
    const stored = core ? [] : await loadLocalKeyPackages(db)
    const batch = []

    for (let i = 0; i < needed; i++) {
      const kp = await mls.generateKeyPackage(`${userId}:${clientId}`)
      const isLastResort = existing === 0 && i === needed - 1
      if (core) {
        batch.push({
          client_id: clientId,
          cipher_suite: ATOLL_MLS_CIPHERSUITE_ID,
          key_package_data: toBase64(kp.serialize()),
          is_last_resort: isLastResort
        })
      } else {
        stored.push({
          keyPackage: kp.keyPackage,
          privateKeyPackage: kp.privateKeyPackage,
          encodedKeyPackage: kp.encodedKeyPackage
        })
        batch.push({
          client_id: clientId,
          cipher_suite: ATOLL_MLS_CIPHERSUITE_ID,
          key_package_data: kp.encodedKeyPackage,
          is_last_resort: isLastResort
        })
      }
    }

    let lastError = null
    for (let attempt = 1; attempt <= maxUploadAttempts; attempt++) {
      try {
        const uploadRes = await fetchFn('/api/v1/keypackages', {
          method: 'POST',
          headers: authHeaders(token, { 'content-type': 'application/json' }),
          body: JSON.stringify({ packages: batch })
        })
        if (uploadRes.ok) {
          if (!core) await saveLocalKeyPackages(db, stored)
          return await uploadRes.json().catch(() => ({ uploaded: batch.length }))
        }
        lastError = new Error(`KeyPackage upload failed with ${uploadRes.status}`)
        // A quota error will not clear by retrying.
        if (uploadRes.status === 409) break
      } catch (error) {
        lastError = error
      }
      if (attempt < maxUploadAttempts) await sleep(250 * attempt)
    }
    throw lastError ?? new Error('KeyPackage upload failed')
  }

  const rotatedAtRaw = await readMeta(metaStore, KP_ROTATED_META_KEY)
  const rotatedAt = Number(rotatedAtRaw) || null
  const rotationDue = rotatedAt != null && now - rotatedAt > rotateAfterMs

  if (rotationDue) {
    const rotationStartedAt = new Date(now).toISOString()
    // Quota pressure: the server caps packages per device, so a full pool
    // must make room before the replacements are uploaded.
    const deleteOld = () => fetchFn('/api/v1/keypackages', {
      method: 'DELETE',
      headers: authHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ client_id: clientId, before: rotationStartedAt })
    })
    if (existingCount + target > KEY_PACKAGE_SERVER_CAP) await deleteOld()

    const uploaded = await generateAndUpload(target, existingCount)
    // Only drop the old packages once the replacements exist.
    const deleteRes = await deleteOld()
    const deleted = deleteRes.ok ? Number((await deleteRes.json().catch(() => ({})))?.deleted ?? 0) : 0
    await writeMeta(metaStore, KP_ROTATED_META_KEY, String(now))
    return {
      uploaded: Number(uploaded?.uploaded ?? target),
      rotated: true,
      deleted,
      unconsumed_count: Number(uploaded?.unconsumed_count ?? target)
    }
  }

  // First run starts the rotation clock without deleting anything.
  if (rotatedAt == null) await writeMeta(metaStore, KP_ROTATED_META_KEY, String(now))

  if (existingCount >= water) return { uploaded: 0, unconsumed_count: existingCount }

  const uploaded = await generateAndUpload(target - existingCount, existingCount)
  return uploaded
}

/**
 * Initialize a new MLS group for a room.
 */
export async function createEncryptedRoomGroup({ mls, db, roomId, userId }) {
  if (isCoreEngine(mls)) {
    return mls.createGroup(roomId)
  }
  const creatorKp = await mls.generateKeyPackage(userId)
  const info = await mls.createGroup(roomId, creatorKp)
  await persistRoomGroup({ mls, db, roomId })
  return info
}

/**
 * Claim a target user's KeyPackage and add them to the room's MLS group.
 *
 * With CoreCrypto the commit bundle (welcome + commit) is delivered by the
 * engine's transport; with ts-mls the welcome is posted to the members endpoint
 * and the commit to the messages endpoint here.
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

  if (isCoreEngine(mls)) {
    if (typeof mls.ready === 'function') await mls.ready()
    const cc = mls.module
    const keyPackageBytes = fromBase64(claimed.key_package_data)
    const bundle = await mls.addMember(roomId, new cc.KeyPackage(keyPackageBytes), { targetUserId })
    return {
      roomId,
      targetUserId,
      claimedKeyPackageId: claimed.id,
      welcome: Boolean(bundle?.welcome)
    }
  }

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
 * Discards an unsubmitted ts-mls commit by reloading the last persisted
 * snapshot. CoreCrypto manages its own pending commit.
 */
export async function rollbackRoomGroup({ mls, db, roomId }) {
  if (isCoreEngine(mls) || !db || typeof db.get !== 'function') return false
  const snapshot = await db.get('meta', groupMetaKey(roomId))
  if (!snapshot) return false
  return mls.importGroupState(roomId, snapshot)
}

/**
 * Applies the server's pending MLS removes for a room: lists them, creates one
 * remove commit for every queued target still in the group, submits it and
 * only then consumes the removes.
 *
 * A concurrent member may win the epoch race; a rejected commit rolls the
 * local ts-mls group back to its persisted snapshot and the removes stay
 * queued for the next round.
 */
export async function processPendingRemoves({
  mls,
  db,
  roomId,
  selfUserId = null,
  clientId = null,
  token,
  fetchFn = globalThis.fetch
}) {
  const skipped = { processed: 0, targets: [] }
  if (!token || typeof fetchFn !== 'function') return skipped

  const headers = authHeaders(token)
  const listRes = await fetchFn(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-removes`,
    { headers }
  )
  if (!listRes.ok) return skipped
  const body = await listRes.json().catch(() => ({}))
  const removes = (body.removes ?? []).filter((row) =>
    row?.id &&
    row.target_user_id &&
    row.target_user_id !== selfUserId &&
    !row.remove_confirmed_at
  )
  if (removes.length === 0) return skipped

  await restoreRoomGroup({ mls, db, roomId })
  const targetUserIds = [...new Set(removes.map((row) => row.target_user_id))]

  if (isCoreEngine(mls)) {
    const bundle = await mls.removeMembers(roomId, targetUserIds)
    if (!bundle) return skipped
  } else {
    const removed = await mls.removeMembers(roomId, targetUserIds)
    if (!removed) return skipped
    const commitRes = await fetchFn(
      `/api/v1/rooms/${encodeURIComponent(roomId)}/messages`,
      {
        method: 'POST',
        headers: authHeaders(token, { 'content-type': 'application/json' }),
        body: JSON.stringify({
          sender_client_id: clientId,
          epoch: removed.previousEpoch,
          content_type: 'commit',
          ciphertext: removed.encodedCommit,
          transcript_hash: removed.transcriptHash
        })
      }
    )
    if (!commitRes.ok) {
      await rollbackRoomGroup({ mls, db, roomId })
      throw new Error(`MLS remove commit failed with ${commitRes.status}`)
    }
    await persistRoomGroup({ mls, db, roomId })
  }

  let processed = 0
  for (const row of removes) {
    const consumeRes = await fetchFn(
      `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-removes/${encodeURIComponent(row.id)}/consume`,
      { method: 'POST', headers }
    )
    if (consumeRes.ok || consumeRes.status === 404) processed += 1
  }
  return { processed, targets: targetUserIds }
}

/**
 * Poll pending welcomes, join each MLS group, and consume the welcome.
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

  const core = isCoreEngine(mls)
  const localKps = core ? [] : await loadLocalKeyPackages(db)
  const joinedRooms = []

  for (const item of pending) {
    const detailRes = await fetchFn(`/api/v1/welcomes/${encodeURIComponent(item.id)}`, {
      headers: authHeaders(token)
    })
    if (!detailRes.ok) continue
    const detail = await detailRes.json().catch(() => null)
    if (!detail?.welcome_data || !detail?.room_id) continue

    let joined = null
    if (core) {
      try {
        if (typeof mls.ready === 'function') await mls.ready()
        const welcome = new mls.module.Welcome(fromBase64(detail.welcome_data))
        joined = await mls.joinFromWelcome(detail.room_id, welcome)
      } catch {
        joined = null
      }
    } else {
      const { welcome, ratchetTree } = mls.decodeWelcomeEnvelope(detail.welcome_data)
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
    }

    if (joined) {
      await persistRoomGroup({ mls, db, roomId: detail.room_id })
      await fetchFn(`/api/v1/welcomes/${encodeURIComponent(item.id)}/consume`, {
        method: 'POST',
        headers: authHeaders(token)
      }).catch(() => {})
      // CoreCrypto's processWelcomeMessage result is engine-specific; the
      // authoritative room id comes from the Welcome detail.
      joinedRooms.push({
        ...(joined && typeof joined === 'object' ? joined : {}),
        roomId: detail.room_id
      })
    }
  }

  return joinedRooms
}
