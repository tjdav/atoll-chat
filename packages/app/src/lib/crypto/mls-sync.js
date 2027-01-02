const KP_ROTATED_META_KEY = 'key_packages_rotated_at'

/** CoreCrypto MLS 128-bit cipher suite id (MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519). */
export const ATOLL_MLS_CIPHERSUITE_ID = 1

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

const toBase64 = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

const fromBase64 = (value) => {
  const base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** Production supports Wire CoreCrypto only; fail closed with a clear error. */
function requireCoreCrypto(mls) {
  if (!mls || mls.engineKind !== 'corecrypto') {
    const error = new Error('CoreCrypto MLS engine is required')
    error.code = 'corecrypto_unavailable'
    throw error
  }
  return mls
}

const readyEngine = async (mls) => {
  requireCoreCrypto(mls)
  if (typeof mls.ready === 'function') await mls.ready()
  return mls
}

/**
 * CoreCrypto persists its own MLS group state inside its encrypted database;
 * this stays as a no-op helper for callers that persist after mutations.
 */
export async function persistRoomGroup() {}

/**
 * Re-attaches a persisted CoreCrypto conversation after reload.
 */
export async function restoreRoomGroup({ mls, roomId }) {
  if (!mls || !roomId) return false
  if (mls.hasGroup(roomId)) return true
  if (typeof mls.ensureGroup !== 'function') return false
  try {
    return Boolean(await mls.ensureGroup(roomId))
  } catch {
    return false
  }
}

/**
 * CoreCrypto owns commit rollback/recovery; retained for API compatibility.
 */
export async function rollbackRoomGroup() {
  return false
}

/**
 * Unconsumed key package count for one client from the server count payload.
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

/**
 * Keeps the device's server-side CoreCrypto KeyPackage pool healthy:
 * - tops up to `targetCount` once below the low-water mark,
 * - rotates the whole pool after 30 days (upload replacements first),
 * - retries uploads up to three times.
 */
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
  await readyEngine(mls)

  const target = Math.max(1, Number(minCount ?? targetCount) || KEY_PACKAGE_TARGET)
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

  const generateAndUpload = async (needed, existing) => {
    const batch = []
    for (let i = 0; i < needed; i++) {
      const kp = await mls.generateKeyPackage()
      const serialized = typeof kp?.serialize === 'function'
        ? kp.serialize()
        : (kp instanceof Uint8Array ? kp : null)
      if (!serialized) {
        const error = new Error('CoreCrypto KeyPackage serialization failed')
        error.code = 'keypackage_serialize_failed'
        throw error
      }
      batch.push({
        client_id: clientId,
        cipher_suite: ATOLL_MLS_CIPHERSUITE_ID,
        key_package_data: toBase64(serialized),
        is_last_resort: existing === 0 && i === needed - 1
      })
    }

    let lastError = null
    for (let attempt = 1; attempt <= maxUploadAttempts; attempt++) {
      try {
        const uploadRes = await fetchFn('/api/v1/keypackages', {
          method: 'POST',
          headers: authHeaders(token, { 'content-type': 'application/json' }),
          body: JSON.stringify({ packages: batch })
        })
        if (uploadRes.ok) return await uploadRes.json().catch(() => ({ uploaded: batch.length }))
        lastError = new Error(`KeyPackage upload failed with ${uploadRes.status}`)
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
    const deleteOld = () => fetchFn('/api/v1/keypackages', {
      method: 'DELETE',
      headers: authHeaders(token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ client_id: clientId, before: rotationStartedAt })
    })
    if (existingCount + target > KEY_PACKAGE_SERVER_CAP) await deleteOld()
    const uploaded = await generateAndUpload(target, existingCount)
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

  if (rotatedAt == null) await writeMeta(metaStore, KP_ROTATED_META_KEY, String(now))
  if (existingCount >= water) return { uploaded: 0, unconsumed_count: existingCount }
  return generateAndUpload(target - existingCount, existingCount)
}

/**
 * Initializes the local CoreCrypto group for a room.
 */
export async function createEncryptedRoomGroup({ mls, roomId }) {
  await readyEngine(mls)
  const info = await mls.createGroup(roomId)
  return info ?? { roomId }
}

/**
 * Adds one target client (human device or bot) to the room MLS group using a
 * queued KeyPackage. CoreCrypto's transport posts the commit and routes the
 * Welcome to `/members` for humans or `/rooms/{id}/bots/{bot_id}/welcome`
 * for bots.
 */
export async function addMemberByKeyPackage({
  mls,
  roomId,
  targetUserId = null,
  targetBotId = null,
  targetClientId = null,
  keyPackageData,
  keyPackageId = null,
  pendingAddId = null
}) {
  await readyEngine(mls)
  if (!(await restoreRoomGroup({ mls, roomId }))) {
    throw new Error(`No MLS group state for room '${roomId}'`)
  }
  const cc = mls.module
  if (!cc) {
    const error = new Error('CoreCrypto MLS module is not initialized')
    error.code = 'corecrypto_unavailable'
    throw error
  }
  const keyPackage = new cc.KeyPackage(fromBase64(keyPackageData))
  const bundle = await mls.addMember(roomId, keyPackage, {
    targetUserId,
    targetBotId,
    targetClientId,
    pendingAddId
  })
  return {
    roomId,
    targetUserId,
    targetBotId,
    targetClientId,
    pendingAddId,
    claimedKeyPackageId: keyPackageId,
    welcome: Boolean(bundle?.welcome)
  }
}

/**
 * Queues pending adds for a user member (every device with a KeyPackage) and
 * immediately applies them from the local group.
 */
export async function addMemberByUserId({
  mls,
  roomId,
  targetUserId,
  clientId,
  token,
  fetchFn = globalThis.fetch
}) {
  await readyEngine(mls)
  if (!(await restoreRoomGroup({ mls, roomId }))) {
    throw new Error(`No MLS group state for room '${roomId}'`)
  }
  const memberRes = await fetchFn(`/api/v1/rooms/${encodeURIComponent(roomId)}/members`, {
    method: 'POST',
    headers: authHeaders(token, { 'content-type': 'application/json' }),
    body: JSON.stringify({ user_id: targetUserId })
  })
  if (!memberRes.ok) throw await responseError(memberRes, 'Add room member failed')
  const processed = await processPendingAdds({
    mls,
    roomId,
    selfUserId: null,
    clientId,
    token,
    fetchFn
  })
  const epoch = typeof mls.getEpoch === 'function' ? await mls.getEpoch(roomId) : undefined
  return { roomId, epoch, targetUserId, ...processed }
}

async function consumePendingAdd({ roomId, addId, token, fetchFn }) {
  const res = await fetchFn(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-adds/${encodeURIComponent(addId)}/consume`,
    { method: 'POST', headers: authHeaders(token) }
  )
  return res.ok || res.status === 404 || res.status === 409
}

function normalizePendingTarget(row) {
  const targetUserId = row?.target_user_id ?? null
  const targetBotId = row?.target_bot_id ?? row?.bot_id ?? null
  const isBot = Boolean(targetBotId && !targetUserId)
  const identity = targetUserId ?? (isBot ? targetBotId : null)
  const clientId = row?.target_client_id ?? (isBot ? `bot-${targetBotId}` : null)
  if (!identity) return null
  return {
    targetUserId: targetUserId || null,
    targetBotId: isBot ? targetBotId : null,
    identity,
    clientId,
    isBot
  }
}

/**
 * Applies queued human and bot MLS adds: skips clients already present,
 * performs exact-client remove/re-add when repair is requested, and consumes
 * each pending row after the commit/Welcome is delivered.
 */
export async function processPendingAdds({
  mls,
  roomId,
  selfUserId = null,
  clientId = null,
  token,
  fetchFn = globalThis.fetch,
  maxRounds = 3
} = {}) {
  const result = { processed: 0, added: 0, targets: [] }
  if (!roomId || !token || typeof fetchFn !== 'function') return result
  await readyEngine(mls)
  await restoreRoomGroup({ mls, roomId })
  if (!mls.hasGroup(roomId)) return result

  for (let round = 0; round < maxRounds; round += 1) {
    const listRes = await fetchFn(
      `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-adds`,
      { headers: authHeaders(token) }
    )
    if (!listRes.ok) return result
    const body = await listRes.json().catch(() => ({}))
    const rows = (Array.isArray(body.pending_adds) ? body.pending_adds : [])
      .map((row) => ({ row, target: normalizePendingTarget(row) }))
      .filter(({ row, target }) => row?.id && row?.key_package_data && target?.clientId)
    if (rows.length === 0) break

    let conflicted = false
    for (const { row, target } of rows) {
      let alreadyPresent = false
      try {
        alreadyPresent = Boolean(await mls.hasClient?.(roomId, target.identity, target.clientId))
      } catch {
        alreadyPresent = false
      }
      const isSelfTarget = !target.isBot && target.targetUserId === selfUserId && target.clientId === clientId
      if (alreadyPresent && row.repair && !isSelfTarget) {
        const removed = typeof mls.removeClient === 'function'
          ? await mls.removeClient(roomId, target.identity, target.clientId)
          : await mls.removeMembers(roomId, [target.identity])
        if (!removed) throw new Error('MLS repair target is not in the group')
      } else if (alreadyPresent) {
        if (row.repair && isSelfTarget) continue
        if (await consumePendingAdd({ roomId, addId: row.id, token, fetchFn })) {
          result.processed += 1
          result.targets.push(target.clientId)
        }
        continue
      }

      try {
        await addMemberByKeyPackage({
          mls,
          roomId,
          targetUserId: target.targetUserId,
          targetBotId: target.targetBotId,
          targetClientId: target.clientId,
          keyPackageData: row.key_package_data,
          keyPackageId: row.key_package_id ?? null,
          pendingAddId: row.id,
          clientId,
          token,
          fetchFn
        })
      } catch (error) {
        if (error?.status === 409 && error?.code === 'epoch_mismatch') {
          conflicted = true
          break
        }
        if (error?.status === 409 && error?.code === 'already_consumed') continue
        throw error
      }

      result.added += 1
      if (await consumePendingAdd({ roomId, addId: row.id, token, fetchFn })) {
        result.processed += 1
        result.targets.push(target.clientId)
      }
    }
    if (!conflicted) break
    await restoreRoomGroup({ mls, roomId })
  }

  return result
}

/**
 * Applies queued human and bot MLS removes. CoreCrypto delivers the remove
 * commit through its transport; rows are consumed only after the commit.
 */
export async function processPendingRemoves({
  mls,
  roomId,
  selfUserId = null,
  clientId = null,
  token,
  fetchFn = globalThis.fetch
}) {
  const skipped = { processed: 0, targets: [] }
  if (!token || typeof fetchFn !== 'function') return skipped
  await readyEngine(mls)

  const headers = authHeaders(token)
  const listRes = await fetchFn(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-removes`,
    { headers }
  )
  if (!listRes.ok) return skipped
  const body = await listRes.json().catch(() => ({}))
  const removes = (body.removes ?? [])
    .map((row) => ({ row, target: normalizePendingTarget(row) }))
    .filter(({ row, target }) => {
      if (!row?.id || !target || row.remove_confirmed_at) return false
      if (target.isBot) return true
      if (target.targetUserId !== selfUserId) return true
      return Boolean(target.clientId && target.clientId !== clientId)
    })
  if (removes.length === 0) return skipped

  await restoreRoomGroup({ mls, roomId })
  if (!mls.hasGroup(roomId)) return skipped

  const legacyRows = removes.filter(({ target }) => !target.clientId)
  const clientRows = removes.filter(({ target }) => Boolean(target.clientId))
  const legacyIdentities = [...new Set(legacyRows.map(({ target }) => target.identity))]
  const targets = new Set()
  let processed = 0

  const consumeRow = async ({ row, target }) => {
    const consumeRes = await fetchFn(
      `/api/v1/rooms/${encodeURIComponent(roomId)}/pending-removes/${encodeURIComponent(row.id)}/consume`,
      { method: 'POST', headers }
    )
    if (consumeRes.ok || consumeRes.status === 404) {
      processed += 1
      targets.add(target.identity)
      return true
    }
    return false
  }

  if (legacyIdentities.length > 0) {
    const removed = await mls.removeMembers(roomId, legacyIdentities)
    if (removed) {
      for (const entry of legacyRows) await consumeRow(entry)
    }
  }

  for (const { row, target } of clientRows) {
    let present = true
    try {
      present = Boolean(await mls.hasClient?.(roomId, target.identity, target.clientId))
    } catch {
      present = true
    }
    if (present) {
      if (typeof mls.removeClient === 'function') {
        await mls.removeClient(roomId, target.identity, target.clientId)
      } else {
        await mls.removeMembers(roomId, [target.identity])
      }
    }
    await consumeRow({ row, target })
  }

  return { processed, targets: [...targets] }
}

/**
 * Polls pending human MLS Welcomes, joins each CoreCrypto conversation, and
 * consumes the Welcome.
 */
export async function pollAndJoinWelcomes({
  mls,
  token,
  clientId = null,
  fetchFn = globalThis.fetch
}) {
  if (!token || typeof fetchFn !== 'function') return []
  await readyEngine(mls)

  const listRes = await fetchFn('/api/v1/welcomes', { headers: authHeaders(token) })
  if (!listRes.ok) return []
  const listBody = await listRes.json().catch(() => ({}))
  const pending = (Array.isArray(listBody.welcomes) ? listBody.welcomes : [])
    .filter((item) => !clientId || !item?.recipient_client_id || item.recipient_client_id === clientId)
  if (pending.length === 0) return []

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
    try {
      const cc = mls.module
      if (!cc) throw new Error('CoreCrypto MLS module is not initialized')
      const welcome = new cc.Welcome(fromBase64(detail.welcome_data))
      joined = await mls.joinFromWelcome(detail.room_id, welcome)
    } catch {
      joined = null
    }
    if (!joined) continue

    await fetchFn(`/api/v1/welcomes/${encodeURIComponent(item.id)}/consume`, {
      method: 'POST',
      headers: authHeaders(token)
    }).catch(() => {})
    joinedRooms.push({
      ...(joined && typeof joined === 'object' ? joined : {}),
      roomId: detail.room_id
    })
  }

  return joinedRooms
}
