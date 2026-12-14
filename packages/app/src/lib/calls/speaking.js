/**
 * Active-speaker detection for one remote call stream (client spec §7.7).
 *
 * Samples the stream's audio with an analyser and reports transitions of the
 * average frequency energy across a threshold. Everything browser-owned is
 * injectable so the logic can be tested without real media.
 *
 * @param {MediaStream | null} stream
 * @param {{
 *   AudioContextImpl?: typeof AudioContext | null,
 *   threshold?: number,
 *   onSpeaking?: (speaking: boolean) => void,
 *   requestFrame?: (callback: () => void) => number,
 *   cancelFrame?: (id: number) => void
 * }} [options]
 * @returns {{ stop: () => void }}
 */
export function watchSpeaking(stream, {
  AudioContextImpl = globalThis.AudioContext,
  threshold = 30,
  onSpeaking = () => {},
  requestFrame = (callback) => globalThis.requestAnimationFrame(callback),
  cancelFrame = (id) => globalThis.cancelAnimationFrame(id)
} = {}) {
  const noop = { stop: () => {} }
  const hasAudio = typeof stream?.getAudioTracks === 'function' && stream.getAudioTracks().length > 0
  if (!hasAudio || typeof AudioContextImpl !== 'function') return noop

  let context = null
  let analyser = null
  let frameId = null
  let stopped = false
  let speaking = false

  try {
    context = new AudioContextImpl()
    const source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
  } catch {
    try { context?.close?.() } catch {}
    return noop
  }

  const data = new Uint8Array(analyser.frequencyBinCount)
  const tick = () => {
    if (stopped) return
    analyser.getByteFrequencyData(data)
    let sum = 0
    for (const value of data) sum += value
    const next = sum / data.length > threshold
    if (next !== speaking) {
      speaking = next
      onSpeaking(next)
    }
    frameId = requestFrame(tick)
  }
  frameId = requestFrame(tick)

  return {
    stop: () => {
      if (stopped) return
      stopped = true
      if (frameId != null) cancelFrame(frameId)
      try { context?.close?.() } catch {}
    }
  }
}
