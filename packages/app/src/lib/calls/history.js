/**
 * Persistent call-history helpers.
 *
 * The public API keeps only display-safe call metadata (no signaling payloads,
 * call keys, media tracks, or participant-client maps). Entries are merged by
 * call id, terminal statuses win over stale active rows, and the list is capped
 * to a bounded newest-first window.
 */

export const CALL_HISTORY_LIMIT = 200
export const CALL_HISTORY_META_PREFIX = 'calls.history.v1:'

const VALID_STATUSES = new Set(['active', 'ended', 'missed', 'declined'])
const TERMINAL_STATUSES = new Set(['ended', 'missed', 'declined'])

const finiteNumber = (value) => {
  if (value == null || value === '') return null
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : null
}

const nonEmptyString = (value) => {
  if (value == null) return null
  const string = String(value).trim()
  return string || null
}

/** Storage key for one user's call history on a specific server instance. */
export function callHistoryMetaKey (instanceOrigin = '') {
  const key = String(instanceOrigin ?? '').trim().toLowerCase() || 'default'
  return `${CALL_HISTORY_META_PREFIX}${key}`
}

/** Validates and strips a call history entry to public metadata fields. */
export function normalizeCallHistoryEntry (raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const callId = nonEmptyString(raw.callId ?? raw.call_id)
  if (!callId) return null
  const status = VALID_STATUSES.has(raw.status) ? raw.status : 'ended'
  const duration = finiteNumber(raw.durationSec)
  return {
    callId,
    roomId: nonEmptyString(raw.roomId ?? raw.room_id) ?? '',
    roomName: nonEmptyString(raw.roomName ?? raw.room_name),
    callerName: nonEmptyString(raw.callerName ?? raw.caller_name),
    mode: raw.mode === 'video' ? 'video' : 'voice',
    direction: raw.direction === 'incoming' ? 'incoming' : 'outgoing',
    status,
    durationSec: duration == null ? 0 : Math.max(0, Math.round(duration)),
    startedAt: finiteNumber(raw.startedAt),
    endedAt: finiteNumber(raw.endedAt),
    fromServer: raw.fromServer === true
  }
}

function sortAndLimit (entries, limit) {
  const sorted = [...entries].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
  if (!Number.isFinite(limit) || limit <= 0) return sorted
  return sorted.slice(0, Math.floor(limit))
}

/** Normalizes and sorts a history list, optionally recovering interrupted calls. */
export function normalizeCallHistory (entries, { limit = CALL_HISTORY_LIMIT, recoverActive = false } = {}) {
  const out = []
  for (const raw of Array.isArray(entries) ? entries : []) {
    let entry = normalizeCallHistoryEntry(raw)
    if (!entry) continue
    if (recoverActive && entry.status === 'active') {
      entry = {
        ...entry,
        status: 'ended',
        durationSec: 0,
        endedAt: entry.endedAt ?? entry.startedAt ?? null
      }
    }
    out.push(entry)
  }
  return sortAndLimit(out, limit)
}

/** Parses a persisted history JSON payload. */
export function parseCallHistory (raw, { limit = CALL_HISTORY_LIMIT, recoverActive = true } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { entries: [], recovered: false }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { entries: [], recovered: false }
  }
  if (!Array.isArray(parsed)) return { entries: [], recovered: false }
  const recovered = Boolean(recoverActive && parsed.some((entry) => entry?.status === 'active'))
  return {
    entries: normalizeCallHistory(parsed, { limit, recoverActive }),
    recovered
  }
}

/** Serializes history metadata for local persistence. */
export function serializeCallHistory (entries, { limit = CALL_HISTORY_LIMIT } = {}) {
  return JSON.stringify(normalizeCallHistory(entries, { limit, recoverActive: false }))
}

function lifecycleEntry (base, next) {
  const baseTerminal = TERMINAL_STATUSES.has(base.status)
  const nextTerminal = TERMINAL_STATUSES.has(next.status)
  if (baseTerminal && !nextTerminal) return base
  if (!baseTerminal && nextTerminal) return next
  // Server history does not preserve per-device missed/declined state; do not
  // let a generic server "ended" row erase a local missed/declined row.
  if ((base.status === 'missed' || base.status === 'declined') && next.fromServer && next.status === 'ended') {
    return base
  }
  if (next.fromServer && !base.fromServer) return next
  if (base.fromServer && !next.fromServer) return base
  const baseTime = base.endedAt ?? base.startedAt ?? 0
  const nextTime = next.endedAt ?? next.startedAt ?? 0
  return nextTime >= baseTime ? next : base
}

function mergeEntryPair (base, next) {
  const lifecycle = lifecycleEntry(base, next)
  const startedAt = next.fromServer && next.startedAt != null
    ? next.startedAt
    : base.fromServer && base.startedAt != null
      ? base.startedAt
      : next.startedAt ?? base.startedAt
  const roomName = next.fromServer
    ? (next.roomName || base.roomName)
    : (base.roomName || next.roomName)
  return {
    callId: base.callId,
    roomId: next.roomId || base.roomId,
    roomName,
    callerName: next.callerName || base.callerName,
    mode: next.fromServer ? next.mode : (base.mode || next.mode),
    direction: next.fromServer ? next.direction : (base.direction || next.direction),
    status: lifecycle.status,
    durationSec: lifecycle.durationSec,
    startedAt,
    endedAt: lifecycle.endedAt,
    fromServer: Boolean(base.fromServer || next.fromServer)
  }
}

/** Merges local and server history entries by call id, newest first. */
export function mergeCallHistory (baseEntries = [], incomingEntries = [], { limit = CALL_HISTORY_LIMIT } = {}) {
  const merged = new Map()
  const visit = (entries) => {
    for (const raw of Array.isArray(entries) ? entries : []) {
      const entry = normalizeCallHistoryEntry(raw)
      if (!entry) continue
      const existing = merged.get(entry.callId)
      merged.set(entry.callId, existing ? mergeEntryPair(existing, entry) : entry)
    }
  }
  visit(baseEntries)
  visit(incomingEntries)
  return sortAndLimit([...merged.values()], limit)
}
