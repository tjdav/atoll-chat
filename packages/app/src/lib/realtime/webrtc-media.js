const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toBase64 = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

const fromBase64 = (str) => {
  let b64 = String(str).replace(/-/g, '+').replace(/_/g, '/')
  while (b64.length % 4 !== 0) b64 += '='
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/**
 * Acquire local audio/video tracks via getUserMedia with graceful degradation
 * to listen-only mode when no media hardware is attached or permission is denied.
 */
export async function acquireLocalMedia({
  audio = true,
  video = false,
  videoConstraints,
  mediaDevices = globalThis.navigator?.mediaDevices
} = {}) {
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    return { stream: null, mediaState: 'no-device', error: 'MediaDevices unavailable' }
  }
  try {
    const stream = await mediaDevices.getUserMedia({ audio, video: videoConstraints ?? video })
    return { stream, mediaState: 'live', error: null }
  } catch (err) {
    const name = err?.name ?? ''
    const mediaState = name === 'NotAllowedError' || name === 'PermissionDeniedError'
      ? 'denied'
      : 'no-device'
    return { stream: null, mediaState, error: err?.message ?? name ?? 'Media unavailable' }
  }
}

/**
 * Sign a WebRTC signaling payload (offer/answer/candidate) with an Ed25519 private key
 * for Key Transparency client-side verification in persistent sessions.
 */
export async function signSignalEnvelope(signalObj, ed25519PrivateKey) {
  const payloadBytes = encoder.encode(JSON.stringify(signalObj))
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', ed25519PrivateKey, payloadBytes))
  return {
    payload: toBase64(payloadBytes),
    signature: toBase64(sig)
  }
}

/**
 * Verify an Ed25519-signed WebRTC signaling envelope against a peer's raw KT public key.
 * Returns the parsed signal object on valid signature, or null if invalid.
 */
export async function verifySignalEnvelope(envelope, rawPublicKeyBytes) {
  if (!envelope?.payload || !envelope?.signature || !rawPublicKeyBytes) return null
  try {
    const payloadBytes = fromBase64(envelope.payload)
    const sigBytes = fromBase64(envelope.signature)
    const key = await crypto.subtle.importKey('raw', rawPublicKeyBytes, { name: 'Ed25519' }, false, ['verify'])
    const valid = await crypto.subtle.verify('Ed25519', key, sigBytes, payloadBytes)
    if (!valid) return null
    return JSON.parse(decoder.decode(payloadBytes))
  } catch {
    return null
  }
}

/** A real camera track must produce frames, not a 0x0/2x2 placeholder. */
const MIN_VIDEO_DIMENSION = 16

const trackHasUsableDimensions = (track) => {
  const settings = track?.getSettings?.() ?? {}
  const width = Number(settings.width)
  const height = Number(settings.height)
  for (const value of [width, height]) {
    if (Number.isFinite(value) && value > 0 && value < MIN_VIDEO_DIMENSION) return false
  }
  return true
}

/**
 * Confirms a candidate video track is live and able to render real frames.
 * Uses a detachable probe element when a DOM exists, otherwise relies on the
 * track settings (for pure unit tests).
 */
export async function probeVideoTrack (track, {
  timeoutMs = 1500,
  doc = globalThis.document,
  MediaStreamCtor = globalThis.MediaStream
} = {}) {
  if (!track || track.readyState === 'ended') return false
  if (!trackHasUsableDimensions(track)) return false
  if (!doc || typeof doc.createElement !== 'function' || typeof MediaStreamCtor !== 'function') return true
  const video = doc.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStreamCtor([track])
  const loaded = new Promise((resolve) => {
    const done = () => resolve()
    video.addEventListener?.('loadeddata', done, { once: true })
    video.addEventListener?.('playing', done, { once: true })
    video.addEventListener?.('resize', done, { once: true })
    setTimeout(done, timeoutMs)
  })
  try {
    await video.play?.().catch?.(() => {})
    await loaded
    const width = Number(video.videoWidth) || 0
    const height = Number(video.videoHeight) || 0
    return width >= MIN_VIDEO_DIMENSION && height >= MIN_VIDEO_DIMENSION
  } catch {
    return false
  } finally {
    try { video.pause?.() } catch {}
    try { video.srcObject = null } catch {}
  }
}

