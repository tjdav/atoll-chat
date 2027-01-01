import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  acquireLocalMedia,
  acquireNextVideoTrack,
  canSwitchCamera,
  createPeerManager,
  signSignalEnvelope,
  verifySignalEnvelope
} from '../src/lib/realtime/webrtc-media.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { clearSessionToken, setSessionToken } from '../src/lib/auth/token-store.js'
import callPlugin from '../src/plugins/call-plugin.js'
import sessionPlugin from '../src/plugins/session-plugin.js'

const defaultLocalStorage = {
  getItem: (key) => (key === 'atoll_client_id' ? 'client_self_123456' : null),
  setItem: () => {}
}
const originalLocalStorage = globalThis.localStorage
globalThis.localStorage = defaultLocalStorage

class MockRTCPeerConnection {
  constructor(config) {
    this.config = config
    this.signalingState = 'stable'
    this.connectionState = 'new'
    this.localDescription = null
    this.remoteDescription = null
    this.addedTracks = []
    this.iceCandidates = []
    this.closed = false
    this.onicecandidate = null
    this.ontrack = null
    this.onconnectionstatechange = null
  }

  addTrack(track, stream) {
    this.addedTracks.push({ track, stream })
  }

  async createOffer() {
    return { type: 'offer', sdp: 'v=0\r\nfake-offer-sdp' }
  }

  async createAnswer() {
    return { type: 'answer', sdp: 'v=0\r\nfake-answer-sdp' }
  }

  async setLocalDescription(desc) {
    this.localDescription = desc
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable'
  }

  async setRemoteDescription(desc) {
    this.remoteDescription = desc
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable'
  }

  async addIceCandidate(cand) {
    if (!this.remoteDescription) throw new Error('remoteDescription not set')
    this.iceCandidates.push(cand)
  }

  close() {
    this.closed = true
    this.connectionState = 'closed'
  }
}

function createMockStream() {
  const audioTrack = { kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true } }
  const videoTrack = { kind: 'video', enabled: true, stopped: false, stop() { this.stopped = true } }
  return {
    audioTrack,
    videoTrack,
    getTracks: () => [audioTrack, videoTrack],
    getAudioTracks: () => [audioTrack],
    getVideoTracks: () => [videoTrack]
  }
}

test('acquireLocalMedia gracefully handles live, denied, and no-device states', async () => {
  const fakeStream = createMockStream()

  const live = await acquireLocalMedia({
    audio: true,
    video: true,
    mediaDevices: { getUserMedia: async () => fakeStream }
  })
  assert.equal(live.mediaState, 'live')
  assert.equal(live.stream, fakeStream)
  assert.equal(live.error, null)

  const denied = await acquireLocalMedia({
    mediaDevices: {
      getUserMedia: async () => {
        const err = new Error('Permission denied')
        err.name = 'NotAllowedError'
        throw err
      }
    }
  })
  assert.equal(denied.mediaState, 'denied')
  assert.equal(denied.stream, null)

  const noDevice = await acquireLocalMedia({ mediaDevices: null })
  assert.equal(noDevice.mediaState, 'no-device')
  assert.equal(noDevice.stream, null)
})

test('signSignalEnvelope and verifySignalEnvelope round-trip with Ed25519 and reject tampering', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))

  const signal = { type: 'offer', sdp: 'v=0\r\ntest-sdp' }
  const envelope = await signSignalEnvelope(signal, keys.privateKey)
  assert.equal(typeof envelope.payload, 'string')
  assert.equal(typeof envelope.signature, 'string')

  const verified = await verifySignalEnvelope(envelope, rawPub)
  assert.deepEqual(verified, signal)

  const tampered = { ...envelope, signature: 'AAAA' + envelope.signature.slice(4) }
  assert.equal(await verifySignalEnvelope(tampered, rawPub), null)
})

