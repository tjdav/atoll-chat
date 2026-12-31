/**
 * Serialized incoming-call/preview ringtone controller.
 *
 * Native ringtone start/stop is asynchronous. Stop requests can arrive while
 * a start is pending, and rapid call transitions can supersede an earlier
 * request. Operations are serialized so a late start is always followed by a
 * stop, without stopping a newer request.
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

  const stopActive = async () => {
    const active = current
    current = null
    if (!active) return
    if (active.kind === 'native') {
      try { await stopNative() } catch {}
    } else if (active.audio) {
      stopWeb(active.audio)
    }
  }

  const apply = async (request, opSequence) => {
    if (opSequence !== sequence) return false
    await stopActive()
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
    const audio = playWeb(request.sound, { loop: request.loop })
    if (opSequence !== sequence) {
      if (audio) stopWeb(audio)
      return false
    }
    if (!audio) return false
    current = { kind: 'web', audio }
    if (!request.loop) {
      audio.addEventListener?.('ended', () => {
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
      // Ask the native bridge to stop immediately even if a start is pending;
      // the serialized step will stop again after a late start resolves.
      try { void Promise.resolve(stopNative()).catch(() => {}) } catch {}
      return schedule(null).then(() => undefined)
    }
  }
}
