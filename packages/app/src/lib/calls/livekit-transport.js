import { RoomEvent, Track } from 'livekit-client'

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