test('createPeerManager exchanges offer, answer, buffered ICE candidates, and cleans up on closeAll', async () => {
  const aliceStream = createMockStream()
  const bobStream = createMockStream()
  const aliceSignals = []
  const bobSignals = []
  const remoteStreams = []

  const alice = createPeerManager({
    iceServers: [{ urls: ['stun:stun.example:3478'] }],
    localStream: aliceStream,
    onSignalOut: (peerKey, sig) => aliceSignals.push({ peerKey, sig }),
    PeerConnectionCtor: MockRTCPeerConnection
  })

  const bob = createPeerManager({
    iceServers: [{ urls: ['stun:stun.example:3478'] }],
    localStream: bobStream,
    onSignalOut: (peerKey, sig) => bobSignals.push({ peerKey, sig }),
    onRemoteStream: (peerKey, stream) => remoteStreams.push({ peerKey, stream }),
    PeerConnectionCtor: MockRTCPeerConnection
  })

  // Send an ICE candidate to Bob BEFORE the offer arrives — must buffer until setRemoteDescription
  const earlyCand = { candidate: 'candidate:1 1 UDP 2122252543 127.0.0.1 50000 typ host' }
  assert.equal(await bob.handleSignal('alice:dev1', { type: 'candidate', candidate: earlyCand }), true)

  // Alice initiates offer
  const alicePc = await alice.connectPeer('bob:dev1', { polite: false })
  assert.equal(alicePc.addedTracks.length, 2)
  assert.equal(aliceSignals.length, 1)
  assert.equal(aliceSignals[0].sig.type, 'offer')

  // Bob receives Alice's offer -> drains buffered ICE candidate and emits answer
  assert.equal(await bob.handleSignal('alice:dev1', aliceSignals[0].sig, { polite: true }), true)
  assert.equal(bobSignals.length, 1)
  assert.equal(bobSignals[0].sig.type, 'answer')

  // Alice receives Bob's answer
  assert.equal(await alice.handleSignal('bob:dev1', bobSignals[0].sig, { polite: false }), true)
  assert.equal(alicePc.signalingState, 'stable')

  // Mute / video toggle controls local track.enabled
  alice.setAudioMuted(true)
  assert.equal(aliceStream.audioTrack.enabled, false)
  alice.setAudioMuted(false)
  assert.equal(aliceStream.audioTrack.enabled, true)
  alice.setVideoEnabled(false)
  assert.equal(aliceStream.videoTrack.enabled, false)

  // Cleanup stops all tracks and closes peer connections
  alice.closeAll()
  bob.closeAll()
  assert.equal(alicePc.closed, true)
  assert.equal(aliceStream.audioTrack.stopped, true)
  assert.equal(aliceStream.videoTrack.stopped, true)
  assert.equal(remoteStreams.length, 0)
})

test('createPeerManager adds a mid-call local track and renegotiates active peers', async () => {
  const audioTrack = { kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true } }
  const videoTrack = { kind: 'video', enabled: true, stopped: false, stop() { this.stopped = true } }
  const tracks = [audioTrack]
  const stream = {
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
    getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
    addTrack: (track) => { tracks.push(track) }
  }
  const signals = []
  const manager = createPeerManager({
    localStream: stream,
    onSignalOut: (peerKey, sig) => signals.push({ peerKey, sig }),
    PeerConnectionCtor: MockRTCPeerConnection
  })
  const pc = await manager.connectPeer('bob:dev1', { polite: false })
  await manager.handleSignal('bob:dev1', { type: 'answer', sdp: 'answer' }, { polite: false })
  assert.equal(pc.addedTracks.length, 1)
  const signalsBefore = signals.length

  assert.equal(await manager.addLocalTrack(videoTrack), true)
  assert.equal(manager.getLocalStream().getVideoTracks().length, 1)
  assert.equal(pc.addedTracks.length, 2)
  assert.equal(pc.addedTracks[1].track, videoTrack)
  assert.equal(signals.length, signalsBefore + 1)
  assert.equal(signals.at(-1).sig.type, 'offer')
  assert.equal(signals.at(-1).peerKey, 'bob:dev1')
  manager.closeAll()
  assert.equal(videoTrack.stopped, true)
})

test('call-plugin toggleVideo acquires a camera track once and renegotiates the peer', async () => {
  const audioTrack = { kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true } }
  const videoTrack = { kind: 'video', enabled: true, stopped: false, stop() { this.stopped = true } }
  const streamTracks = [audioTrack]
  const audioStream = {
    getTracks: () => [...streamTracks],
    getAudioTracks: () => streamTracks.filter((track) => track.kind === 'audio'),
    getVideoTracks: () => streamTracks.filter((track) => track.kind === 'video'),
    addTrack: (track) => { streamTracks.push(track) }
  }
  const videoStream = {
    getTracks: () => [videoTrack],
    getAudioTracks: () => [],
    getVideoTracks: () => [videoTrack]
  }
  const gumCalls = []
  const acquireCalls = []
  const mediaDevices = {
    getUserMedia: async (constraints) => {
      gumCalls.push(constraints)
      return constraints.video ? videoStream : audioStream
    }
  }
  const voiceEnhance = {
    acquire: async (options) => {
      acquireCalls.push(options)
      const stream = await mediaDevices.getUserMedia({ audio: true, video: Boolean(options.video) })
      return {
        stream,
        mediaState: 'live',
        error: null,
        noiseCancellation: true,
        state: 'enhanced',
        usesAudioContext: false,
        setReferences () {},
        async setNoiseCancellation () {},
        dispose () {
          for (const track of stream?.getTracks?.() ?? []) track.stop()
        }
      }
    }
  }
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const peerConnectionDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection')
  const originalFetch = globalThis.fetch
  const handlers = new Map()
  const posts = []
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices },
    configurable: true
  })
  Object.defineProperty(globalThis, 'RTCPeerConnection', {
    value: MockRTCPeerConnection,
    configurable: true,
    writable: true
  })
  setSessionToken('test-session-token')
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    if (href.includes('/users/me/devices')) {
      return { ok: true, json: async () => ({ devices: [{ client_id: 'client_self_123456' }] }) }
    }
    if (href.includes('/calls/call-1/join')) {
      return {
        ok: true,
        json: async () => ({
          backend: 'mesh',
          participants: ['u_a_self', 'u_z_peer'],
          participant_clients: [
            { user_id: 'u_a_self', client_ids: ['client_self_123456'] },
            { user_id: 'u_z_peer', client_ids: ['client_peer_123456'] }
          ]
        })
      }
    }
    if (href.includes('/signal')) {
      posts.push(JSON.parse(options.body))
      return { ok: true, json: async () => ({ delivered_to: 1 }) }
    }
    return { ok: true, json: async () => ({}) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u_a_self' }) },
      turn: { credentials: async () => null },
      voiceEnhance,
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      }
    }))
    await api.start('room-1', 'voice', { callId: 'call-1' })
    await api.connectPeer('u_z_peer')
    assert.equal(acquireCalls.length, 1)
    assert.deepEqual(acquireCalls[0], {
      scope: 'calls',
      audio: true,
      video: false,
      noiseCancellation: true,
      echoCancellation: true
    })
    assert.equal(gumCalls.length, 1)
    assert.deepEqual(gumCalls[0], { audio: true, video: false })
    const postsBeforeCamera = posts.length

    assert.equal(await api.toggleVideo(), true)
    assert.equal(api.active().videoEnabled, true)
    assert.equal(api.localStream().getVideoTracks().length, 1)
    assert.equal(gumCalls.length, 2)
    assert.deepEqual(gumCalls[1], { audio: false, video: true })
    assert.equal(videoTrack.enabled, true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.ok(posts.length >= postsBeforeCamera + 2)

    assert.equal(await api.toggleVideo(), false)
    assert.equal(api.active().videoEnabled, false)
    assert.equal(videoTrack.enabled, false)
    assert.equal(gumCalls.length, 2)

    assert.equal(await api.toggleVideo(), true)
    assert.equal(api.active().videoEnabled, true)
    assert.equal(api.active().mode, 'video')
    assert.equal(videoTrack.enabled, true)
    assert.equal(gumCalls.length, 2)
    await api.end()
    const ended = api.history().find((entry) => entry.callId === 'call-1')
    assert.equal(ended.mode, 'video')
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
    if (peerConnectionDescriptor) Object.defineProperty(globalThis, 'RTCPeerConnection', peerConnectionDescriptor)
    else delete globalThis.RTCPeerConnection
  }
})

