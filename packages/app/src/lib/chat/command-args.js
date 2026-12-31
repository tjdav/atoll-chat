/**
 * Splits the argument portion of a slash command into tokens while respecting
 * simple single/double quoted phrases. Unquoted text keeps its words so bot
 * commands with a single free-text argument can join the remainder.
 *
 * @param {string} input
 * @returns {string[]}
 */
export function splitCommandArgs (input) {
  const text = String(input ?? '').trim()
  if (!text) return []
  const tokens = []
  let current = ''
  let quote = null
  let active = false
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (quote) {
      if (ch === '\\' && index + 1 < text.length) {
        index += 1
        current += text[index]
        active = true
        continue
      }
      if (ch === quote) {
        quote = null
        continue
      }
      current += ch
      active = true
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      active = true
      continue
    }
    if (/\s/.test(ch)) {
      if (active) {
        tokens.push(current)
        current = ''
        active = false
      }
      continue
    }
    current += ch
    active = true
  }
  if (active) tokens.push(current)
  return tokens
}
