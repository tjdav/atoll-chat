/**
 * TURN credential cache policy (client spec §15.4).
 *
 * Credentials are reused until 90% of their TTL has elapsed, so a call that
 * starts near expiry still gets a fresh set instead of failing mid-call.
 *
 * @param {{ ttl?: number, fetchedAt?: number } | null} cached
 * @param {number} [now]
 * @returns {boolean} true while the cached credentials are still safe to use
 */
export function turnCacheValid(cached, now = Date.now()) {
  const ttl = Number(cached?.ttl)
  const fetchedAt = Number(cached?.fetchedAt)
  if (!Number.isFinite(ttl) || ttl <= 0) return false
  if (!Number.isFinite(fetchedAt)) return false
  return now < fetchedAt + ttl * 1000 * 0.9
}