test('createPeerManager resolves offer glare using polite/impolite roles', async () => {
  const impolite = createPeerManager({ PeerConnectionCtor: MockRTCPeerConnection })
  await impolite.connectPeer('peer:1', { polite: false })
  // Impolite peer has local offer pending -> ignores incoming colliding offer
  const accepted = await impolite.handleSignal('peer:1', { type: 'offer', sdp: 'colliding' }, { polite: false })
  assert.equal(accepted, false)
  impolite.closeAll()
})

test('call-plugin wires socket call.signal listener and exposes mediaState', async () => {
  const listeners = new Map()
  let unsubscribed = false
  const api = (await callPlugin.client.context(testContext({})))(testContext({
    socket: {
      on: (event, cb) => {
        listeners.set(event, cb)
        return () => { unsubscribed = true }
      }
    }
  }))

  const started = await api.start('room-webrtc', 'voice')
  assert.equal(started.mediaState, 'no-device')
  assert.equal(listeners.has('call.signal'), true)

  await api.end()
  assert.equal(unsubscribed, true)
})

test('call-plugin signals occupied participant clients and wraps the call key to the sender', async () => {
  const handlers = new Map()
  const posts = []
  const originalFetch = globalThis.fetch
  setSessionToken('test-session-token')
  const peekEnvelope = (wire) => {
    try { return JSON.parse(Buffer.from(wire, 'base64').toString('utf8')) } catch { return null }
  }
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    if (href.includes('/users/me/devices')) {
      return { ok: true, json: async () => ({ devices: [{ client_id: 'client_self_123456' }] }) }
    }
    if (href.includes('/calls/call-1/join')) {
      return {
        ok: true,
        json: async () => ({
          backend: 'mesh',
          participants: ['u_a_self', 'u_z_peer'],
          participant_clients: [
            { user_id: 'u_a_self', client_ids: ['client_self_123456'] },
            { user_id: 'u_z_peer', client_ids: ['client_peer_123456'] }
          ]
        })
      }
    }
    if (href.includes('/signal')) {
      posts.push(JSON.parse(options.body))
      return { ok: true, json: async () => ({ delivered_to: 1 }) }
    }
    return { ok: true, json: async () => ({}) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u_a_self' }) },
      turn: { credentials: async () => null },
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      }
    }))
    await api.start('room-1', 'voice', { callId: 'call-1' })

    // The joiner targets the peer's occupied client id, never "default".
    assert.equal(posts.length, 1)
    assert.equal(posts[0].target_client_id, 'client_peer_123456')
    assert.equal(posts[0].target_user_id, 'u_z_peer')
    const initial = peekEnvelope(posts[0].envelope)
    assert.equal(initial.signal_type, 'ephemeral_key')

    // The holder (lowest user id) replies to the sender's client id with the
    // wrapped call key and records the peer as a participant.
    const peerKey = Buffer.from(x25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32)))).toString('base64url')
    await handlers.get('call.signal')({
      call_id: 'call-1',
      sender_user_id: 'u_z_peer',
      sender_client_id: 'client_peer_123456',
      target_client_id: 'client_self_123456',
      envelope: Buffer.from(JSON.stringify({
        signal_type: 'ephemeral_key',
        payload: { key: peerKey }
      })).toString('base64')
    })
    const wrapped = posts.find((post) => peekEnvelope(post.envelope)?.signal_type === 'call_key')
    assert.ok(wrapped)
    assert.equal(wrapped.target_user_id, 'u_z_peer')
    assert.equal(wrapped.target_client_id, 'client_peer_123456')
    await api.end()
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
  }
})

