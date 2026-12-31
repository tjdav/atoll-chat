import { RoomEvent, Track } from 'livekit-client'
import { acquireNextVideoTrack, replaceVideoTrack } from '../realtime/webrtc-media.js'

/**
 * LiveKit call transport.
 *
 * Mirrors the peer-manager interface used by the call plugin
 * (`getLocalStream`, `getRemoteStreams`, `getPeerStates`, `setAudioMuted`,
 * `setVideoEnabled`, `closeAll`) so the call UI works unchanged when the
 * server answers a join with `backend: "livekit"`.
 *
 * The `room` is injected: `new Room()` in the app, a fake in tests.
 */
export function createLiveKitTransport ({
  room,
  localStream,
  onRemoteStream = () => {
  },
  onPeerState = () => {
  },
  MediaStreamCtor = globalThis.MediaStream
}) {
  // Participant identity -> MediaStream.
  const remoteStreams = new Map()
  const peerStates = {}
  // { track, publication } pairs we can mute or stop later.
  const published = []
  let closed = false

  const keyOf = (participant) => participant?.identity ?? 'peer'

  const handlers = {
    [RoomEvent.TrackSubscribed]: (track, _publication, participant) => {
      const key = keyOf(participant)
      let stream = remoteStreams.get(key)
      if (!stream) {
        stream = new MediaStreamCtor()
        remoteStreams.set(key, stream)
      }
      stream.addTrack(track.mediaStreamTrack)
      peerStates[key] = 'connected'
      onPeerState(key, 'connected')
      onRemoteStream(key, stream)
    },
    [RoomEvent.TrackUnsubscribed]: (track, _publication, participant) => {
      const key = keyOf(participant)
      const stream = remoteStreams.get(key)
      stream?.removeTrack?.(track.mediaStreamTrack)
      onRemoteStream(key, stream)
    },
    [RoomEvent.ParticipantDisconnected]: (participant) => {
      const key = keyOf(participant)
      remoteStreams.delete(key)
      delete peerStates[key]
      onPeerState(key, 'disconnected')
    },
    [RoomEvent.ConnectionStateChanged]: (state) => {
      peerStates.self = String(state)
      onPeerState('self', String(state))
    }
  }

  const transport = {
    async connect (url, token) {
      for (const [event, handler] of Object.entries(handlers)) {
        room.on(event, handler)
      }
      await room.connect(url, token)
      for (const track of localStream?.getTracks?.() ?? []) {
        const source = track.kind === 'audio' ? Track.Source.Microphone : Track.Source.Camera
        const publication = await room.localParticipant.publishTrack(track, { source })
        published.push({
          track,
          publication
        })
      }
    },
    async addLocalTrack (track) {
      if (!track) return false
      if (!localStream && typeof MediaStreamCtor === 'function') {
        localStream = new MediaStreamCtor()
      }
      const existing = localStream?.getTracks?.() ?? []
      if (localStream?.addTrack && !existing.includes(track)) {
        localStream.addTrack(track)
      }
      const source = track.kind === 'audio' ? Track.Source.Microphone : Track.Source.Camera
      const publication = await room.localParticipant.publishTrack(track, { source })
      published.push({
        track,
        publication
      })
      return true
    },
    getLocalStream: () => localStream ?? null,
    getRemoteStreams: () => [...remoteStreams.entries()].map(([peerKey, stream]) => ({
      peerKey,
      stream
    })),
    getPeerStates: () => ({ ...peerStates }),
    setAudioMuted (muted) {
      for (const { track } of published) {
        if (track.kind === 'audio') {
          track.enabled = !muted
        }
      }
    },
    setVideoEnabled (enabled) {
      for (const { track } of published) {
        if (track.kind === 'video') {
          track.enabled = enabled
        }
      }
    },
    async switchCamera ({ mediaDevices, probeTrack } = {}) {
      const next = await acquireNextVideoTrack({ localStream, mediaDevices, probeTrack })
      if (!next) return false
      return replaceVideoTrack({
        localStream,
        next,
        replaceOnTargets: async (replacement, previous, rollback) => {
          for (const entry of published) {
            if (entry.track?.kind !== 'video') continue
            const publication = entry.publication
            const replace = typeof publication?.track?.replaceTrack === 'function'
              ? (track) => publication.track.replaceTrack(track)
              : typeof publication?.replaceTrack === 'function'
                ? (track) => publication.replaceTrack(track)
                : null
            if (!replace) throw new Error('replaceTrack unavailable')
            const oldEntryTrack = entry.track
            await replace(replacement)
            entry.track = replacement
            rollback.push(async (track) => {
              await replace(track)
              entry.track = oldEntryTrack
            })
          }
        }
      })
    },
    closeAll () {
      if (closed) {
        return
      }
      closed = true
      for (const [event, handler] of Object.entries(handlers)) {
        room.off?.(event, handler)
      }
      for (const { track } of published) {
        track.stop?.()
      }
      published.length = 0
      remoteStreams.clear()
      void room.disconnect?.()
    }
  }
  return transport
}
