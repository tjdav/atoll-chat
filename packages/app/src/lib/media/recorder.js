/**
 * Voice-message recorder (V2-119): MediaRecorder wrapper with live peak
 * sampling for the waveform.
 *
 * Browser APIs are injected so the state machine is unit-testable in Node.
 */

/** Shorter recordings are accidental taps and are discarded. */
export const MIN_DURATION_MS = 500
/** Hard limit from the client spec. */
export const MAX_DURATION_MS = 30 * 60 * 1000
/** Target number of peaks carried in the message payload. */
export const PEAK_COUNT = 120

const PREFERRED_MIME_TYPES = Object.freeze([
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4'
])

/** True when the environment can capture audio. */
export function isVoiceRecordingSupported (scope = globalThis) {
  return Boolean(scope?.navigator?.mediaDevices?.getUserMedia && scope?.MediaRecorder)
}

/** Picks the first supported container, or undefined to let the browser decide. */
export function pickMimeType (MediaRecorderImpl) {
  if (typeof MediaRecorderImpl?.isTypeSupported !== 'function') return undefined
  return PREFERRED_MIME_TYPES.find((type) => MediaRecorderImpl.isTypeSupported(type))
}

/**
 * Reduces a raw peak series to `count` averaged bars, clamped to 0..1.
 *
 * @param {number[]} peaks
 * @param {number} [count]
 */
export function downsamplePeaks (peaks, count = PEAK_COUNT) {
  const source = Array.isArray(peaks) ? peaks.filter((value) => Number.isFinite(value)) : []
  if (source.length === 0 || count <= 0) return []
  if (source.length <= count) return source.map((value) => Math.min(1, Math.max(0, value)))

  const out = []
  for (let index = 0; index < count; index += 1) {
    const start = Math.floor((index * source.length) / count)
    const end = Math.max(start + 1, Math.floor(((index + 1) * source.length) / count))
    let sum = 0
    for (let i = start; i < end; i += 1) sum += Math.abs(source[i])
    out.push(Math.min(1, sum / (end - start)))
  }
  return out
}

/** `m:ss` for a duration in milliseconds. */
export function formatDuration (ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

/**
 * Creates a recorder. Callbacks receive live updates while recording:
 * `onLevel(peak)` at 10 Hz and `onElapsed(ms)` once per second.
 *
 * @returns {{
 *   start: () => Promise<void>,
 *   stop: () => Promise<{ blob: Blob, durationMs: number, peaks: number[] } | null>,
 *   cancel: () => Promise<void>,
 *   isRecording: () => boolean,
 *   elapsed: () => number
 * }}
 */
export function createVoiceRecorder ({
  mediaDevices = globalThis.navigator?.mediaDevices,
  voiceEnhance = null,
  MediaRecorderImpl = globalThis.MediaRecorder,
  AudioContextImpl = globalThis.AudioContext ?? globalThis.webkitAudioContext,
  now = () => Date.now(),
  mimeType,
  maxDurationMs = MAX_DURATION_MS,
  onLevel = () => {},
  onElapsed = () => {},
  onLimit = () => {},
  sampleIntervalMs = 100,
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (id) => clearTimeout(id),
  setIntervalFn = (fn, ms) => setInterval(fn, ms),
  clearIntervalFn = (id) => clearInterval(id)
} = {}) {
  let recorder = null
  let stream = null
  let voiceHandle = null
  let audioContext = null
  let analyser = null
  let chunks = []
  let peaks = []
  let startedAt = 0
  let endedAt = 0
  let sampleTimer = null
  let clockTimer = null
  let limitTimer = null
  let cancelled = false
  let stopping = null

  const cleanup = () => {
    if (sampleTimer) clearIntervalFn(sampleTimer)
    if (clockTimer) clearIntervalFn(clockTimer)
    if (limitTimer) clearTimeoutFn(limitTimer)
    sampleTimer = clockTimer = limitTimer = null
    stream?.getTracks?.().forEach((track) => track.stop())
    voiceHandle?.dispose()
    voiceHandle = null
    void audioContext?.close?.().catch(() => {})
    stream = null
    audioContext = null
    analyser = null
  }

  const readLevel = () => {
    if (!analyser) return 0
    const data = new Uint8Array(analyser.frequencyBinCount ?? 128)
    analyser.getByteTimeDomainData(data)
    let max = 0
    for (const value of data) max = Math.max(max, Math.abs(value - 128))
    return max / 128
  }

  const elapsed = () => (startedAt ? Math.max(0, (endedAt || now()) - startedAt) : 0)

  const stop = async () => {
    if (!recorder) return null
    if (stopping) return stopping
    const active = recorder
    const activeStream = stream
    endedAt = now()
    const durationMs = elapsed()
    stopping = new Promise((resolve) => {
      active.onstop = () => {
        const type = active.mimeType || chunks[0]?.type || 'audio/webm'
        const blob = new Blob(chunks, { type })
        const result = cancelled || durationMs < MIN_DURATION_MS || blob.size === 0
          ? null
          : { blob, durationMs, peaks: downsamplePeaks(peaks) }
        activeStream?.getTracks?.().forEach((track) => track.stop())
        cleanup()
        recorder = null
        stopping = null
        resolve(result)
      }
      if (active.state === 'inactive') {
        active.onstop?.()
      } else {
        active.stop()
      }
    })
    return stopping
  }

  return {
    isRecording: () => Boolean(recorder) && recorder.state !== 'inactive',

    elapsed,

    async start () {
      if (recorder || !MediaRecorderImpl) {
        throw new Error('voice_recording_unavailable')
      }
      if (voiceEnhance) {
        const handle = await voiceEnhance.acquire({
          scope: 'recordings',
          audio: true,
          video: false
        })
        if (!handle?.stream) {
          const error = new Error(handle?.error || 'voice_recording_unavailable')
          error.name = handle?.mediaState === 'denied' ? 'NotAllowedError' : (handle?.errorName || 'Error')
          throw error
        }
        voiceHandle = handle
        stream = handle.stream
      } else {
        if (!mediaDevices?.getUserMedia) throw new Error('voice_recording_unavailable')
        stream = await mediaDevices.getUserMedia({ audio: true })
      }
      const type = mimeType ?? pickMimeType(MediaRecorderImpl)
      try {
        recorder = type ? new MediaRecorderImpl(stream, { mimeType: type }) : new MediaRecorderImpl(stream)
        chunks = []
        peaks = []
        cancelled = false
        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) chunks.push(event.data)
        }
        recorder.start(sampleIntervalMs)
      } catch (error) {
        recorder = null
        cleanup()
        throw error
      }
      startedAt = now()
      endedAt = 0

      if (AudioContextImpl) {
        try {
          audioContext = new AudioContextImpl()
          const source = audioContext.createMediaStreamSource(stream)
          analyser = audioContext.createAnalyser()
          analyser.fftSize = 256
          source.connect(analyser)
        } catch {
          analyser = null
        }
      }

      sampleTimer = setIntervalFn(() => {
        const level = readLevel()
        peaks.push(level)
        onLevel(level)
      }, sampleIntervalMs)
      clockTimer = setIntervalFn(() => onElapsed(elapsed()), 1000)
      limitTimer = setTimeoutFn(() => onLimit(), maxDurationMs)
    },

    stop,

    async cancel () {
      cancelled = true
      await stop()
    }
  }
}
