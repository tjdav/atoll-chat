/**
 * Timeline grouping helpers (V2-45).
 *
 * Messages from the same sender form one visual run when they are less than
 * five minutes apart and fall on the same calendar day. Day separators use the
 * local calendar day, matching what the thread displays.
 */

export const GROUP_WINDOW_MS = 5 * 60 * 1000

/**
 * Local calendar day key (e.g. `Wed Dec 13 2026`), used to split separators.
 *
 * @param {number | string | Date | null | undefined} value
 */
export function dayKey(value) {
  return new Date(Number(value) || 0).toDateString()
}

/**
 * True when `current` continues the visual run started by `previous`.
 * Local messages (`kind: 'local'`) always break runs.
 *
 * @param {{ kind?: string, sender?: string, createdAt?: number } | null | undefined} previous
 * @param {{ kind?: string, sender?: string, createdAt?: number } | null | undefined} current
 * @param {number} [windowMs]
 */
export function sameSenderRun(previous, current, windowMs = GROUP_WINDOW_MS) {
  if (!previous || !current) return false
  if (previous.kind !== 'message' || current.kind !== 'message') return false
  if (!previous.sender || previous.sender !== current.sender) return false
  if (dayKey(previous.createdAt) !== dayKey(current.createdAt)) return false
  const gap = Math.abs(Number(current.createdAt ?? 0) - Number(previous.createdAt ?? 0))
  return gap <= windowMs
}

/**
 * Human label for a day separator: Today, Yesterday, or a short date.
 * `now` is injectable for tests.
 *
 * @param {number} value
 * @param {{ now?: number, todayLabel: string, yesterdayLabel: string,
 *   formatDate: (date: Date, options: object) => string }} options
 */
export function dayLabel(value, { now = Date.now(), todayLabel, yesterdayLabel, formatDate }) {
  const date = new Date(Number(value) || 0)
  const today = new Date(now)
  const yesterday = new Date(now)
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return todayLabel
  if (date.toDateString() === yesterday.toDateString()) return yesterdayLabel
  return formatDate(date, {
    year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
    month: 'short',
    day: 'numeric'
  })
}

/**
 * Counts messages that arrived after `lastId` and deserve an unseen badge
 * (own messages never count).
 *
 * @param {{ id: string, sender?: string }[]} messages
 * @param {string | null} lastId
 * @param {{ self?: string }} [options]
 */
export function unseenAfter(messages = [], lastId = null, { self = 'You' } = {}) {
  if (!lastId) return 0
  const index = messages.findIndex((message) => message.id === lastId)
  const fresh = index >= 0 ? messages.slice(index + 1) : messages
  return fresh.filter((message) => message.sender !== self).length
}

/**
 * Splits an ordered list into consecutive calendar-day groups (newest-first
 * input keeps newest-first groups). Used by the thread and the media grid.
 *
 * @template T
 * @param {T[]} items
 * @param {(item: T) => number | string | Date | null | undefined} getTime
 * @returns {{ key: string, timestamp: number, items: T[] }[]}
 */
export function groupByDay(items = [], getTime = () => 0) {
  const groups = []
  let current = null
  for (const item of items) {
    const timestamp = Number(getTime(item)) || 0
    const key = dayKey(timestamp)
    if (!current || current.key !== key) {
      current = { key, timestamp, items: [] }
      groups.push(current)
    }
    current.items.push(item)
  }
  return groups
}

/**
 * Start of the local calendar day for a timestamp (stable grouping key).
 *
 * @param {number | string | Date | null | undefined} value
 */
export function startOfDay(value) {
  const date = new Date(Number(value) || 0)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}