test('call-plugin falls back to leave and a leave signal when /end is forbidden', async () => {
  const handlers = new Map()
  const signals = []
  const order = []
  let leaveBody = null
  const originalFetch = globalThis.fetch
  setSessionToken('test-session-token')
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    if (href.includes('/users/me/devices')) {
      return { ok: true, status: 200, json: async () => ({ devices: [{ client_id: 'client_self_123456' }] }) }
    }
    if (href.includes('/calls/call-1/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          backend: 'mesh',
          participants: ['u_a_self', 'u_z_peer'],
          participant_clients: [
            { user_id: 'u_a_self', client_ids: ['client_self_123456'] },
            { user_id: 'u_z_peer', client_ids: ['client_peer_123456'] }
          ]
        })
      }
    }
    if (href.includes('/signal')) {
      signals.push(JSON.parse(options.body))
      order.push('signal')
      return { ok: true, status: 200, json: async () => ({ delivered_to: 1 }) }
    }
    if (href.includes('/end')) {
      order.push('end')
      return { ok: false, status: 403, json: async () => ({ error: 'forbidden' }) }
    }
    if (href.endsWith('/leave')) {
      order.push('leave')
      leaveBody = JSON.parse(options.body)
      return { ok: true, status: 204, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u_a_self' }) },
      turn: { credentials: async () => null },
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      }
    }))
    await api.start('room-1', 'voice', { callId: 'call-1' })
    assert.equal(signals.length, 1)
    await api.end()
    assert.deepEqual(leaveBody, { client_id: 'client_self_123456', mode: 'voice' })
    assert.equal(api.active(), null)
    assert.equal(signals.length, 2)
    assert.equal(signals[1].target_user_id, 'u_z_peer')
    assert.equal(signals[1].target_client_id, 'client_peer_123456')
    // The leave signal must be sent while the sender is still in occupancy.
    assert.deepEqual(order.slice(-2), ['signal', 'leave'])
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
  }
})

test('call-plugin rotates and redistributes the call key when participants join or leave', async () => {
  const handlers = new Map()
  const posts = []
  const originalFetch = globalThis.fetch
  setSessionToken('test-session-token')
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    if (href.includes('/users/me/devices')) {
      return { ok: true, status: 200, json: async () => ({ devices: [{ client_id: 'client_self_123456' }] }) }
    }
    if (href.includes('/calls/call-1/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          backend: 'mesh',
          participants: ['u_a_self', 'u_z_old'],
          participant_clients: [
            { user_id: 'u_a_self', client_ids: ['client_self_123456'] },
            { user_id: 'u_z_old', client_ids: ['client_old_123456'] }
          ]
        })
      }
    }
    if (href.includes('/signal')) {
      posts.push(JSON.parse(options.body))
      return { ok: true, status: 200, json: async () => ({ delivered_to: 1 }) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  const envelope = (post) => {
    try { return JSON.parse(Buffer.from(post.envelope, 'base64').toString('utf8')) } catch { return null }
  }
  const callKeysTo = (targetClientId) => posts.filter((post) =>
    post.target_client_id === targetClientId && envelope(post)?.signal_type === 'call_key'
  ).length
  const peerPublicKey = () => Buffer.from(x25519.getPublicKey(crypto.getRandomValues(new Uint8Array(32)))).toString('base64url')
  const sendEphemeral = (userId, clientId, key) => handlers.get('call.signal')({
    call_id: 'call-1',
    sender_user_id: userId,
    sender_client_id: clientId,
    target_client_id: 'client_self_123456',
    envelope: Buffer.from(JSON.stringify({
      signal_type: 'ephemeral_key',
      payload: { key }
    })).toString('base64')
  })
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u_a_self' }) },
      turn: { credentials: async () => null },
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      }
    }))
    await api.start('room-1', 'voice', { callId: 'call-1' })
    await sendEphemeral('u_z_old', 'client_old_123456', peerPublicKey())
    assert.equal(callKeysTo('client_old_123456'), 1)

    // A new participant joins: the holder rotates and wraps the new key to all peers.
    await sendEphemeral('u_z_new', 'client_new_123456', peerPublicKey())
    assert.equal(callKeysTo('client_old_123456'), 2)
    assert.equal(callKeysTo('client_new_123456'), 1)

    // A participant leaves: the holder rotates again for the remaining peers.
    await handlers.get('call.signal')({
      call_id: 'call-1',
      sender_user_id: 'u_z_new',
      sender_client_id: 'client_new_123456',
      target_client_id: 'client_self_123456',
      envelope: Buffer.from(JSON.stringify({ signal_type: 'leave', payload: {} })).toString('base64')
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(callKeysTo('client_old_123456'), 3)
    assert.equal(callKeysTo('client_new_123456'), 1)
    await api.end()
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
  }
})

