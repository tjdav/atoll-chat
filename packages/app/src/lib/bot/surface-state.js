/**
 * Client-side surface state helpers: monotonic sequence ordering, expiry,
 * overlay merging and local cache persistence for encrypted surface snapshots.
 */

export function toEpochMs (value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) ? parsed : null
}

export function isSurfaceExpired (snapshot, now = Date.now()) {
  if (!snapshot) return true
  const expiresAt = toEpochMs(snapshot.expires_at ?? snapshot.expiresAt)
  return expiresAt !== null && expiresAt <= now
}

export function isNewerSurfaceSequence (nextSequence, currentSequence) {
  const next = Number(nextSequence ?? 0)
  const current = Number(currentSequence ?? 0)
  if (!Number.isFinite(next) || next < 0) return false
  return next > current
}

export function mergeSurfaceSnapshot ({ shared = null, overlay = null } = {}) {
  if (shared === null && overlay === null) return null
  const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (isPlainObject(shared) && isPlainObject(overlay)) {
    return { ...shared, ...overlay }
  }
  return overlay !== null && overlay !== undefined ? overlay : shared
}

export function createSurfaceStateCache ({ repo, now = () => Date.now() } = {}) {
  if (!repo || typeof repo.get !== 'function' || typeof repo.upsert !== 'function') {
    throw new Error('surface_state_cache repository required')
  }
  const read = async (surfaceId) => {
    const row = await repo.get(surfaceId)
    if (!row) return null
    if (isSurfaceExpired(row, now())) {
      if (typeof repo.remove === 'function') await repo.remove(surfaceId)
      return null
    }
    return row
  }
  const write = async (snapshot) => {
    const surfaceId = snapshot.surface_id ?? snapshot.surfaceId
    if (!surfaceId) throw new Error('surface snapshot requires surface_id')
    const row = {
      surface_id: surfaceId,
      bot_id: snapshot.bot_id ?? snapshot.botId ?? '',
      room_id: snapshot.room_id ?? snapshot.roomId ?? null,
      sequence: Number(snapshot.sequence ?? 0),
      shared_ciphertext: snapshot.shared_ciphertext ?? snapshot.sharedCiphertext ?? null,
      overlay_ciphertext: snapshot.overlay_ciphertext ?? snapshot.overlayCiphertext ?? null,
      expires_at: toEpochMs(snapshot.expires_at ?? snapshot.expiresAt),
      updated_at: now()
    }
    await repo.upsert(row)
    return row
  }
  return {
    read,
    write,
    async apply (surfaceId, remote, { decryptShared, decryptOverlay } = {}) {
      if (!remote) return { applied: false, reason: 'missing_snapshot' }
      if (isSurfaceExpired(remote, now())) return { applied: false, reason: 'expired' }
      const current = await read(surfaceId)
      if (current && !isNewerSurfaceSequence(remote.sequence, current.sequence)) {
        return { applied: false, reason: 'stale_sequence', sequence: Number(current.sequence ?? 0) }
      }
      const shared = typeof decryptShared === 'function'
        ? await decryptShared(remote.shared_ciphertext ?? null)
        : (remote.shared_ciphertext ?? null)
      const overlay = typeof decryptOverlay === 'function'
        ? await decryptOverlay(remote.overlay_ciphertext ?? null)
        : (remote.overlay_ciphertext ?? null)
      const state = mergeSurfaceSnapshot({ shared, overlay })
      const row = await write({
        surface_id: surfaceId,
        bot_id: remote.bot_id,
        room_id: remote.room_id ?? null,
        sequence: remote.sequence,
        shared_ciphertext: remote.shared_ciphertext ?? null,
        overlay_ciphertext: remote.overlay_ciphertext ?? null,
        expires_at: remote.expires_at ?? null
      })
      return { applied: true, sequence: row.sequence, state }
    }
  }
}
