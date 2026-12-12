/**
 * Disappearing messages (V2-116; client spec §11.19).
 *
 * The server only stores ciphertext, so expiry is enforced locally: every
 * message carries an absolute `expiresAt` derived from the room timer at send
 * time, and a periodic cleanup deletes expired rows in full.
 */

/** Selecting a timer does not touch existing messages. */
export function expiresAtFor (timerSeconds, from = Date.now()) {
  const seconds = Number(timerSeconds)
  return Number.isFinite(seconds) && seconds > 0 ? from + seconds * 1000 : null
}

/** True when a message has a timer that has already elapsed. */
export function isExpired (message, now = Date.now()) {
  const expiresAt = Number(message?.expiresAt)
  return Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= now
}

/** Splits rows into expired ids and the rest, for the cleanup task. */
export function partitionExpired (rows, now = Date.now()) {
  const expired = []
  const active = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (isExpired({ expiresAt: row?.expires_at ?? row?.expiresAt }, now)) expired.push(row)
    else active.push(row)
  }
  return { expired, active }
}

/** Short remaining-time label, e.g. `45s`, `12m`, `23h`, `6d`. */
export function formatRemaining (ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  if (total < 60) return `${total}s`
  if (total < 3600) return `${Math.floor(total / 60)}m`
  if (total < 86400) return `${Math.floor(total / 3600)}h`
  return `${Math.floor(total / 86400)}d`
}
