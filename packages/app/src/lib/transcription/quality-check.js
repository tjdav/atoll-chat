/**
 * Heuristic bad-transcript detection (client plan V2-120).
 *
 * Flags empty output and transcripts far shorter than expected for the audio
 * duration; the UI offers another mode when this triggers.
 */
export function isBadTranscript(text, durationMs = 0) {
  const cleaned = String(text ?? '').trim()
  if (!cleaned) return true
  const words = cleaned.split(/\s+/).filter(Boolean).length
  if (durationMs > 10_000 && words < 3) return true
  if (durationMs > 0) {
    const estimatedWords = (Number(durationMs) / 1000) * 2.5
    if (words < estimatedWords * 0.05) return true
  }
  return false
}
