/**
 * Sentence splitting for local read-aloud playback.
 *
 * Long messages are synthesized one sentence at a time so playback can start
 * quickly and stop/cancel between segments.
 */
export function segmentSentences(text) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!value) return []
  const parts = value
    .split(/(?<=[.!?…。？！])\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts : [value]
}
