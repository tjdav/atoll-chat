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

/** Returns whether the local native call-media experiment flag is enabled. */
export function nativeCallMediaEnabled (storage = globalThis.localStorage) {
  try {
    return storage?.getItem?.(NATIVE_CALL_MEDIA_FLAG) === '1'
  } catch {
    return false
  }
}

/** Returns whether native GigaEdge capture processing is enabled for the test. */
export function nativeGigaEdgeEnabled (storage = globalThis.localStorage) {
  try {
    return storage?.getItem?.(NATIVE_GIGAEDGE_FLAG) === '1'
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
 *   onPeerState?: (peerKey: string, state: string) => void
 * }} [options]
 */
export function createNativeCallMediaTransport ({
  plugin = nativeCallMediaPlugin(),
  muted = false,
  speakerOn = false,
  useGigaEdge = false,
  onPeerState = () => {}
} = {}) {
  let closed = false
  let mutedState = Boolean(muted)
  let speakerState = Boolean(speakerOn)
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
        useGigaEdge: Boolean(useGigaEdge)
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
