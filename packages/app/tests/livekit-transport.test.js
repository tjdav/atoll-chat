import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RoomEvent } from 'livekit-client'

import { createLiveKitTransport } from '../src/lib/calls/livekit-transport.js'

class FakeMediaStream {
  constructor () {
    this.tracks = []
  }

  addTrack (track) {
    this.tracks.push(track)
  }

  removeTrack (track) {
    this.tracks = this.tracks.filter((t) => t !== track)
  }

  getTracks () {
    return this.tracks
  }
}

function fakeRoom () {
  const handlers = new Map()
  const room = {
    connected: null,
    disconnected: false,
    published: [],
    on (event, cb) {
      const set = handlers.get(event) ?? new Set()
      set.add(cb)
      handlers.set(event, set)
      return room
    },
    off (event, cb) {
      handlers.get(event)?.delete(cb)
    },
    emit (event, ...args) {
      for (const cb of handlers.get(event) ?? []) cb(...args)
    },
    async connect (url, token) {
      room.connected = { url, token }
    },
    async disconnect () {
      room.disconnected = true
    }
  }
  room.localParticipant = {
    publishTrack: async (track, opts) => {
      const publication = { track, opts }
      room.published.push(publication)
      return publication
    }
  }
  return room
}

test('addLocalTrack publishes a mid-call camera and updates the local stream', async () => {
  const room = fakeRoom()
  const localAudio = { kind: 'audio', enabled: true }
  const localStream = new FakeMediaStream()
  localStream.addTrack(localAudio)
  const transport = createLiveKitTransport({
    room,
    localStream,
    MediaStreamCtor: FakeMediaStream,
    onRemoteStream: () => {},
    onPeerState: () => {}
  })
  await transport.connect('wss://rtc.atoll.chat', 'jwt')

  const videoTrack = { kind: 'video', enabled: true }
  assert.equal(await transport.addLocalTrack(videoTrack), true)
  assert.deepEqual(localStream.getTracks(), [localAudio, videoTrack])
  assert.equal(room.published.length, 2)
  assert.equal(room.published[1].track, videoTrack)
  assert.equal(room.published[1].opts.source, 'camera')

  transport.setVideoEnabled(false)
  assert.equal(videoTrack.enabled, false)
  assert.equal(await transport.addLocalTrack(null), false)

  // A voice call that started without any local stream can still attach video.
  const createdRoom = fakeRoom()
  const created = createLiveKitTransport({
    room: createdRoom,
    localStream: null,
    MediaStreamCtor: FakeMediaStream
  })
  await created.connect('wss://rtc.atoll.chat', 'jwt')
  const attached = { kind: 'video', enabled: true }
  assert.equal(await created.addLocalTrack(attached), true)
  assert.deepEqual(created.getLocalStream().getTracks(), [attached])
})

test('publishes local tracks, receives remote tracks, and mirrors the peer-manager API', async () => {
  const room = fakeRoom()
  const localAudio = { kind: 'audio', enabled: true }
  const localVideo = { kind: 'video', enabled: true }
  const localStream = { getTracks: () => [localAudio, localVideo] }
  const remoteEvents = []
  const transport = createLiveKitTransport({
    room,
    localStream,
    MediaStreamCtor: FakeMediaStream,
    onRemoteStream: (key, stream) => remoteEvents.push([key, stream]),
    onPeerState: () => {}
  })

  await transport.connect('wss://rtc.atoll.chat', 'jwt')
  assert.deepEqual(room.connected, { url: 'wss://rtc.atoll.chat', token: 'jwt' })
  assert.equal(room.published.length, 2)
  assert.equal(room.published[0].opts.source, 'microphone')
  assert.equal(room.published[1].opts.source, 'camera')
  assert.equal(transport.getLocalStream(), localStream)

  const remoteTrack = { mediaStreamTrack: { id: 'r1' } }
  room.emit(RoomEvent.TrackSubscribed, remoteTrack, {}, { identity: 'u1:d1' })
  const remotes = transport.getRemoteStreams()
  assert.equal(remotes.length, 1)
  assert.equal(remotes[0].peerKey, 'u1:d1')
  assert.deepEqual(remotes[0].stream.getTracks(), [{ id: 'r1' }])
  assert.equal(transport.getPeerStates()['u1:d1'], 'connected')
  assert.equal(remoteEvents.length, 1)

  transport.setAudioMuted(true)
  assert.equal(localAudio.enabled, false)
  transport.setVideoEnabled(false)
  assert.equal(localVideo.enabled, false)

  room.emit(RoomEvent.TrackUnsubscribed, remoteTrack, {}, { identity: 'u1:d1' })
  assert.equal(transport.getRemoteStreams()[0].stream.getTracks().length, 0)

  room.emit(RoomEvent.ParticipantDisconnected, { identity: 'u1:d1' })
  assert.equal(transport.getPeerStates()['u1:d1'], undefined)
  assert.equal(transport.getRemoteStreams().length, 0)

  transport.closeAll()
  assert.equal(room.disconnected, true)
  // Idempotent.
  transport.closeAll()
})
