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

/**
 * Pick the next local video track (deviceId cycle or facingMode flip) and
 * return it without touching the existing stream yet. Returns null when no
 * alternative camera exists.
 */
export async function acquireNextVideoTrack ({
  localStream,
  mediaDevices = globalThis.navigator?.mediaDevices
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
  const ids = cameras.map((d) => d.deviceId).filter(Boolean)
  let videoConstraints = null
  if (ids.length > 1) {
    const index = ids.indexOf(settings.deviceId)
    const nextId = ids[(index + 1) % ids.length]
    if (nextId) videoConstraints = { deviceId: { exact: nextId } }
  } else if (settings.facingMode) {
    videoConstraints = { facingMode: { exact: settings.facingMode === 'user' ? 'environment' : 'user' } }
  } else if (ids.length === 1 && settings.deviceId && settings.deviceId !== ids[0]) {
    videoConstraints = { deviceId: { exact: ids[0] } }
  }
  if (!videoConstraints) return null
  const media = await acquireLocalMedia({ audio: false, video: true, videoConstraints, mediaDevices })
  const track = media.stream?.getVideoTracks?.()?.[0] ?? null
  if (!track) return null
  // Stop any non-video tracks on the temporary stream.
  for (const extra of media.stream?.getTracks?.() ?? []) {
    if (extra !== track && extra.kind !== 'video') {
      try { extra.stop() } catch {}
    }
  }
  return track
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

    async switchCamera({ mediaDevices = globalThis.navigator?.mediaDevices } = {}) {
      const next = await acquireNextVideoTrack({ localStream, mediaDevices })
      if (!next) return false
      const previous = localStream?.getVideoTracks?.()?.[0] ?? null
      let replaced = false
      for (const entry of peers.values()) {
        const senders = entry.pc?.getSenders?.() ?? []
        for (const sender of senders) {
          if (sender.track?.kind !== 'video') continue
          if (typeof sender.replaceTrack === 'function') {
            await sender.replaceTrack(next)
            replaced = true
          }
        }
      }
      if (localStream && typeof localStream.removeTrack === 'function' && previous) {
        localStream.removeTrack(previous)
      }
      if (localStream && typeof localStream.addTrack === 'function') {
        localStream.addTrack(next)
      }
      if (previous) {
        try { previous.stop?.() } catch {}
      }
      return replaced || true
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
