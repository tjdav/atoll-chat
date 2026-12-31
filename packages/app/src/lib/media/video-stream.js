/**
 * Browser-side client for encrypted video range streaming through the app
 * service worker. Falls back to the regular blob-decrypt path whenever a
 * service worker controller is unavailable or rejects the stream.
 */

const SW_URL = '/sw.js'
const OPEN_TIMEOUT_MS = 2500

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function isVideoStreamSupported() {
  return typeof globalThis.navigator?.serviceWorker !== 'undefined' &&
    typeof globalThis.MessageChannel === 'function' &&
    typeof globalThis.Response === 'function'
}

const randomStreamId = () => {
  const cryptoApi = globalThis.crypto
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID().replace(/-/g, '')
  }
  const bytes = new Uint8Array(16)
  if (typeof cryptoApi?.getRandomValues === 'function') cryptoApi.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

const waitForController = (container, timeoutMs) => new Promise((resolve) => {
  if (container.controller) {
    resolve(container.controller)
    return
  }
  let settled = false
  const finish = () => {
    if (settled) return
    settled = true
    container.removeEventListener('controllerchange', onChange)
    clearTimeout(timer)
    resolve(container.controller ?? null)
  }
  const onChange = () => {
    if (container.controller) finish()
  }
  const timer = setTimeout(finish, timeoutMs)
  container.addEventListener('controllerchange', onChange)
})

const controllerHasStreamSupport = (controller, timeoutMs = 600) => new Promise((resolve) => {
  if (!controller) {
    resolve(false)
    return
  }
  const channel = new MessageChannel()
  let settled = false
  const finish = (value) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    channel.port1.onmessage = null
    try { channel.port1.close() } catch {}
    resolve(value)
  }
  const timer = setTimeout(() => finish(false), timeoutMs)
  channel.port1.onmessage = (event) => {
    if (event.data?.type === 'ATOLL_MEDIA_STREAM_PONG') {
      finish(Array.isArray(event.data.features) && event.data.features.includes('buffer-v1'))
    }
  }
  try {
    controller.postMessage({ type: 'ATOLL_MEDIA_STREAM_PING' }, [channel.port2])
  } catch {
    finish(false)
  }
})

let controllerPromise = null

const setupController = async () => {
  if (!isVideoStreamSupported()) return null
  const container = globalThis.navigator.serviceWorker
  let registration = null
  try {
    registration = await container.register(SW_URL, { type: 'module' })
  } catch {
    return null
  }
  let controller = container.controller
  if (!controller) {
    const ready = await Promise.race([
      Promise.resolve(container.ready).catch(() => registration),
      delay(2000).then(() => registration)
    ])
    const active = ready?.active ?? registration?.active
    if (!controller && active) {
      try { active.postMessage({ type: 'CLAIM_CLIENTS' }) } catch {}
    }
    controller = await waitForController(container, 2200)
    if (!controller) return null
  }
  if (await controllerHasStreamSupport(controller)) return controller

  // An older worker may still control this page after an app update. Ask the
  // browser to fetch the new worker, then wait for it to claim the client.
  try {
    if (registration?.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' })
    }
    await registration?.update?.()
  } catch {}
  const previous = controller
  if (container.controller === previous && registration?.waiting) {
    try { registration.waiting.postMessage({ type: 'SKIP_WAITING' }) } catch {}
  }
  const refreshed = await waitForController(container, 2500)
  if (refreshed && refreshed !== previous && await controllerHasStreamSupport(refreshed)) return refreshed
  if (refreshed && refreshed === previous) {
    // skipWaiting/claim may replace the controller shortly after activation.
    await delay(150)
    let latest = container.controller
    if (!latest || latest === previous) {
      latest = await waitForController(container, 1200)
    }
    if (latest && latest !== previous && await controllerHasStreamSupport(latest)) return latest
  }
  return null
}

