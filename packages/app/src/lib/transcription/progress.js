const MIN_TAU_MS = 1800
const BASE_TAU_MS = 2500
const DURATION_TAU_FACTOR = 0.5
const MAX_ESTIMATED_PROGRESS = 0.95
const DEFAULT_INTERVAL_MS = 150

/**
 * Smooth, bounded progress estimate for the transcribing phase. Short voice
 * messages are processed in one engine pass, so the engine cannot report useful
 * intermediate percentages. The curve moves quickly at first and slows near
 * 95% until the transcript (or an error) actually completes.
 */
export function transcribeProgressEstimate(elapsedMs, durationMs = 0) {
  const elapsed = Math.max(0, Number(elapsedMs) || 0)
  const duration = Math.max(0, Number(durationMs) || 0)
  const tau = Math.max(MIN_TAU_MS, BASE_TAU_MS + duration * DURATION_TAU_FACTOR)
  return MAX_ESTIMATED_PROGRESS * (1 - Math.exp(-elapsed / tau))
}

/**
 * Emits `transcribing` progress events until `stop()` is called.
 */
export function startTranscribeProgress({
  durationMs = 0,
  baseEvent = {},
  onProgress,
  intervalMs = DEFAULT_INTERVAL_MS,
  now = () => Date.now()
} = {}) {
  const startedAt = now()
  let stopped = false
  let lastEmit = -1
  const emit = () => {
    if (stopped) return
    const progress = transcribeProgressEstimate(now() - startedAt, durationMs)
    if (progress - lastEmit < 0.01) return
    lastEmit = progress
    onProgress?.({ ...baseEvent, stage: 'transcribing', progress })
  }
  const timer = setInterval(emit, Math.max(10, Number(intervalMs) || DEFAULT_INTERVAL_MS))
  emit()
  return {
    stop() {
      if (stopped) return
      stopped = true
      clearInterval(timer)
    }
  }
}