test('call-plugin records remote video media state signals from peers', async () => {
  const handlers = new Map()
  const events = []
  const originalFetch = globalThis.fetch
  setSessionToken('test-session-token')
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    if (href.includes('/users/me/devices')) {
      return { ok: true, status: 200, json: async () => ({ devices: [{ client_id: 'client_self_123456' }] }) }
    }
    if (href.includes('/calls/call-1/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          backend: 'mesh',
          participants: ['u_a_self', 'u_z_peer'],
          participant_clients: [
            { user_id: 'u_a_self', client_ids: ['client_self_123456'] },
            { user_id: 'u_z_peer', client_ids: ['client_peer_123456'] }
          ]
        })
      }
    }
    return { ok: true, status: 200, json: async () => ({ delivered_to: 1 }) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u_a_self' }) },
      turn: { credentials: async () => null },
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      }
    }))
    api.onChange((active) => events.push(active))
    await api.start('room-1', 'voice', { callId: 'call-1' })
    const sendState = (videoEnabled) => handlers.get('call.signal')({
      call_id: 'call-1',
      sender_user_id: 'u_z_peer',
      sender_client_id: 'client_peer_123456',
      target_client_id: 'client_self_123456',
      envelope: Buffer.from(JSON.stringify({
        signal_type: 'media_state',
        payload: { videoEnabled }
      })).toString('base64')
    })
    const before = events.length
    await sendState(false)
    assert.equal(api.active().peerVideoEnabled['u_z_peer:client_peer_123456'], false)
    assert.ok(events.length > before)
    await sendState(true)
    assert.equal(api.active().peerVideoEnabled['u_z_peer:client_peer_123456'], true)
    await api.end()
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
  }
})

test('call-plugin ends the session when the last remote peer sends leave', async () => {
  const handlers = new Map()
  let endCalls = 0
  const originalFetch = globalThis.fetch
  setSessionToken('test-session-token')
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    if (href.includes('/users/me/devices')) {
      return { ok: true, status: 200, json: async () => ({ devices: [{ client_id: 'client_self_123456' }] }) }
    }
    if (href.includes('/calls/call-1/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          backend: 'mesh',
          participants: ['u_a_self', 'u_z_peer'],
          participant_clients: [
            { user_id: 'u_a_self', client_ids: ['client_self_123456'] },
            { user_id: 'u_z_peer', client_ids: ['client_peer_123456'] }
          ]
        })
      }
    }
    if (href.includes('/end')) {
      endCalls += 1
      return { ok: true, status: 200, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => ({ delivered_to: 1 }) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u_a_self' }) },
      turn: { credentials: async () => null },
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      }
    }))
    await api.start('room-1', 'voice', { callId: 'call-1' })
    await handlers.get('call.signal')({
      call_id: 'call-1',
      sender_user_id: 'u_z_peer',
      sender_client_id: 'client_peer_123456',
      target_client_id: 'client_self_123456',
      envelope: Buffer.from(JSON.stringify({ signal_type: 'leave', payload: {} })).toString('base64')
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(endCalls, 1)
    assert.equal(api.active(), null)
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
  }
})

test('call-plugin keeps a group call alive when one of several remote peers leaves', async () => {
  const handlers = new Map()
  const signals = []
  let endCalls = 0
  const originalFetch = globalThis.fetch
  setSessionToken('test-session-token')
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    if (href.includes('/users/me/devices')) {
      return { ok: true, status: 200, json: async () => ({ devices: [{ client_id: 'client_self_123456' }] }) }
    }
    if (href.includes('/calls/call-1/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          backend: 'mesh',
          participants: ['u_a_self', 'u_b_peer', 'u_c_peer'],
          participant_clients: [
            { user_id: 'u_a_self', client_ids: ['client_self_123456'] },
            { user_id: 'u_b_peer', client_ids: ['client_peer_b_123456'] },
            { user_id: 'u_c_peer', client_ids: ['client_peer_c_123456'] }
          ]
        })
      }
    }
    if (href.includes('/signal')) {
      signals.push(JSON.parse(options.body))
      return { ok: true, status: 200, json: async () => ({ delivered_to: 1 }) }
    }
    if (href.includes('/end')) {
      endCalls += 1
      return { ok: true, status: 200, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u_a_self' }) },
      turn: { credentials: async () => null },
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      }
    }))
    await api.start('room-1', 'voice', { callId: 'call-1' })
    // Initial ephemeral keys go to both existing group peers.
    assert.ok(signals.some((s) => s.target_client_id === 'client_peer_b_123456'))
    assert.ok(signals.some((s) => s.target_client_id === 'client_peer_c_123456'))

    const sendLeave = (userId, clientId) => handlers.get('call.signal')({
      call_id: 'call-1',
      sender_user_id: userId,
      sender_client_id: clientId,
      target_client_id: 'client_self_123456',
      envelope: Buffer.from(JSON.stringify({ signal_type: 'leave', payload: {} })).toString('base64')
    })

    await sendLeave('u_b_peer', 'client_peer_b_123456')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(endCalls, 0)
    assert.equal(api.active().participants.includes('u_b_peer'), false)
    assert.equal(api.active().participants.includes('u_c_peer'), true)

    await sendLeave('u_c_peer', 'client_peer_c_123456')
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(endCalls, 1)
    assert.equal(api.active(), null)
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
  }
})