/**
 * Returns whether this device/browser currently exposes more than one usable
 * camera (or a track whose facingMode capability can flip).
 */
export async function canSwitchCamera ({
  localStream = null,
  mediaDevices = globalThis.navigator?.mediaDevices
} = {}) {
  const current = localStream?.getVideoTracks?.()?.[0] ?? null
  const facing = current?.getCapabilities?.()?.facingMode
  if (Array.isArray(facing) && facing.length > 1) return true
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') return false
  try {
    const devices = await mediaDevices.enumerateDevices()
    return devices.filter((device) => device.kind === 'videoinput').length > 1
  } catch {
    return false
  }
}

/**
 * Pick the next local video track by cycling video inputs or flipping
 * facingMode. Candidates are validated before returning; placeholder tracks
 * (for example 2x2 frames from a failed WebView camera switch) are rejected
 * and the next candidate is tried. Returns null when no alternative works.
 */
export async function acquireNextVideoTrack ({
  localStream,
  mediaDevices = globalThis.navigator?.mediaDevices,
  probeTrack = probeVideoTrack,
  probeTimeoutMs = 1500
} = {}) {
  const current = localStream?.getVideoTracks?.()?.[0] ?? null
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') return null
  let cameras = []
  try {
    cameras = typeof mediaDevices.enumerateDevices === 'function'
      ? (await mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
      : []
  } catch {}
  const settings = current?.getSettings?.() ?? {}
  const ids = [...new Set(cameras.map((d) => d.deviceId).filter(Boolean))]
  const candidates = []
  if (ids.length > 1) {
    const currentIndex = ids.indexOf(settings.deviceId)
    const ordered = [...ids.slice(currentIndex + 1), ...ids.slice(0, Math.max(0, currentIndex + 1))]
    for (const id of ordered) {
      if (id !== settings.deviceId) candidates.push({ deviceId: { exact: id } })
    }
  }
  if (settings.facingMode) {
    const alternate = settings.facingMode === 'user' ? 'environment' : 'user'
    candidates.push({ facingMode: { ideal: alternate } }, { facingMode: { exact: alternate } })
  }
  if (ids.length === 1 && settings.deviceId && settings.deviceId !== ids[0]) {
    candidates.push({ deviceId: { exact: ids[0] } })
  }
  for (const videoConstraints of candidates) {
    let mediaStream = null
    try {
      mediaStream = await mediaDevices.getUserMedia({ audio: false, video: videoConstraints })
      const track = mediaStream?.getVideoTracks?.()?.[0] ?? null
      if (!track) continue
      const nextSettings = track.getSettings?.() ?? {}
      const sameDevice = settings.deviceId && nextSettings.deviceId && settings.deviceId === nextSettings.deviceId
      const sameFacing = !settings.deviceId && settings.facingMode && nextSettings.facingMode && settings.facingMode === nextSettings.facingMode
      if (sameDevice || sameFacing) {
        for (const extra of mediaStream.getTracks?.() ?? []) {
          try { extra.stop?.() } catch {}
        }
        continue
      }
      const valid = await probeTrack(track, { timeoutMs: probeTimeoutMs })
      if (!valid) {
        for (const extra of mediaStream.getTracks?.() ?? []) {
          try { extra.stop?.() } catch {}
        }
        continue
      }
      for (const extra of mediaStream.getTracks?.() ?? []) {
        if (extra !== track && extra.kind !== 'video') {
          try { extra.stop?.() } catch {}
        }
      }
      return track
    } catch {
      for (const extra of mediaStream?.getTracks?.() ?? []) {
        try { extra.stop?.() } catch {}
      }
    }
  }
  return null
}

/**
 * Atomically swaps a validated replacement video track onto localStream and
 * the supplied senders/publications. Restores the previous track when any
 * replacement fails; stops the old track only after success.
 */
export async function replaceVideoTrack ({
  localStream,
  next,
  replaceOnTargets = async () => {}
} = {}) {
  if (!next) return false
  const previous = localStream?.getVideoTracks?.()?.[0] ?? null
  const rollback = []
  try {
    await replaceOnTargets(next, previous, rollback)
  } catch {
    for (const undo of rollback.reverse()) {
      try { await undo(previous) } catch {}
    }
    try { next.stop?.() } catch {}
    return false
  }
  if (localStream && typeof localStream.removeTrack === 'function' && previous) {
    localStream.removeTrack(previous)
  }
  if (localStream && typeof localStream.addTrack === 'function') {
    const existing = localStream.getTracks?.() ?? []
    if (!existing.includes(next)) localStream.addTrack(next)
  }
  if (previous && previous !== next) {
    try { previous.stop?.() } catch {}
  }
  return true
}

/**
 * Multi-peer DTLS-SRTP WebRTC mesh controller supporting 1:1 calls and group hangouts.
 */
export function createPeerManager({
  iceServers = [],
  localStream = null,
  onSignalOut = () => {},
  onRemoteStream = () => {},
  onPeerState = () => {},
  PeerConnectionCtor = globalThis.RTCPeerConnection
} = {}) {
  const peers = new Map() // peerKey -> { pc, polite, makingOffer, pendingCandidates, remoteStream }

  const getOrCreatePeer = (peerKey, polite = false) => {
    if (peers.has(peerKey)) return peers.get(peerKey)
    if (typeof PeerConnectionCtor !== 'function') return null

    const pc = new PeerConnectionCtor({ iceServers })
    const entry = {
      pc,
      polite,
      makingOffer: false,
      pendingCandidates: [],
      remoteStream: null
    }

    if (localStream && typeof localStream.getTracks === 'function') {
      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream)
      }
    }

    pc.onicecandidate = (event) => {
      if (event?.candidate) {
        onSignalOut(peerKey, { type: 'candidate', candidate: event.candidate })
      }
    }

    pc.ontrack = (event) => {
      const stream = event?.streams?.[0] ?? null
      if (stream) {
        entry.remoteStream = stream
        onRemoteStream(peerKey, stream)
      }
    }

    pc.onconnectionstatechange = () => {
      onPeerState(peerKey, pc.connectionState ?? 'new')
    }

    peers.set(peerKey, entry)
    return entry
  }

  return {
    getLocalStream: () => localStream,

    getRemoteStreams() {
      const out = []
      for (const [peerKey, entry] of peers.entries()) {
        if (entry.remoteStream) out.push({ peerKey, stream: entry.remoteStream })
      }
      return out
    },

    getPeerStates() {
      const out = {}
      for (const [peerKey, entry] of peers.entries()) {
        out[peerKey] = entry.pc.connectionState ?? 'new'
      }
      return out
    },

    async connectPeer(peerKey, { polite = false } = {}) {
      const entry = getOrCreatePeer(peerKey, polite)
      if (!entry) return null
      if (!polite) {
        entry.makingOffer = true
        try {
          const offer = await entry.pc.createOffer()
          await entry.pc.setLocalDescription(offer)
          onSignalOut(peerKey, { type: 'offer', sdp: entry.pc.localDescription?.sdp ?? offer.sdp })
        } finally {
          entry.makingOffer = false
        }
      }
      return entry.pc
    },

    /**
     * Adds a newly acquired local track (for example a camera enabled
     * mid-call) to the local stream and every active peer connection, then
     * renegotiates each peer so the remote side starts receiving it.
     */
    async addLocalTrack(track) {
      if (!track) return false
      if (!localStream && typeof globalThis.MediaStream === 'function') {
        localStream = new globalThis.MediaStream([track])
      }
      if (localStream && typeof localStream.addTrack === 'function') {
        const existing = typeof localStream.getTracks === 'function' ? localStream.getTracks() : []
        if (!existing.includes(track)) localStream.addTrack(track)
      }

      for (const [peerKey, entry] of peers.entries()) {
        try {
          entry.pc.addTrack(track, localStream ?? new globalThis.MediaStream([track]))
          entry.makingOffer = true
          try {
            const offer = await entry.pc.createOffer()
            await entry.pc.setLocalDescription(offer)
            onSignalOut(peerKey, { type: 'offer', sdp: entry.pc.localDescription?.sdp ?? offer.sdp })
          } finally {
            entry.makingOffer = false
          }
        } catch {}
      }
      return true
    },

    async handleSignal(peerKey, signal, { polite = true } = {}) {
      const entry = getOrCreatePeer(peerKey, polite)
      if (!entry || !signal) return false

      if (signal.type === 'offer' || signal.type === 'answer') {
        const offerCollision = signal.type === 'offer' && (
          entry.makingOffer || (entry.pc.signalingState && entry.pc.signalingState !== 'stable')
        )
        if (offerCollision && !entry.polite) {
          return false
        }

        await entry.pc.setRemoteDescription({ type: signal.type, sdp: signal.sdp })

        // Drain any ICE candidates that arrived before remoteDescription was applied
        while (entry.pendingCandidates.length > 0) {
          const cand = entry.pendingCandidates.shift()
          await entry.pc.addIceCandidate(cand)
        }

        if (signal.type === 'offer') {
          const answer = await entry.pc.createAnswer()
          await entry.pc.setLocalDescription(answer)
          onSignalOut(peerKey, { type: 'answer', sdp: entry.pc.localDescription?.sdp ?? answer.sdp })
        }
        return true
      }

      if (signal.type === 'candidate' && signal.candidate) {
        if (!entry.pc.remoteDescription) {
          entry.pendingCandidates.push(signal.candidate)
        } else {
          await entry.pc.addIceCandidate(signal.candidate)
        }
        return true
      }

      return false
    },

    setAudioMuted(muted) {
      if (!localStream || typeof localStream.getAudioTracks !== 'function') return
      for (const track of localStream.getAudioTracks()) {
        track.enabled = !muted
      }
    },

    setVideoEnabled(enabled) {
      if (!localStream || typeof localStream.getVideoTracks !== 'function') return
      for (const track of localStream.getVideoTracks()) {
        track.enabled = Boolean(enabled)
      }
    },

    async switchCamera({ mediaDevices = globalThis.navigator?.mediaDevices, probeTrack } = {}) {
      const next = await acquireNextVideoTrack({ localStream, mediaDevices, probeTrack })
      if (!next) return false
      return replaceVideoTrack({
        localStream,
        next,
        replaceOnTargets: async (replacement, previous, rollback) => {
          for (const entry of peers.values()) {
            const senders = entry.pc?.getSenders?.() ?? []
            for (const sender of senders) {
              if (sender.track?.kind !== 'video') continue
              if (typeof sender.replaceTrack !== 'function') throw new Error('replaceTrack unavailable')
              await sender.replaceTrack(replacement)
              rollback.push((track) => sender.replaceTrack(track))
            }
          }
        }
      })
    },

    closePeer(peerKey) {
      const entry = peers.get(peerKey)
      if (!entry) return
      try { entry.pc.close() } catch {}
      peers.delete(peerKey)
    },

    closeAll() {
      for (const entry of peers.values()) {
        try { entry.pc.close() } catch {}
      }
      peers.clear()
      if (localStream && typeof localStream.getTracks === 'function') {
        for (const track of localStream.getTracks()) {
          try { track.stop() } catch {}
        }
      }
    }
  }
}
