/**
 * WebRTC data-channel establishment for P2P file transfer. The peer
 * connection and signaling transport are injected so the offer/answer/ICE
 * dance is testable off-browser.
 */

const abortError = () => {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  return err
}

/** Resolves once an RTCDataChannel is open; rejects on close/error/abort. */
export function waitForChannelOpen(channel, { signal } = {}) {
  if (signal?.aborted) return Promise.reject(abortError())
  if (channel?.readyState === 'open') return Promise.resolve(channel)
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
      channel?.removeEventListener?.('open', onOpen)
      channel?.removeEventListener?.('close', onClose)
      channel?.removeEventListener?.('error', onClose)
    }
    const onOpen = () => { cleanup(); resolve(channel) }
    const onClose = () => { cleanup(); reject(new Error('P2P data channel closed')) }
    const onAbort = () => { cleanup(); reject(abortError()) }

    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })
    if (typeof channel?.addEventListener === 'function') {
      channel.addEventListener('open', onOpen)
      channel.addEventListener('close', onClose)
      channel.addEventListener('error', onClose)
    } else {
      channel.onopen = onOpen
      channel.onclose = onClose
      channel.onerror = onClose
    }
  })
}

/**
 * Establishes one data channel.
 *
 * `waitForSignal()` is called repeatedly and resolves the next signaling
 * message ({ type: 'offer' | 'answer' | 'candidate', ... }) or null when the
 * transport ends. `sendSignal(message)` posts one out.
 *
 * @param {{ iceServers?: object[], label?: string, polite?: boolean, signal?: AbortSignal, sendSignal?: Function, waitForSignal: Function, PeerConnectionCtor?: Function }} options
 * @returns {Promise<{ pc: RTCPeerConnection, channel: RTCDataChannel }>}
 */
export async function establishDataChannel(options = {}) {
  const {
    iceServers = [],
    label = 'file-transfer',
    polite = false,
    signal,
    sendSignal = () => {},
    waitForSignal,
    PeerConnectionCtor = globalThis.RTCPeerConnection
  } = options
  if (typeof PeerConnectionCtor !== 'function') throw new Error('WebRTC is unavailable')
  if (typeof waitForSignal !== 'function') throw new Error('A signaling transport is required')

  const pc = new PeerConnectionCtor({ iceServers })
  const pendingCandidates = []

  pc.onicecandidate = (event) => {
    if (event?.candidate) sendSignal({ type: 'candidate', candidate: event.candidate })
  }

  let channel = null
  let resolveIncoming = null
  const incoming = new Promise((resolve) => { resolveIncoming = resolve })
  if (polite) {
    pc.ondatachannel = (event) => {
      channel = event.channel
      resolveIncoming(event.channel)
    }
  } else {
    channel = pc.createDataChannel(label, { ordered: true })
  }

  /** Dispatches candidates immediately and returns the next offer/answer. */
  const nextSignal = async (wanted) => {
    while (true) {
      const message = await waitForSignal({ signal })
      if (!message) throw new Error('P2P signaling ended')
      if (message.type === 'candidate') {
        if (pc.remoteDescription) await pc.addIceCandidate(message.candidate)
        else pendingCandidates.push(message.candidate)
        continue
      }
      if (message.type === wanted) return message
    }
  }

  try {
    if (!polite) {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      sendSignal({ type: 'offer', sdp: pc.localDescription?.sdp ?? offer.sdp })
    }

    if (polite) {
      const offer = await nextSignal('offer')
      await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp })
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      sendSignal({ type: 'answer', sdp: pc.localDescription?.sdp ?? answer.sdp })
    } else {
      const answer = await nextSignal('answer')
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
    }

    for (const candidate of pendingCandidates.splice(0)) {
      await pc.addIceCandidate(candidate)
    }

    // Candidates keep arriving after the answer: pump them until the channel
    // opens or the caller aborts.
    const pumpAbort = new AbortController()
    const onExternalAbort = () => pumpAbort.abort()
    signal?.addEventListener('abort', onExternalAbort, { once: true })
    if (signal?.aborted) pumpAbort.abort()
    const pump = (async () => {
      while (!pumpAbort.signal.aborted) {
        const message = await waitForSignal({ signal: pumpAbort.signal })
        if (!message) return
        if (message.type !== 'candidate') continue
        try {
          if (pc.remoteDescription) await pc.addIceCandidate(message.candidate)
          else pendingCandidates.push(message.candidate)
        } catch {}
      }
    })().catch(() => {})

    try {
      await waitForChannelOpen(channel ?? await incoming, { signal: pumpAbort.signal })
      return { pc, channel }
    } finally {
      pumpAbort.abort()
      signal?.removeEventListener('abort', onExternalAbort)
      void pump
    }
  } catch (err) {
    try { pc.close() } catch {}
    throw err
  }
}
