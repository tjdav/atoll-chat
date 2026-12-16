/**
 * Voice list helpers for the read-aloud picker (V2-96).
 *
 * Platforms can expose thousands of voices, so the picker filters by name and
 * renders only the rows in view.
 */

/**
 * Filters voices by a case-insensitive name substring. The default (empty)
 * choice is represented by the caller as `{ name: '' }`.
 *
 * @param {Array<{ name: string }>} voices
 * @param {string} query
 */
export function filterVoices(voices, query) {
  const needle = String(query ?? '').trim().toLowerCase()
  const list = Array.isArray(voices) ? voices : []
  if (!needle) return list
  return list.filter((voice) => String(voice?.name ?? '').toLowerCase().includes(needle))
}

/**
 * Row window to render for a scroll position (with overscan).
 *
 * @param {{ count: number, rowHeight: number, scrollTop: number,
 *   viewportHeight: number, overscan?: number }} options
 * @returns {{ start: number, end: number }}
 */
export function visibleRange({ count, rowHeight, scrollTop, viewportHeight, overscan = 2 }) {
  if (!(count > 0) || !(rowHeight > 0)) return { start: 0, end: 0 }
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1
  return {
    start: Math.max(0, first - overscan),
    end: Math.min(count, first + visible + overscan)
  }
}
