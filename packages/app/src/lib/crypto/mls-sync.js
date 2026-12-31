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

async function responseError(response, fallback) {
  const error = new Error(`${fallback} with ${response?.status ?? 0}`)
  error.status = Number(response?.status ?? 0)
  try {
    const body = await response?.json?.()
    error.code = body?.error ?? body?.code ?? null
  } catch {
    error.code = null
  }
  return error
}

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
 * Adds one target client to the room's MLS group using a KeyPackage that was
 * already claimed (either from a pending add or from the claim endpoint).
 *
 * With CoreCrypto the commit bundle (welcome + commit) is delivered by the
 * engine's transport; with ts-mls the welcome is posted to the members endpoint
 * and the commit to the messages endpoint here. On any delivery failure the
 * local group is rolled back so a retry starts from the last committed state.
 */
export async function addMemberByKeyPackage({
  mls,
  db,
  roomId,
  targetUserId,
  targetClientId = null,
  keyPackageData,
  keyPackageId = null,
  pendingAddId = null,
  clientId,
  token,
  fetchFn = globalThis.fetch
}) {
  await restoreRoomGroup({ mls, db, roomId })
  if (!mls?.hasGroup?.(roomId)) {
    throw new Error(`No MLS group state for room '${roomId}'`)
  }

  if (isCoreEngine(mls)) {
    if (typeof mls.ready === 'function') await mls.ready()
    const cc = mls.module
    const keyPackageBytes = fromBase64(keyPackageData)
    const bundle = await mls.addMember(roomId, new cc.KeyPackage(keyPackageBytes), {
      targetUserId,
      targetClientId,
      pendingAddId
    })
    return {
      roomId,
      targetUserId,
      targetClientId,
      pendingAddId,
      claimedKeyPackageId: keyPackageId,
      welcome: Boolean(bundle?.welcome)
    }
  }

  const added = await mls.addMember(roomId, keyPackageData)
  try {
    // Submit the commit before the Welcome so an epoch race cannot leave an
    // orphan Welcome the target might join into a group the server rejected.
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
      throw await responseError(commitRes, 'MLS commit submit failed')
    }

    const memberBody = {
      user_id: targetUserId,
      welcome_data: added.encodedWelcome
    }
    if (targetClientId) memberBody.client_id = targetClientId
    if (pendingAddId) memberBody.pending_add_id = pendingAddId
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const memberRes = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/members`, {
          method: 'POST',
          headers: authHeaders(token, { 'content-type': 'application/json' }),
          body: JSON.stringify(memberBody)
        })
        if (memberRes.ok) break
        if (memberRes.status === 409 || memberRes.status === 404) break
      } catch {}
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1) ** 2))
    }
  } catch (error) {
    await rollbackRoomGroup({ mls, db, roomId }).catch(() => false)
    throw error
  }

  await persistRoomGroup({ mls, db, roomId })
  return {
    roomId,
    epoch: added.epoch,
    targetUserId,
    targetClientId,
    pendingAddId,
    claimedKeyPackageId: keyPackageId
  }
}

/**
 * Directly add or repair a member for every device with a KeyPackage: the
 * server queues pending adds without a Welcome, then the actor immediately
 * commits each queued add from its own MLS group.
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
  if (!mls?.hasGroup?.(roomId)) {
    throw new Error(`No MLS group state for room '${roomId}'`)
  }

  const memberRes = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/members`, {
    method: 'POST',
    headers: authHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify({ user_id: targetUserId })
  })
  if (!memberRes.ok) {
    throw await responseError(memberRes, 'Add room member failed')
  }

  const processed = await processPendingAdds({
    mls,
    db,
    roomId,
    clientId,
    token,
    fetchFn
  })
  const epoch = typeof mls.getEpoch === 'function' ? await mls.getEpoch(roomId) : undefined
  return {
    roomId,
    epoch,
    targetUserId,
    ...processed
  }
}