/** Clears memory-only retained stream chunks (all, or for one room). */
export async function clearVideoStreamCache(options = {}) {
  if (!isVideoStreamSupported()) return
  const container = globalThis.navigator?.serviceWorker
  if (!container) return
  const targets = new Set([container.controller])
  try {
    const registration = await container.getRegistration?.()
    if (registration?.active) targets.add(registration.active)
  } catch {}
  const payload = {
    type: 'ATOLL_MEDIA_STREAM_CLEAR',
    all: Boolean(options.all),
    roomId: typeof options.roomId === 'string' ? options.roomId : ''
  }
  for (const target of targets) {
    if (!target) continue
    try { target.postMessage(payload) } catch {}
  }
}

/** Registers/verifies the streaming service worker ahead of the first tap. */
export function prewarmVideoStream() {
  if (!isVideoStreamSupported()) return Promise.resolve(null)
  if (!controllerPromise) {
    const task = setupController()
    controllerPromise = task
    void task.then((controller) => {
      if (!controller && controllerPromise === task) controllerPromise = null
    }, () => {
      if (controllerPromise === task) controllerPromise = null
    })
  }
  return controllerPromise
}

const closeWorkerStream = (streamId, controller = null) => {
  const container = globalThis.navigator?.serviceWorker
  const targets = new Set([controller, container?.controller].filter(Boolean))
  for (const target of targets) {
    try { target.postMessage({ type: 'ATOLL_MEDIA_STREAM_CLOSE', streamId }) } catch {}
  }
}

const openMessage = (controller, streamId, payload, token, signal) => new Promise((resolve) => {
  const channel = new MessageChannel()
  let settled = false
  let aborted = false
  const finish = (value) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
    if (!value) closeWorkerStream(streamId, controller)
    try { channel.port1.onmessage = null } catch {}
    try { channel.port1.close() } catch {}
    resolve(value)
  }
  const onAbort = () => {
    aborted = true
    finish(null)
  }
  const timer = setTimeout(() => finish(null), OPEN_TIMEOUT_MS)
  if (signal?.aborted) {
    aborted = true
    finish(null)
    return
  }
  signal?.addEventListener?.('abort', onAbort, { once: true })
  channel.port1.onmessage = (event) => {
    const data = event.data
    if (data?.type !== 'ATOLL_MEDIA_STREAM_OPENED' || data.streamId !== streamId) return
    if (aborted) {
      finish(null)
      return
    }
    if (!data.ok) {
      finish(null)
      return
    }
    finish({ url: data.url })
  }
  try {
    controller.postMessage({
      type: 'ATOLL_MEDIA_STREAM_OPEN',
      streamId,
      meta: payload,
      token
    }, [channel.port2])
  } catch {
    finish(null)
  }
})

/**
 * Opens a range-decrypt stream for a video attachment. Resolves null when
 * streaming is unavailable so callers can fall back to full decryption.
 */
