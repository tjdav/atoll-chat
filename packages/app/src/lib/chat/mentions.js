/**
 * @mention helpers (V2-115). Mentions are stored as absolute offsets into the
 * message text, matching client spec §11.14.
 */

/** True when `index` sits inside an odd number of backticks. */
export function isInsideCodeSpan (text, index) {
  let ticks = 0
  for (let i = 0; i < index; i += 1) {
    if (text[i] === '`') ticks += 1
  }
  return ticks % 2 === 1
}

/**
 * Finds the mention token being typed at `cursor`, or null.
 * Returns the `@` position, the cursor end and the partial query.
 */
export function findMentionQuery (text, cursor = String(text ?? '').length) {
  const source = String(text ?? '')
  const at = source.lastIndexOf('@', Math.max(0, cursor - 1))
  if (at < 0 || at >= cursor) return null
  const previous = at > 0 ? source[at - 1] : ''
  if (previous && !/[\s([{>,;:!?]/.test(previous)) return null
  // A space ends the name being typed (names with spaces are inserted whole
  // from the popover), so the query must be one token.
  const query = source.slice(at + 1, cursor)
  if (/[\s]/.test(query)) return null
  if (isInsideCodeSpan(source, at)) return null
  return { start: at, end: cursor, query }
}

/** Replaces the typed `@partial` with `@displayName ` and returns the new mention. */
export function insertMention (text, { start, end, displayName }) {
  const source = String(text ?? '')
  const name = String(displayName ?? '').trim()
  if (!name) return { text: source, offset: start, length: 0, cursor: start }
  const token = `@${name}`
  const next = `${source.slice(0, start)}${token} ${source.slice(end)}`
  return {
    text: next,
    offset: start,
    length: token.length,
    cursor: start + token.length + 1
  }
}

/**
 * Keeps only well-formed, non-overlapping mentions that still point at an `@`
 * in the current text. Editing can shift or delete a mention, so this runs
 * again at send time.
 */
export function normalizeMentions (text, mentions) {
  const source = String(text ?? '')
  const out = []
  for (const mention of Array.isArray(mentions) ? mentions : []) {
    const userId = String(mention?.user_id ?? mention?.userId ?? '')
    const offset = Number(mention?.offset)
    const length = Number(mention?.length)
    if (!userId || !Number.isInteger(offset) || !Number.isInteger(length)) continue
    if (offset < 0 || length < 2 || offset + length > source.length) continue
    if (source[offset] !== '@') continue
    const end = offset + length
    if (out.some((item) => offset < item.offset + item.length && end > item.offset)) continue
    out.push({ user_id: userId, offset, length })
  }
  return out.sort((a, b) => a.offset - b.offset)
}

/** The `@name` text covered by a mention. */
export function mentionName (text, mention) {
  return String(text ?? '').slice(mention.offset + 1, mention.offset + mention.length)
}
