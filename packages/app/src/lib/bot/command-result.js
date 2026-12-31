/**
 * Helpers for wiring durable bot command results back into chat after a
 * namespaced slash command is dispatched.
 */

function parseCardData (value) {
  if (!value) return null
  if (typeof value === 'string') {
    try { return JSON.parse(value) } catch { return null }
  }
  return typeof value === 'object' ? value : null
}

export function extractPendingCommandId (result) {
  const card = parseCardData(result?.cardData)
  if (!card || card.kind !== 'bot_command_pending') return null
  if (card.commandId !== undefined && card.commandId !== null && card.commandId !== '') return String(card.commandId)
  const rows = Array.isArray(card.rows) ? card.rows : []
  const row = rows.find((item) => /command id/i.test(String(item?.label ?? '')))
  const value = row?.value
  return value === undefined || value === null || value === '' ? null : String(value)
}

export function formatBotCommandResult (result) {
  if (result === null || result === undefined) return ''
  if (typeof result === 'string') return result
  if (typeof result !== 'object') return String(result)
  const candidate = result.body ?? result.text ?? result.message ?? result.result
  if (typeof candidate === 'string') return candidate
  if (candidate !== undefined && candidate !== null) return JSON.stringify(candidate)
  if (typeof result.error === 'string' && result.error) return result.error
  return JSON.stringify(result)
}