test('session-plugin sendSignal signs with Ed25519 and verifySignal/decodeVerifiedSignal verifies', async () => {
  const api = (await sessionPlugin.client.context(testContext({})))(testContext({}))
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))

  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const env = await api.sendSignal('room-1', 'sess-1', { type: 'offer', sdp: 'abc' }, keys.privateKey)
    assert.equal(calls[0].url, '/api/v1/rooms/room-1/sessions/sess-1/signal')
    assert.equal(await api.verifySignal(env, rawPub), true)
    assert.deepEqual(await api.decodeVerifiedSignal(env, rawPub), { type: 'offer', sdp: 'abc' })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('call plugin surfaces incoming calls from call.started events', async () => {
  const handlers = new Map()
  const api = (await callPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    socket: {
      on: (event, handler) => {
        handlers.set(event, handler)
        return () => {}
      }
    }
  }))

  handlers.get('call.started')({ call_id: 'c1', room_id: 'r1', initiator_id: 'u2', mode: 'video' })
  assert.equal(api.incoming()?.callId, 'c1')
  assert.equal(api.incoming()?.roomId, 'r1')
  assert.equal(api.incoming()?.mode, 'video')

  // Own calls are ignored.
  handlers.get('call.started')({ call_id: 'c2', room_id: 'r1', initiator_id: 'u1' })
  assert.equal(api.incoming()?.callId, 'c1')

  const declined = api.declineIncoming()
  assert.equal(declined.callId, 'c1')
  assert.equal(api.incoming(), null)
  assert.equal(api.history()[0].status, 'declined')
})

test('call plugin reads current session/client id after startup and skips TURN for LiveKit', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  const calls = []
  const handlers = new Map()
  let session = null
  globalThis.localStorage = {
    getItem: (key) => (key === 'atoll_client_id' ? 'current-client-id' : null),
    setItem: () => {}
  }
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options })
    return { ok: true, status: 200, json: async () => ({ call_id: 'c1' }) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => session },
      socket: {
        on: (event, handler) => {
          handlers.set(event, handler)
          return () => {}
        }
      },
      capabilities: { get: async () => ({ call_backend: 'livekit' }) },
      turn: { credentials: async () => { throw new Error('TURN should be skipped for LiveKit') } }
    }))
    session = { user_id: 'u1', displayName: 'Alice' }

    handlers.get('call.started')({ call_id: 'own-call', room_id: 'r1', initiator_id: 'u1' })
    assert.equal(api.incoming(), null)

    await api.start('r1', 'voice', { callId: 'call-livekit' })
    const join = calls.find((c) => c.url.includes('/calls/call-livekit/join'))
    assert.ok(join, 'join request sent')
    const body = JSON.parse(join.options.body)
    assert.equal(body.client_id, 'current-client-id')
    assert.deepEqual(body.ice_servers, [])
    await api.end()
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage ?? defaultLocalStorage
  }
})

