/**
 * Active-speaker and audio-level detection for a call stream (client spec §7.7).
 *
 * Samples time-domain RMS energy from an analyser (falling back to frequency
 * energy for simple/fake analysers), tracks the background noise floor, and
 * reports both a debounced speaking state and a normalized level (0..1).
 * Browser-owned pieces are injectable for unit tests.
 *
 * @param {MediaStream | null} stream
 * @param {{
 *   AudioContextImpl?: typeof AudioContext | null,
 *   audioContext?: object | null,
 *   minOnset?: number,
 *   minRelease?: number,
 *   threshold?: number,
 *   onsetMs?: number,
 *   holdMs?: number,
 *   onSpeaking?: (speaking: boolean) => void,
 *   onLevel?: (level: number, speaking: boolean) => void,
 *   requestFrame?: (callback: () => void) => number,
 *   cancelFrame?: (id: number) => void,
 *   now?: () => number
 * }} [options]
 * @returns {{ stop: () => void, getLevel?: () => number, isSpeaking?: () => boolean }}
 */
export function watchSpeaking (stream, {
  AudioContextImpl = globalThis.AudioContext,
  audioContext = null,
  minOnset = 0.09,
  minRelease = 0.04,
  threshold = null,
  onsetMs = 40,
  holdMs = 180,
  onSpeaking = () => {},
  onLevel = () => {},
  requestFrame = (callback) => globalThis.requestAnimationFrame(callback),
  cancelFrame = (id) => globalThis.cancelAnimationFrame(id),
  now = () => Date.now()
} = {}) {
  const noop = { stop: () => {}, getLevel: () => 0, isSpeaking: () => false }
  const hasAudio = typeof stream?.getAudioTracks === 'function' && stream.getAudioTracks().length > 0
  if (!hasAudio) return noop

  let context = null
  let ownsContext = false
  let analyser = null
  let source = null
  let frameId = null
  let stopped = false
  let speaking = false
  let smoothedLevel = 0
  let noiseFloor = 0.018
  let onsetAt = null
  let releaseAt = null

  try {
    const shared = typeof audioContext?.createAnalyser === 'function' ? audioContext : null
    if (shared) {
      context = shared
    } else if (typeof AudioContextImpl === 'function') {
      context = new AudioContextImpl()
      ownsContext = true
    } else {
      return noop
    }
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
  } catch {
    if (ownsContext) {
      try { context?.close?.() } catch {}
    } else {
      try { source?.disconnect?.() } catch {}
    }
    return noop
  }

  const frequencyData = new Uint8Array(analyser.frequencyBinCount ?? 256)
  const timeData = new Uint8Array(analyser.fftSize ?? 512)
  const useTimeDomain = typeof analyser.getByteTimeDomainData === 'function'

  const readLevel = () => {
    const tracks = stream.getAudioTracks?.() ?? []
    if (tracks.length > 0 && !tracks.some((track) => track?.enabled !== false && track?.muted !== true)) {
      return 0
    }
    if (useTimeDomain) {
      analyser.getByteTimeDomainData(timeData)
      let sum = 0
      for (let i = 0; i < timeData.length; i += 1) {
        const sample = (timeData[i] - 128) / 128
        sum += sample * sample
      }
      return Math.min(1, Math.sqrt(sum / Math.max(1, timeData.length)) * 3.2)
    }
    analyser.getByteFrequencyData(frequencyData)
    let sum = 0
    for (let i = 0; i < frequencyData.length; i += 1) sum += frequencyData[i]
    return Math.min(1, (sum / Math.max(1, frequencyData.length)) / 255)
  }

  const tick = () => {
    if (stopped) return
    const raw = readLevel()
    smoothedLevel = raw > smoothedLevel
      ? smoothedLevel + (raw - smoothedLevel) * 0.45
      : smoothedLevel + (raw - smoothedLevel) * 0.18
    if (smoothedLevel < noiseFloor) noiseFloor = Math.min(0.12, noiseFloor * 0.98 + smoothedLevel * 0.02)
    else noiseFloor = Math.min(0.12, noiseFloor + (smoothedLevel - noiseFloor) * 0.002)
    const fixedThreshold = typeof threshold === 'number' ? threshold : null
    const onsetThreshold = fixedThreshold ?? Math.max(minOnset, noiseFloor * 2.4 + 0.018)
    const releaseThreshold = fixedThreshold !== null ? fixedThreshold * 0.62 : Math.max(minRelease, onsetThreshold * 0.55)
    const stamp = now()
    if (!speaking) {
      if (smoothedLevel >= onsetThreshold) {
        if (onsetAt === null) onsetAt = stamp
        if (stamp - onsetAt >= onsetMs) {
          speaking = true
          onsetAt = null
          releaseAt = null
          onSpeaking(true)
        }
      } else {
        onsetAt = null
      }
    } else if (smoothedLevel < releaseThreshold) {
      if (releaseAt === null) releaseAt = stamp
      if (stamp - releaseAt >= holdMs) {
        speaking = false
        releaseAt = null
        onsetAt = null
        onSpeaking(false)
      }
    } else {
      releaseAt = null
    }
    onLevel(smoothedLevel, speaking)
    frameId = requestFrame(tick)
  }
  frameId = requestFrame(tick)

  return {
    stop: () => {
      if (stopped) return
      stopped = true
      if (frameId != null) cancelFrame(frameId)
      try { source?.disconnect?.() } catch {}
      if (ownsContext) {
        try { context?.close?.() } catch {}
      }
    },
    getLevel: () => smoothedLevel,
    isSpeaking: () => speaking
  }
}
