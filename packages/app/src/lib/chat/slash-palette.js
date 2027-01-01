/**
 * Slash-palette filtering, grouping and navigation (V2-13).
 *
 * Commands are grouped Core → Extensions → Sessions (bots are v2) and sorted
 * alphabetically inside a group. Navigation only ever lands on commands, never
 * on group headers, and wraps around the ends.
 */

export const GROUP_ORDER = Object.freeze(['core', 'bot', 'extension', 'session'])
export const GROUP_TITLES = Object.freeze({
  core: 'CORE',
  bot: 'APPS',
  extension: "THIS ROOM'S EXTENSIONS",
  session: 'SESSIONS'
})

/**
 * Maps a command source to its palette group.
 *
 * @param {string | null | undefined} source
 * @returns {'core' | 'extension' | 'session'}
 */
export function groupForSource(source) {
  const value = String(source ?? 'core').toLowerCase()
  if (value === 'core') return 'core'
  if (value === 'bot' || value === 'bots') return 'bot'
  if (value === 'session' || value === 'sessions') return 'session'
  return 'extension'
}

/**
 * Filter ranks: prefix match on the name first, then substring on the name,
 * then substring on the description. Case-insensitive, no fuzzy matching.
 *
 * @param {{ name: string, description?: string }} command
 * @param {string} query without the leading slash
 * @returns {number} rank (lower is better) or -1 when filtered out
 */
export function matchRank(command, query) {
  const q = String(query ?? '').toLowerCase()
  if (!q) return 0
  const name = String(command?.name ?? '').toLowerCase()
  if (name.startsWith(q)) return 0
  if (name.includes(q)) return 1
  if (String(command?.description ?? '').toLowerCase().includes(q)) return 2
  return -1
}

/**
 * Flattens commands into palette rows with group headers.
 * Headers carry `{ type: 'header', group }`; commands carry
 * `{ type: 'command', group, command }` and a stable `rowId`.
 *
 * @param {{ name: string, source?: string, description?: string }[]} commands
 * @param {string} query
 */
export function buildPaletteRows(commands = [], query = '') {
  const ranked = []
  for (const command of commands) {
    const rank = matchRank(command, query)
    if (rank >= 0) {
      const group = groupForSource(command.source)
      const botHandle = String(command.botHandle ?? '').trim()
      const groupKey = group === 'bot' ? `bot:${botHandle}` : group
      ranked.push({ rank, group, groupKey, botHandle, command })
    }
  }
  ranked.sort((a, b) => {
    const groupDelta = GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)
    if (groupDelta !== 0) return groupDelta
    if (a.group === 'bot' && a.botHandle !== b.botHandle) {
      return a.botHandle.localeCompare(b.botHandle)
    }
    if (a.rank !== b.rank) return a.rank - b.rank
    return String(a.command.name).localeCompare(String(b.command.name))
  })

  const rows = []
  let currentGroupKey = null
  for (const entry of ranked) {
    if (entry.groupKey !== currentGroupKey) {
      currentGroupKey = entry.groupKey
      const label = entry.group === 'bot' && entry.botHandle
        ? `${GROUP_TITLES.bot} · @${entry.botHandle}`
        : GROUP_TITLES[entry.group]
      rows.push({ type: 'header', group: entry.group, groupKey: entry.groupKey, label })
    }
    rows.push({
      type: 'command',
      group: entry.group,
      groupKey: entry.groupKey,
      command: entry.command,
      rowId: `cmd-${entry.command.name}`
    })
  }
  return rows
}

/** Indices of selectable (command) rows. */
export function selectableIndices(rows = []) {
  const indices = []
  rows.forEach((row, index) => { if (row?.type === 'command') indices.push(index) })
  return indices
}

/**
 * First selectable index at or after `from`, wrapping to the first command.
 *
 * @param {object[]} rows
 * @param {number} from
 */
export function firstSelectable(rows, from = 0) {
  const selectable = selectableIndices(rows)
  if (selectable.length === 0) return -1
  return selectable.find((index) => index >= from) ?? selectable[0]
}

/**
 * Moves the selection by `delta` commands, skipping headers and wrapping.
 *
 * @param {object[]} rows
 * @param {number} currentIndex
 * @param {number} delta
 */
export function moveSelection(rows, currentIndex, delta) {
  const selectable = selectableIndices(rows)
  if (selectable.length === 0) return -1
  const position = selectable.indexOf(currentIndex)
  const base = position === -1 ? (delta > 0 ? -1 : 0) : position
  const next = (base + delta + selectable.length) % selectable.length
  return selectable[next]
}
