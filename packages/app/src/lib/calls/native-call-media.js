/**
 * Android native LiveKit call-media bridge (experiment flag).
 *
 * When enabled on Android Capacitor builds, voice calls connect with the
 * native LiveKit Android SDK instead of the WebView's livekit-client WebRTC
 * stack. The returned transport mirrors the peer-manager interface used by
 * the call plugin while native code owns capture, publication, playback, and
 * audio routing.
 */

export const NATIVE_CALL_MEDIA_FLAG = 'atoll_native_call_media'
export const NATIVE_GIGAEDGE_FLAG = 'atoll_native_gigaedge'

/** Native call media is on by default on Android; `0` is a local kill switch. */
export function nativeCallMediaEnabled (storage = globalThis.localStorage) {
  try {
    if (!storage?.getItem) return false
    return storage.getItem(NATIVE_CALL_MEDIA_FLAG) !== '0'
  } catch {
    return false
  }
}

/** Native GigaEdge capture is on by default; `0` falls back to WebRTC audio processing. */
export function nativeGigaEdgeEnabled (storage = globalThis.localStorage) {
  try {
    if (!storage?.getItem) return false
    return storage.getItem(NATIVE_GIGAEDGE_FLAG) !== '0'
  } catch {
    return false
  }
}

/** Resolves the NativeCallMedia Capacitor plugin on Android, if present. */
export function nativeCallMediaPlugin () {
  return globalThis.window?.Capacitor?.Plugins?.NativeCallMedia ??
    globalThis.Capacitor?.Plugins?.NativeCallMedia ?? null
}

/** Checks whether the installed native plugin can host a call. */
export async function nativeCallMediaAvailable (plugin = nativeCallMediaPlugin()) {
  if (!plugin || typeof plugin.start !== 'function') return false
  try {
    const info = await plugin.isAvailable?.()
    return info?.available !== false
  } catch {
    return false
  }
}

/**
 * Creates a peer-manager-compatible transport backed by NativeCallMedia.
 *
 * @param {{
 *   plugin?: object | null,
 *   muted?: boolean,
 *   speakerOn?: boolean,
 *   useGigaEdge?: boolean,
 *   noiseCancellation?: boolean,
 *   echoCancellation?: boolean,
 *   onPeerState?: (peerKey: string, state: string) => void
 * }} [options]
 */
export function createNativeCallMediaTransport ({
  plugin = nativeCallMediaPlugin(),
  muted = false,
  speakerOn = false,
  useGigaEdge = true,
  noiseCancellation = true,
  echoCancellation = true,
  onPeerState = () => {}
} = {}) {
  let closed = false
  let mutedState = Boolean(muted)
  let speakerState = Boolean(speakerOn)
  let noiseCancellationState = Boolean(noiseCancellation)
  let echoCancellationState = Boolean(echoCancellation)
  let peerStates = {}

  const setPeerState = (key, state) => {
    if (state === 'disconnected') delete peerStates[key]
    else peerStates[key] = state
    onPeerState(key, state)
  }

  return {
    native: true,
    async connect (url, token) {
      if (!plugin?.start) throw new Error('native_call_media_unavailable')
      await plugin.start({
        url,
        token,
        muted: mutedState,
        speakerOn: speakerState,
        useGigaEdge: Boolean(useGigaEdge),
        noiseCancellation: noiseCancellationState,
        echoCancellation: echoCancellationState
      })
      closed = false
      setPeerState('self', 'connected')
    },
    async setSpeaker (enabled) {
      speakerState = Boolean(enabled)
      if (plugin?.setSpeaker) {
        await plugin.setSpeaker({ enabled: speakerState })
      }
      return speakerState
    },
    async setNoiseCancellation (enabled) {
      noiseCancellationState = Boolean(enabled)
      if (plugin?.setNoiseCancellation) {
        await plugin.setNoiseCancellation({ enabled: noiseCancellationState })
      }
      return noiseCancellationState
    },
    async setEchoCancellation (enabled) {
      echoCancellationState = Boolean(enabled)
      if (plugin?.setEchoCancellation) {
        await plugin.setEchoCancellation({ enabled: echoCancellationState })
      }
      return echoCancellationState
    },
    getLocalStream: () => null,
    getRemoteStreams: () => [],
    getPeerStates: () => ({ ...peerStates }),
    setAudioMuted (nextMuted) {
      mutedState = Boolean(nextMuted)
      Promise.resolve(plugin?.setMicrophoneMuted?.({ muted: mutedState })).catch(() => {})
      return mutedState
    },
    setVideoEnabled () {
    },
    async addLocalTrack () {
      return false
    },
    async switchCamera () {
      return false
    },
    async getState () {
      return plugin?.getState?.() ?? { connected: !closed }
    },
    closeAll () {
      if (closed) return
      closed = true
      setPeerState('self', 'disconnected')
      Promise.resolve(plugin?.stop?.()).catch(() => {})
    }
  }
}