async function consumePendingAdd({ roomId, addId, token, fetchFn }) {
  const res = await fetchFn(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-adds/${encodeURIComponent(addId)}/consume`,
    { method: 'POST', headers: authHeaders(token) }
  )
  return res.ok || res.status === 404 || res.status === 409
}

/**
 * Applies the room's queued user MLS adds: lists pending user-target rows,
 * skips clients already in the local MLS group (consuming those rows), and
 * commits each remaining add from its queued KeyPackage. A concurrent commit
 * (`409 epoch_mismatch`) rolls the local group back and re-lists for retry;
 * the pending row is consumed only after the commit succeeds.
 */
export async function processPendingAdds({
  mls,
  db,
  roomId,
  selfUserId = null,
  clientId = null,
  token,
  fetchFn = globalThis.fetch,
  maxRounds = 3
} = {}) {
  const result = { processed: 0, added: 0, targets: [] }
  if (!roomId || !token || typeof fetchFn !== 'function') return result

  await restoreRoomGroup({ mls, db, roomId })
  if (!mls?.hasGroup?.(roomId)) return result

  const submitTsRepairCommit = async (removed) => {
    if (isCoreEngine(mls) || !removed) return
    const commitRes = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'POST',
      headers: authHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({
        sender_client_id: clientId,
        epoch: removed.previousEpoch,
        content_type: 'commit',
        ciphertext: removed.encodedCommit,
        transcript_hash: removed.transcriptHash
      })
    })
    if (!commitRes.ok) {
      await rollbackRoomGroup({ mls, db, roomId }).catch(() => false)
      throw await responseError(commitRes, 'MLS repair remove commit failed')
    }
    await persistRoomGroup({ mls, db, roomId })
  }

  for (let round = 0; round < maxRounds; round += 1) {
    const listRes = await fetchFn(
      `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-adds`,
      { headers: authHeaders(token) }
    )
    if (!listRes.ok) return result
    const body = await listRes.json().catch(() => ({}))
    const rows = (Array.isArray(body.pending_adds) ? body.pending_adds : []).filter((row) =>
      row?.id &&
      row.target_user_id &&
      !row.target_bot_id &&
      row.target_client_id &&
      row.key_package_data
    )
    if (rows.length === 0) break

    let conflicted = false
    for (const row of rows) {
      let alreadyPresent = false
      if (typeof mls.hasClient === 'function') {
        try {
          alreadyPresent = Boolean(await mls.hasClient(roomId, row.target_user_id, row.target_client_id))
        } catch {
          alreadyPresent = false
        }
      }
      const isSelfTarget = row.target_user_id === selfUserId && row.target_client_id === clientId
      if (alreadyPresent && row.repair && !isSelfTarget) {
        // Exact-client repair: remove the stranded leaf, then add it back with
        // the queued KeyPackage so it receives a fresh Welcome at this epoch.
        try {
          const removed = typeof mls.removeClient === 'function'
            ? await mls.removeClient(roomId, row.target_user_id, row.target_client_id)
            : await mls.removeMembers(roomId, [row.target_user_id])
          if (!removed) throw new Error('MLS repair target is not in the group')
          await submitTsRepairCommit(removed)
        } catch (error) {
          if (error?.status === 409 && error?.code === 'epoch_mismatch') {
            await rollbackRoomGroup({ mls, db, roomId }).catch(() => false)
            conflicted = true
            break
          }
          throw error
        }
      } else if (alreadyPresent) {
        // Leave a self-targeted repair for another member to execute.
        if (row.repair && isSelfTarget) continue
        if (await consumePendingAdd({ roomId, addId: row.id, token, fetchFn })) {
          result.processed += 1
          result.targets.push(row.target_client_id)
        }
        continue
      }

      try {
        await addMemberByKeyPackage({
          mls,
          db,
          roomId,
          targetUserId: row.target_user_id,
          targetClientId: row.target_client_id,
          keyPackageData: row.key_package_data,
          keyPackageId: row.key_package_id ?? null,
          pendingAddId: row.id,
          clientId,
          token,
          fetchFn
        })
      } catch (error) {
        if (error?.status === 409 && error?.code === 'epoch_mismatch') {
          await rollbackRoomGroup({ mls, db, roomId }).catch(() => false)
          conflicted = true
          break
        }
        if (error?.status === 409 && error?.code === 'already_consumed') continue
        throw error
      }

      result.added += 1
      if (await consumePendingAdd({ roomId, addId: row.id, token, fetchFn })) {
        result.processed += 1
        result.targets.push(row.target_client_id)
      }
    }
    if (!conflicted) break
    await restoreRoomGroup({ mls, db, roomId })
  }

  return result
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
    !row.remove_confirmed_at &&
    (row.target_user_id !== selfUserId ||
      (row.target_client_id && row.target_client_id !== clientId))
  )
  if (removes.length === 0) return skipped

  await restoreRoomGroup({ mls, db, roomId })
  const core = isCoreEngine(mls)
  const legacyRows = removes.filter((row) => !row.target_client_id)
  const clientRows = removes.filter((row) => Boolean(row.target_client_id))
  const legacyUsers = [...new Set(legacyRows.map((row) => row.target_user_id))]
  const targets = new Set()
  let processed = 0

  const consumeRow = async (row) => {
    const consumeRes = await fetchFn(
      `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-removes/${encodeURIComponent(row.id)}/consume`,
      { method: 'POST', headers }
    )
    if (consumeRes.ok || consumeRes.status === 404) {
      processed += 1
      targets.add(row.target_user_id)
      return true
    }
    return false
  }

  const submitTsCommit = async (removed) => {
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
      throw await responseError(commitRes, 'MLS remove commit failed')
    }
    await persistRoomGroup({ mls, db, roomId })
  }

  if (legacyUsers.length > 0) {
    const removed = core
      ? await mls.removeMembers(roomId, legacyUsers)
      : await mls.removeMembers(roomId, legacyUsers)
    if (removed) {
      if (!core) await submitTsCommit(removed)
      for (const row of legacyRows) await consumeRow(row)
    }
  }

  for (const row of clientRows) {
    let present = true
    if (typeof mls.hasClient === 'function') {
      try {
        present = Boolean(await mls.hasClient(roomId, row.target_user_id, row.target_client_id))
      } catch {
        present = true
      }
    }
    if (present) {
      const removed = typeof mls.removeClient === 'function'
        ? await mls.removeClient(roomId, row.target_user_id, row.target_client_id)
        : await mls.removeMembers(roomId, [row.target_user_id])
      if (removed && !core) await submitTsCommit(removed)
    }
    await consumeRow(row)
  }

  return { processed, targets: [...targets] }
}

/**
 * Poll pending welcomes, join each MLS group, and consume the welcome.
 */
export async function pollAndJoinWelcomes({
  mls,
  db,
  token,
  clientId = null,
  fetchFn = globalThis.fetch
}) {
  if (!token || typeof fetchFn !== 'function') return []

  const listRes = await fetchFn('/api/v1/welcomes', { headers: authHeaders(token) })
  if (!listRes.ok) return []
  const listBody = await listRes.json().catch(() => ({}))
  const pending = (Array.isArray(listBody.welcomes) ? listBody.welcomes : [])
    .filter((item) => !clientId || !item?.recipient_client_id || item.recipient_client_id === clientId)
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
    if (clientId && detail.recipient_client_id && detail.recipient_client_id !== clientId) continue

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