export async function openVideoStream(meta, options = {}) {
  if (!isVideoStreamSupported()) return null
  if (!meta?.serverAttachmentId || !meta?.inputKey) return null
  const originalPlaintextSize = Number(meta.originalPlaintextSize ?? meta.size)
  const paddedSize = Number(meta.paddedSize)
  if (!Number.isSafeInteger(originalPlaintextSize) || originalPlaintextSize <= 0) return null
  if (!Number.isSafeInteger(paddedSize) || paddedSize < originalPlaintextSize) return null
  if (options.signal?.aborted) return null
  try {
    const prewarmed = await prewarmVideoStream()
    const controller = globalThis.navigator?.serviceWorker?.controller ?? prewarmed
    if (!controller || options.signal?.aborted) return null
    const streamId = randomStreamId()
    const requestedOrigin = typeof options.origin === 'string' ? options.origin : ''
    let origin = ''
    if (requestedOrigin && requestedOrigin !== globalThis.location?.origin) {
      try {
        const parsed = new URL(requestedOrigin)
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') origin = parsed.origin
      } catch {}
    }
    const payload = {
      serverAttachmentId: String(meta.serverAttachmentId),
      inputKey: String(meta.inputKey),
      mimeType: String(meta.mimeType || 'application/octet-stream'),
      purpose: String(meta.purpose || 'message'),
      roomId: String(meta.roomId || ''),
      originalPlaintextSize,
      paddedSize,
      encryptedSize: Number(meta.encryptedSize) || 0,
      origin
    }
    const opened = await openMessage(controller, streamId, payload, options.token ?? null, options.signal)
    if (!opened?.url) {
      closeWorkerStream(streamId, controller)
      return null
    }
    let closed = false
    const pendingBuffers = new Set()
    const currentController = () => globalThis.navigator?.serviceWorker?.controller ?? controller
    const finishPendingBuffers = () => {
      const pending = [...pendingBuffers]
      pendingBuffers.clear()
      for (const finish of pending) finish(null)
    }
    const handle = {
      id: streamId,
      url: opened.url,
      buffer({ fromByte = 0, aheadBytes = 0, lookaheadBytes = aheadBytes, signal } = {}) {
        if (closed) return Promise.resolve(null)
        const channel = new MessageChannel()
        const requestId = randomStreamId()
        return new Promise((resolve) => {
          let settled = false
          const finish = (value) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            pendingBuffers.delete(finish)
            signal?.removeEventListener?.('abort', onAbort)
            try { channel.port1.onmessage = null } catch {}
            try { channel.port1.close() } catch {}
            resolve(value)
          }
          const onAbort = () => finish(null)
          const timer = setTimeout(() => finish(null), 60000)
          pendingBuffers.add(finish)
          if (signal?.aborted) {
            finish(null)
            return
          }
          signal?.addEventListener?.('abort', onAbort, { once: true })
          channel.port1.onmessage = (event) => {
            const data = event.data
            if (data?.type !== 'ATOLL_MEDIA_STREAM_BUFFERED' || data.requestId !== requestId) return
            if (!data.ok) {
              finish(null)
              return
            }
            finish({
              ready: true,
              rateBps: typeof data.rateBps === 'number' ? data.rateBps : Infinity,
              bufferedBytes: Number(data.bufferedBytes) || 0
            })
          }
          try {
            currentController().postMessage({
              type: 'ATOLL_MEDIA_STREAM_BUFFER',
              streamId,
              requestId,
              fromByte,
              aheadBytes,
              lookaheadBytes
            }, [channel.port2])
          } catch {
            finish(null)
          }
        })
      },
      status({ fromByte = 0, aheadBytes = 0 } = {}) {
        if (closed) return Promise.resolve(null)
        const channel = new MessageChannel()
        const requestId = randomStreamId()
        return new Promise((resolve) => {
          let settled = false
          const finish = (value) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            try { channel.port1.onmessage = null } catch {}
            try { channel.port1.close() } catch {}
            resolve(value)
          }
          const timer = setTimeout(() => finish(null), 1500)
          channel.port1.onmessage = (event) => {
            const data = event.data
            if (data?.type !== 'ATOLL_MEDIA_STREAM_STATUSED' || data.requestId !== requestId) return
            if (!data.ok) {
              finish(null)
              return
            }
            finish({
              cachedBytes: Number(data.cachedBytes) || 0,
              targetBytes: Number(data.targetBytes) || 0
            })
          }
          try {
            currentController().postMessage({
              type: 'ATOLL_MEDIA_STREAM_STATUS',
              streamId,
              requestId,
              fromByte,
              aheadBytes
            }, [channel.port2])
          } catch {
            finish(null)
          }
        })
      },
      updateWindow({ fromByte = 0, aheadBytes = 0 } = {}) {
        if (closed) return
        try {
          currentController().postMessage({
            type: 'ATOLL_MEDIA_STREAM_WINDOW',
            streamId,
            fromByte,
            aheadBytes
          })
        } catch {}
      },
      setPaused(paused) {
        if (closed) return
        try {
          currentController().postMessage({
            type: 'ATOLL_MEDIA_STREAM_PAUSE',
            streamId,
            paused: Boolean(paused)
          })
        } catch {}
      },
      close() {
        if (closed) return
        closed = true
        finishPendingBuffers()
        closeWorkerStream(streamId, controller)
      }
    }
    options.signal?.addEventListener?.('abort', () => handle.close(), { once: true })
    return handle
  } catch {
    return null
  }
}