test('call plugin resolves cached room and locally learned caller names for incoming calls without unlocking the vault', async () => {
  const handlers = new Map()
  let cachedName = null
  let metadataReads = 0
  let refreshes = 0
  let nicknames = [{ user_id: 'u2', nickname: 'Bobby' }]
  let peerNames = { u2: 'Bob' }
  const api = (await callPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    i18n: { t: () => '' },
    chat: {
      cachedRoomName: async () => cachedName,
      roomMetadata: async () => {
        metadataReads += 1
        return { name: 'Decrypted' }
      },
      refreshRoomMetadata: async () => {
        refreshes += 1
        return { name: 'Refreshed' }
      },
      listNicknames: async () => nicknames,
      listPeerNames: async () => peerNames
    },
    socket: {
      on: (event, handler) => {
        handlers.set(event, handler)
        return () => {}
      }
    }
  }))

  handlers.get('call.started')({ call_id: 'c1', room_id: 'r1', initiator_id: 'u2', mode: 'voice' })
  assert.equal(api.incoming()?.callerName, '@u2')
  assert.equal(api.incoming()?.roomName, 'Room')
  assert.notEqual(api.incoming()?.roomName, 'r1')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(api.incoming()?.roomName, 'Room')
  assert.equal(api.incoming()?.callerName, 'Bobby')
  assert.equal(metadataReads, 0)
  assert.equal(refreshes, 0)
  api.declineIncoming()

  cachedName = 'Phone Renamed'
  nicknames = []
  peerNames = {}
  handlers.get('call.started')({ call_id: 'c2', room_id: 'r1', initiator_id: 'u_abcdef123456' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(api.incoming()?.roomName, 'Phone Renamed')
  assert.equal(api.incoming()?.callerName, '@123456')
  assert.equal(metadataReads, 0)
  assert.equal(refreshes, 0)
  api.declineIncoming()

  // An unsynced room without a cached name uses a generic label, never the
  // raw room id, and still does not unlock the vault or fetch metadata.
  cachedName = null
  handlers.get('call.started')({ call_id: 'c3', room_id: 'r1', initiator_id: 'u_abcdef123456' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(api.incoming()?.roomName, 'Room')
  assert.notEqual(api.incoming()?.roomName, 'r1')
  assert.equal(metadataReads, 0)
  assert.equal(refreshes, 0)
  api.declineIncoming()

  // Declining before async name lookup finishes still backfills the history row.
  cachedName = 'Phone Renamed'
  nicknames = []
  peerNames = { u2: 'Bob' }
  handlers.get('call.started')({ call_id: 'c4', room_id: 'r1', initiator_id: 'u2' })
  const declined = api.declineIncoming()
  assert.equal(declined.callId, 'c4')
  assert.equal(api.history().find((entry) => entry.callId === 'c4')?.roomName, 'Room')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const declinedRow = api.history().find((entry) => entry.callId === 'c4')
  assert.equal(declinedRow?.roomName, 'Phone Renamed')
  assert.equal(declinedRow?.callerName, 'Bob')
  assert.equal(declinedRow?.status, 'declined')
})

test('call-plugin resolves decrypted room names for server call history', async () => {
  const originalFetch = globalThis.fetch
  let refreshes = 0
  setSessionToken('test-session-token')
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/v1/rooms/room-1/calls')) {
      return {
        ok: true,
        status: 200,
        json: async () => [{
          call_id: 'c1',
          room_id: 'room-1',
          initiator_id: 'u2',
          started_at: '2026-12-24T10:00:00Z',
          ended_at: '2026-12-24T10:01:00Z',
          mode: 'video',
          active: false
        }]
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      i18n: { t: () => '' },
      storage: {
        openSqlite: async () => ({
          meta: { get: async () => null, set: async () => {} },
          repos: {
            rooms: {
              get: async (roomId) => (roomId === 'room-1' ? { room_id: 'room-1', name: null } : null)
            }
          }
        })
      },
      chat: {
        cachedRoomName: async () => null,
        roomMetadata: async () => null,
        refreshRoomMetadata: async () => {
          refreshes += 1
          return { name: 'Phone Renamed' }
        }
      },
      socket: { on: () => () => {} }
    }))
    const entries = await api.loadServerHistory('room-1')
    assert.equal(refreshes, 1)
    assert.equal(entries[0].roomName, 'Phone Renamed')
    assert.equal(api.history()[0].roomName, 'Phone Renamed')
    assert.equal(api.history()[0].mode, 'video')
    assert.equal(api.history()[0].status, 'ended')
    assert.equal(api.history()[0].durationSec, 60)
  } finally {
    globalThis.fetch = originalFetch
    clearSessionToken()
  }
})

test('call plugin settles incoming calls from call.started events', async () => {
  const handlers = new Map()
  const api = (await callPlugin.client.context(testContext({})))(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    socket: {
      on: (event, handler) => {
        handlers.set(event, handler)
        return () => {}
      }
    }
  }))

  handlers.get('call.started')({ call_id: 'c1', room_id: 'r1', initiator_id: 'u2' })
  assert.equal(api.incoming()?.callId, 'c1')

  handlers.get('call.ended')({ call_id: 'c1', room_id: 'r1', duration_seconds: 12 })
  assert.equal(api.incoming(), null)

  // An unrelated ended call changes nothing.
  handlers.get('call.started')({ call_id: 'c2', room_id: 'r1', initiator_id: 'u2' })
  handlers.get('call.ended')({ call_id: 'c3', room_id: 'r1' })
  assert.equal(api.incoming()?.callId, 'c2')
})

test('call plugin honours the default call mode and ringtone preferences', async () => {
  let audioContexts = 0
  const previousAudioContext = globalThis.AudioContext
  globalThis.AudioContext = class {
    constructor() { audioContexts += 1 }
    createGain() { return { gain: { value: 0 }, connect() {} } }
    createOscillator() { return { frequency: { value: 0 }, connect() {}, start() {}, stop() {} } }
    get currentTime() { return 0 }
    close() {}
  }
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      preferences: {
        get: (key) => ({
          'app:defaultCallMode': 'video',
          'app:ringtoneEnabled': false
        })[key]
      },
      socket: { on: () => () => {} }
    }))

    assert.equal(api.preCallDraft().mode, 'video')
    api.receiveIncoming({ callId: 'c1', roomId: 'r1' })
    assert.equal(audioContexts, 0)
    api.declineIncoming()
  } finally {
    if (previousAudioContext === undefined) delete globalThis.AudioContext
    else globalThis.AudioContext = previousAudioContext
  }
})

