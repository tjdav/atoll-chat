/**
 * Autoplay-safe call audio playback.
 *
 * Browsers can reject remote media-element playback when the stream arrives
 * after the call-start click. The call surfaces unlock an AudioContext from
 * that click and fall back to Web Audio for any stream whose element
 * `play()` is rejected.
 */

const audioContextCtor = () => globalThis.AudioContext ?? globalThis.webkitAudioContext

let audioContext = null
let contextCtor = null
let preferredSinkId = null
const attached = new Map()

const applyPreferredSink = (context) => {
  if (!context || !preferredSinkId || typeof context.setSinkId !== 'function') return
  try {
    const result = context.setSinkId(preferredSinkId)
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch {}
}

/**
 * Creates or resumes the call AudioContext. Call from a user gesture
 * (Call/Accept click) so remote audio can start later without another tap.
 */
export function unlockCallAudio({ AudioContextImpl = audioContextCtor() } = {}) {
  if (typeof AudioContextImpl !== 'function') return null
  if (!audioContext || contextCtor !== AudioContextImpl || audioContext.state === 'closed') {
    try {
      audioContext = new AudioContextImpl()
      contextCtor = AudioContextImpl
      attached.clear()
      applyPreferredSink(audioContext)
    } catch {
      audioContext = null
      contextCtor = null
      return null
    }
  }
  if (audioContext.state === 'suspended' || audioContext.state === 'interrupted') {
    try { void audioContext.resume?.() } catch {}
  }
  return audioContext
}

/** Resumes the existing call AudioContext after a user interaction. */
export function resumeCallAudio() {
  if (!audioContext || audioContext.state === 'closed') return null
  if (audioContext.state === 'suspended' || audioContext.state === 'interrupted') {
    try { void audioContext.resume?.() } catch {}
  }
  return audioContext
}

export function setCallAudioOutput(deviceId) {
  preferredSinkId = deviceId || null
  if (!audioContext || !preferredSinkId || typeof audioContext.setSinkId !== 'function') return false
  try {
    const result = audioContext.setSinkId(preferredSinkId)
    if (result && typeof result.then === 'function') {
      return result.then(() => true).catch(() => false)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Routes a remote stream's audio through the unlocked AudioContext.
 * Idempotent per MediaStream until its audio track set changes.
 */
export function attachCallAudioStream(stream, { AudioContextImpl = audioContextCtor(), signal = null } = {}) {
  if (signal?.aborted) return false
  const audioTracks = stream?.getAudioTracks?.() ?? []
  if (!stream || audioTracks.length === 0) return false
  const context = unlockCallAudio({ AudioContextImpl })
  if (!context || typeof context.createMediaStreamSource !== 'function') return false
  const signature = audioTracks.map((track) => track?.id ?? '').join(',')
  const current = attached.get(stream)
  if (current && current.signature === signature && current.context === context) return true
  if (current) {
    try { current.source?.disconnect?.() } catch {}
    attached.delete(stream)
  }
  let source = null
  try {
    source = context.createMediaStreamSource(stream)
    source.connect?.(context.destination)
  } catch {
    try { source?.disconnect?.() } catch {}
    return false
  }
  attached.set(stream, { source, signature, context })
  return true
}

export function isCallAudioFallbackActive(stream) {
  return Boolean(stream && attached.has(stream))
}

export function detachCallAudioStream(stream) {
  const current = stream ? attached.get(stream) : null
  if (!current) return false
  try { current.source?.disconnect?.() } catch {}
  attached.delete(stream)
  return true
}

/** Tears down the call audio graph when the call ends. */
export function resetCallAudio() {
  for (const { source } of attached.values()) {
    try { source.disconnect?.() } catch {}
  }
  attached.clear()
  preferredSinkId = null
  const context = audioContext
  audioContext = null
  contextCtor = null
  if (context && context.state !== 'closed') {
    try {
      const closed = context.close?.()
      if (closed && typeof closed.catch === 'function') closed.catch(() => {})
    } catch {}
  }
}
