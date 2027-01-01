/**
 * Serialized incoming-call/preview ringtone controller.
 *
 * Native ringtone start/stop is asynchronous. Stop requests can arrive while
 * a start is pending, and rapid call transitions can supersede an earlier
 * request. Operations are serialized so a late start is always followed by a
 * stop, without stopping a newer request. Web fallback media is also tracked
 * separately so stopping is immediate even while a native start is pending.
 */
export function createRingtoneController ({
  startNative = async () => false,
  stopNative = async () => false,
  playWeb = () => null,
  stopWeb = () => {}
} = {}) {
  let current = null
  let sequence = 0
  let queue = Promise.resolve()
  const webEntries = new Map()

  const stopAudio = (audio) => {
    if (!audio) return
    const abort = webEntries.get(audio)
    webEntries.delete(audio)
    try { abort?.abort() } catch {}
    stopWeb(audio)
    if (current?.audio === audio) current = null
  }

  const stopAllWeb = () => {
    for (const audio of [...webEntries.keys()]) stopAudio(audio)
    if (current?.kind === 'web') current = null
  }

  const stopActive = async () => {
    const active = current
    current = null
    if (!active) return
    if (active.kind === 'native') {
      try { await stopNative() } catch {}
    } else if (active.audio) {
      stopAudio(active.audio)
    }
  }

  const apply = async (request, opSequence) => {
    if (opSequence !== sequence) return false
    await stopActive()
    stopAllWeb()
    if (opSequence !== sequence) return false
    if (!request) return false
    let native = false
    try {
      native = Boolean(await startNative({ sound: request.sound, preview: request.preview }))
    } catch {
      native = false
    }
    if (opSequence !== sequence) {
      if (native) {
        try { await stopNative() } catch {}
      }
      return false
    }
    if (native) {
      current = { kind: 'native' }
      return true
    }
    if (!request.enabled) return false
    const abort = new AbortController()
    const audio = playWeb({ sound: request.sound, loop: request.loop, signal: abort.signal })
    if (!audio) return false
    if (opSequence !== sequence || abort.signal.aborted) {
      stopWeb(audio)
      abort.abort()
      return false
    }
    webEntries.set(audio, abort)
    current = { kind: 'web', audio }
    if (!request.loop) {
      audio.addEventListener?.('ended', () => {
        webEntries.delete(audio)
        abort.abort()
        if (current?.audio === audio) current = null
      }, { once: true })
    }
    return true
  }

  const schedule = (request) => {
    const opSequence = ++sequence
    const step = queue.then(() => apply(request, opSequence))
    queue = step.then(() => {}, () => {})
    return step
  }

  return {
    start (request = {}) {
      return schedule({
        sound: 'default',
        preview: false,
        enabled: true,
        loop: true,
        ...request
      })
    },
    stop () {
      // Stop any web fallback media immediately and ask the native bridge to
      // stop even if a start is pending; the serialized step will stop again
      // after a late start resolves.
      stopAllWeb()
      try { void Promise.resolve(stopNative()).catch(() => {}) } catch {}
      return schedule(null).then(() => undefined)
    }
  }
}