test('acquireNextVideoTrack cycles cameras and peerManager.switchCamera swaps the local track', async () => {
  const oldTrack = { kind: 'video', stopped: false, stop() { this.stopped = true }, getSettings: () => ({ deviceId: 'cam-a' }) }
  const newTrack = { kind: 'video', stopped: false, stop() { this.stopped = true }, getSettings: () => ({ deviceId: 'cam-b' }) }
  const tracks = [oldTrack]
  const localStream = {
    getTracks: () => [...tracks],
    getVideoTracks: () => [...tracks],
    removeTrack: (track) => { const i = tracks.indexOf(track); if (i >= 0) tracks.splice(i, 1) },
    addTrack: (track) => { tracks.push(track) }
  }
  const mediaDevices = {
    enumerateDevices: async () => [
      { kind: 'videoinput', deviceId: 'cam-a' },
      { kind: 'videoinput', deviceId: 'cam-b' }
    ],
    getUserMedia: async (constraints) => {
      assert.equal(constraints.video.deviceId.exact, 'cam-b')
      return { getTracks: () => [newTrack], getVideoTracks: () => [newTrack] }
    }
  }
  const next = await acquireNextVideoTrack({ localStream, mediaDevices })
  assert.equal(next, newTrack)
  const manager = createPeerManager({ localStream })
  const switched = await manager.switchCamera({ mediaDevices })
  assert.equal(switched, true)
  assert.equal(manager.getLocalStream().getVideoTracks()[0], newTrack)
  assert.equal(oldTrack.stopped, true)
})

test('acquireNextVideoTrack rejects placeholder tracks and tries the next camera', async () => {
  const oldTrack = { kind: 'video', stopped: false, stop() { this.stopped = true }, getSettings: () => ({ deviceId: 'cam-a', width: 480, height: 640 }) }
  const badTrack = { kind: 'video', stopped: false, stop() { this.stopped = true }, getSettings: () => ({ deviceId: 'cam-b', width: 2, height: 2 }) }
  const goodTrack = { kind: 'video', stopped: false, stop() { this.stopped = true }, getSettings: () => ({ deviceId: 'cam-c', width: 640, height: 480 }) }
  const localStream = { getVideoTracks: () => [oldTrack], getTracks: () => [oldTrack] }
  const tried = []
  const mediaDevices = {
    enumerateDevices: async () => [
      { kind: 'videoinput', deviceId: 'cam-a' },
      { kind: 'videoinput', deviceId: 'cam-b' },
      { kind: 'videoinput', deviceId: 'cam-c' }
    ],
    getUserMedia: async (constraints) => {
      tried.push(constraints.video.deviceId.exact)
      const track = constraints.video.deviceId.exact === 'cam-b' ? badTrack : goodTrack
      return { getTracks: () => [track], getVideoTracks: () => [track] }
    }
  }
  const next = await acquireNextVideoTrack({ localStream, mediaDevices })
  assert.equal(next, goodTrack)
  assert.deepEqual(tried, ['cam-b', 'cam-c'])
  assert.equal(badTrack.stopped, true)
  assert.equal(oldTrack.stopped, false)
})

test('peerManager.switchCamera rolls back when a sender rejects the replacement track', async () => {
  const oldTrack = { kind: 'video', stopped: false, stop() { this.stopped = true }, getSettings: () => ({ deviceId: 'cam-a', width: 480, height: 640 }) }
  const newTrack = { kind: 'video', stopped: false, stop() { this.stopped = true }, getSettings: () => ({ deviceId: 'cam-b', width: 640, height: 480 }) }
  const tracks = [oldTrack]
  const localStream = {
    getTracks: () => [...tracks],
    getVideoTracks: () => [...tracks],
    removeTrack: (track) => { const i = tracks.indexOf(track); if (i >= 0) tracks.splice(i, 1) },
    addTrack: (track) => tracks.push(track)
  }
  const replaceCalls = []
  class FakePeerConnection {
    constructor () { this.signalingState = 'stable'; this.connectionState = 'connected' }
    addTrack () {}
    getSenders () {
      return [{
        track: oldTrack,
        async replaceTrack (track) {
          replaceCalls.push(track)
          if (track === newTrack) throw new Error('replace failed')
        }
      }]
    }
    close () {}
  }
  const manager = createPeerManager({ localStream, PeerConnectionCtor: FakePeerConnection })
  await manager.connectPeer('u2:client', { polite: true })
  const mediaDevices = {
    enumerateDevices: async () => [
      { kind: 'videoinput', deviceId: 'cam-a' },
      { kind: 'videoinput', deviceId: 'cam-b' }
    ],
    getUserMedia: async () => ({ getTracks: () => [newTrack], getVideoTracks: () => [newTrack] })
  }
  const switched = await manager.switchCamera({ mediaDevices })
  assert.equal(switched, false)
  assert.equal(manager.getLocalStream().getVideoTracks()[0], oldTrack)
  assert.equal(newTrack.stopped, true)
  assert.equal(oldTrack.stopped, false)
  assert.deepEqual(replaceCalls, [newTrack])
})

test('canSwitchCamera reports multiple inputs or facingMode capability', async () => {
  assert.equal(await canSwitchCamera({
    mediaDevices: { enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'a' }] }
  }), false)
  assert.equal(await canSwitchCamera({
    mediaDevices: { enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'a' }, { kind: 'videoinput', deviceId: 'b' }] }
  }), true)
  const track = { kind: 'video', getCapabilities: () => ({ facingMode: ['user', 'environment'] }) }
  assert.equal(await canSwitchCamera({ localStream: { getVideoTracks: () => [track] } }), true)
})
