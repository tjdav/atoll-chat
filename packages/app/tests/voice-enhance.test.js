import assert from 'node:assert/strict'
import { test } from 'node:test'

import callPlugin from '../src/plugins/call-plugin.js'
import sessionPlugin from '../src/plugins/session-plugin.js'
import voiceEnhancePlugin from '../src/plugins/voice-enhance-plugin.js'
import {
  VOICE_ENHANCE_PRELOAD_MANIFEST_URL,
  acquireEnhancedMedia,
  isVoiceEnhanceSupported,
  microphoneConstraints,
  normalizeVoiceEnhanceScope,
  preloadVoiceEnhanceAssets,
  voiceEnhanceScopeFeatures,
  voiceEnhanceSettingKey,
  voiceEnhanceEchoSettingKey
} from '../src/lib/media/voice-enhance.js'
import { testContext } from './helpers/context.js'

function makeTrack (id, kind = 'audio') {
  return {
    id,
    kind,
    enabled: true,
    stopped: false,
    constraints: [],
    async applyConstraints (constraints) {
      this.constraints.push(constraints)
    },
    stop () { this.stopped = true }
  }
}

function makeStream (tracks) {
  const list = [...tracks]
  return {
    tracks: list,
    getTracks: () => [...list],
    getAudioTracks: () => list.filter((track) => track.kind === 'audio'),
    getVideoTracks: () => list.filter((track) => track.kind === 'video'),
    addTrack: (track) => { list.push(track) },
    removeTrack: (track) => {
      const index = list.indexOf(track)
      if (index >= 0) list.splice(index, 1)
    }
  }
}

function makeNode (features) {
  const listeners = new Map()
  const node = {
    features,
    createdFeatures: features,
    featureHistory: [],
    connected: [],
    disconnected: [],
    destroyed: false,
    lowPerformanceHandler: null,
    connect (destination, outputIndex, inputIndex) {
      this.connected.push({ destination, outputIndex, inputIndex })
    },
    disconnect (destination) {
      this.disconnected.push({ destination })
    },
    addEventListener (type, handler) {
      if (type === 'low_performance') {
        listeners.set(type, handler)
        this.lowPerformanceHandler = handler
      }
    },
    removeEventListener (type) {
      listeners.delete(type)
    },
    async setFeatures (next) {
      this.featureHistory.push(next)
      this.features = next
      return undefined
    },
    destroy () { this.destroyed = true },
    emitLowPerformance () {
      listeners.get('low_performance')?.()
    }
  }
  return node
}

function makeAudioContext () {
  const context = {
    state: 'running',
    sources: [],
    destinations: [],
    destination: { id: 'output' },
    closed: false,
    resumed: 0,
    async resume () {
      this.resumed += 1
      this.state = 'running'
    },
    createMediaStreamSource (stream) {
      const source = {
        stream,
        connected: [],
        disconnected: [],
        connect (destination, outputIndex, inputIndex) {
          this.connected.push({ destination, outputIndex, inputIndex })
        },
        disconnect (destination) {
          this.disconnected.push(destination)
        }
      }
      this.sources.push(source)
      return source
    },
    createMediaStreamDestination () {
      const track = makeTrack('processed-audio', 'audio')
      const stream = makeStream([track])
      const destination = { stream, track }
      this.destinations.push(destination)
      return destination
    },
    async close () {
      this.closed = true
      this.state = 'closed'
    }
  }
  return context
}

function makeSdk ({ node, failCreate = false } = {}) {
  const calls = []
  const sdk = {
    create (audioContext, options) {
      calls.push({ audioContext, options })
      return {
        async createAudioNode (features) {
          if (failCreate) return new Error('gigaedge_load_failed')
          const created = node ?? makeNode(features)
          created.createdFeatures = features
          created.features = features
          return created
        }
      }
    }
  }
  return { sdkModule: { GigaEdgeEnhanceSDK: sdk }, sdkCalls: calls }
}

const SUPPORTED_ENV = {
  AudioContext: function FakeAudioContext () {},
  AudioWorkletNode: function FakeWorkletNode () {},
  Worker: function FakeWorker () {},
  WebAssembly: { instantiate: () => {} }
}

test('voice enhancement scope settings, features, and constraints follow the scope policy', () => {
  assert.equal(normalizeVoiceEnhanceScope(' Calls '), 'calls')
  assert.equal(normalizeVoiceEnhanceScope('bad scope'), 'calls')
  assert.equal(voiceEnhanceSettingKey('recordings'), 'app:voiceEnhance.recordings.noiseCancellation')
  assert.equal(voiceEnhanceEchoSettingKey('recordings'), 'app:voiceEnhance.recordings.echoCancellation')

  assert.deepEqual(voiceEnhanceScopeFeatures('calls', true), {
    normalization: true,
    echoCancellation: true,
    noiseCancellation: 'quality48'
  })
  assert.deepEqual(voiceEnhanceScopeFeatures('sessions', false), {
    normalization: true,
    echoCancellation: true,
    noiseCancellation: false
  })
  assert.deepEqual(voiceEnhanceScopeFeatures('recordings', true), {
    normalization: true,
    echoCancellation: false,
    noiseCancellation: 'quality48'
  })
  assert.deepEqual(voiceEnhanceScopeFeatures('calls', true, false), {
    normalization: true,
    echoCancellation: false,
    noiseCancellation: 'quality48'
  })

  assert.deepEqual(microphoneConstraints({ scope: 'calls', noiseCancellation: true, enhanced: true }), {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false
  })
  assert.deepEqual(microphoneConstraints({ scope: 'calls', noiseCancellation: false, enhanced: false }), {
    echoCancellation: true,
    noiseSuppression: false,
    autoGainControl: true
  })
  assert.deepEqual(microphoneConstraints({ scope: 'recordings', noiseCancellation: true, enhanced: false }), {
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: true
  })
  assert.deepEqual(microphoneConstraints({ scope: 'calls', noiseCancellation: true, echoCancellation: false, enhanced: false }), {
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: true
  })
  assert.equal(isVoiceEnhanceSupported(SUPPORTED_ENV), true)
  assert.equal(isVoiceEnhanceSupported({}), false)
})

test('acquireEnhancedMedia uses browser constraints when GigaEdge is unsupported', async () => {
  const audio = makeTrack('mic-audio')
  const video = makeTrack('mic-video', 'video')
  const stream = makeStream([audio, video])
  const gumCalls = []
  const mediaDevices = {
    getUserMedia: async (constraints) => {
      gumCalls.push(constraints)
      return stream
    }
  }
  const handle = await acquireEnhancedMedia({
    scope: 'calls',
    audio: true,
    video: true,
    mediaDevices,
    env: {},
    noiseCancellation: true,
    audioContext: null
  })
  assert.equal(gumCalls.length, 1)
  assert.deepEqual(gumCalls[0], {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: true
  })
  assert.equal(handle.state, 'fallback')
  assert.equal(handle.stream, stream)
  assert.equal(handle.mediaState, 'live')
  assert.equal(handle.usesAudioContext, false)
  handle.dispose()
  assert.equal(audio.stopped, true)
  assert.equal(video.stopped, true)
})

test('acquireEnhancedMedia wires the GigaEdge graph, AEC references, and live feature toggles', async () => {
  const rawAudio = makeTrack('raw-audio')
  const rawVideo = makeTrack('raw-video', 'video')
  const rawStream = makeStream([rawAudio, rawVideo])
  const gumCalls = []
  const mediaDevices = {
    getUserMedia: async (constraints) => {
      gumCalls.push(constraints)
      return rawStream
    }
  }
  const audioContext = makeAudioContext()
  const node = makeNode()
  const { sdkModule } = makeSdk({ node })
  const remoteAudio = makeTrack('remote-audio')
  const remoteStream = makeStream([remoteAudio])

  const handle = await acquireEnhancedMedia({
    scope: 'calls',
    audio: true,
    video: false,
    mediaDevices,
    env: SUPPORTED_ENV,
    audioContext,
    loadSdk: async () => sdkModule,
    references: [remoteStream],
    noiseCancellation: true
  })

  assert.deepEqual(gumCalls[0], {
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    video: false
  })
  assert.deepEqual(node.createdFeatures, {
    normalization: true,
    echoCancellation: true,
    noiseCancellation: 'quality48'
  })
  assert.equal(handle.state, 'enhanced')
  assert.equal(handle.usesAudioContext, true)
  assert.equal(handle.stream, rawStream)
  assert.equal(rawStream.getAudioTracks()[0].id, 'processed-audio')
  assert.equal(rawStream.getVideoTracks()[0], rawVideo)
  assert.equal(rawAudio.stopped, false)

  const micSource = audioContext.sources[0]
  assert.equal(micSource.connected[0].destination, node)
  assert.equal(micSource.connected[0].inputIndex, 0)
  assert.equal(node.connected[0].destination, audioContext.destinations[0])
  const referenceSource = audioContext.sources[1]
  assert.equal(referenceSource.stream, remoteStream)
  assert.equal(referenceSource.connected[0].destination, node)
  assert.equal(referenceSource.connected[0].inputIndex, 1)

  const referenceStream2 = makeStream([makeTrack('remote-audio-2')])
  handle.setReferences([remoteStream, referenceStream2])
  assert.equal(audioContext.sources.length, 3)
  assert.equal(referenceSource.disconnected.length, 0)
  handle.setReferences([referenceStream2])
  assert.equal(referenceSource.disconnected.length, 1)
  assert.equal(audioContext.sources[2].disconnected.length, 0)

  await handle.setNoiseCancellation(false)
  assert.deepEqual(node.featureHistory.at(-1), {
    normalization: true,
    echoCancellation: true,
    noiseCancellation: false
  })
  await handle.setNoiseCancellation(true)
  assert.deepEqual(node.featureHistory.at(-1), {
    normalization: true,
    echoCancellation: true,
    noiseCancellation: 'quality48'
  })
  await handle.setEchoCancellation(false)
  assert.equal(handle.echoCancellation, false)
  assert.deepEqual(node.featureHistory.at(-1), {
    normalization: true,
    echoCancellation: false,
    noiseCancellation: 'quality48'
  })
  await handle.setEchoCancellation(true)
  assert.equal(handle.echoCancellation, true)
  assert.deepEqual(node.featureHistory.at(-1), {
    normalization: true,
    echoCancellation: true,
    noiseCancellation: 'quality48'
  })

  handle.dispose()
  assert.equal(node.destroyed, true)
  assert.equal(rawAudio.stopped, true)
  assert.equal(rawVideo.stopped, true)
  assert.equal(rawStream.tracks.find((track) => track.id === 'processed-audio').stopped, true)
})

test('low_performance downgrades to fast8 once and then sticks to browser fallback', async () => {
  const rawAudio = makeTrack('raw-audio')
  const rawStream = makeStream([rawAudio])
  const audioContext = makeAudioContext()
  const node = makeNode()
  const { sdkModule } = makeSdk({ node })
  const handle = await acquireEnhancedMedia({
    scope: 'recordings',
    audio: true,
    video: false,
    mediaDevices: { getUserMedia: async () => rawStream },
    env: SUPPORTED_ENV,
    audioContext,
    loadSdk: async () => sdkModule,
    noiseCancellation: true
  })

  node.emitLowPerformance()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(node.featureHistory.at(-1), {
    normalization: true,
    echoCancellation: false,
    noiseCancellation: 'fast8'
  })
  assert.equal(handle.state, 'enhanced')

  node.emitLowPerformance()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(handle.state, 'fallback')
  assert.equal(node.destroyed, true)
  assert.deepEqual(rawAudio.constraints.at(-1), {
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: true
  })
  const source = audioContext.sources[0]
  assert.deepEqual(source.connected.at(-1).destination, audioContext.destinations[0])

  const setFeaturesCount = node.featureHistory.length
  await handle.setNoiseCancellation(false)
  assert.equal(node.featureHistory.length, setFeaturesCount)
  assert.deepEqual(rawAudio.constraints.at(-1), {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: true
  })
  handle.dispose()
})

test('GigaEdge load failure falls back to browser constraints without failing the call', async () => {
  const rawAudio = makeTrack('raw-audio')
  const rawVideo = makeTrack('raw-video', 'video')
  const rawStream = makeStream([rawAudio, rawVideo])
  const audioContext = makeAudioContext()
  const { sdkModule } = makeSdk({ failCreate: true })
  const handle = await acquireEnhancedMedia({
    scope: 'calls',
    audio: true,
    video: true,
    mediaDevices: { getUserMedia: async () => rawStream },
    env: SUPPORTED_ENV,
    audioContext,
    loadSdk: async () => sdkModule,
    logger: null,
    noiseCancellation: true
  })
  assert.equal(handle.state, 'fallback')
  assert.equal(handle.stream, rawStream)
  assert.equal(handle.usesAudioContext, false)
  assert.deepEqual(rawAudio.constraints.at(-1), {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  })
  handle.dispose()
})

test('acquireEnhancedMedia reports denied microphone access', async () => {
  const mediaDevices = {
    getUserMedia: async () => {
      const error = new Error('Permission denied')
      error.name = 'NotAllowedError'
      throw error
    }
  }
  const handle = await acquireEnhancedMedia({
    scope: 'calls',
    mediaDevices,
    env: SUPPORTED_ENV,
    audioContext: makeAudioContext(),
    noiseCancellation: true
  })
  assert.equal(handle.stream, null)
  assert.equal(handle.mediaState, 'denied')
  assert.equal(handle.errorName, 'NotAllowedError')
})

test('voiceEnhance plugin persists per-scope settings and applies them to active handles', async () => {
  const values = new Map()
  const subscribers = new Map()
  const preferences = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value)
      for (const callback of subscribers.get(key) ?? []) callback(value)
      return Promise.resolve()
    },
    subscribe: (key, callback) => {
      if (!subscribers.has(key)) subscribers.set(key, new Set())
      subscribers.get(key).add(callback)
      return () => subscribers.get(key)?.delete(callback)
    }
  }
  const api = (await voiceEnhancePlugin.client.context(testContext({})))(testContext({ preferences }))
  assert.deepEqual(api.scopes(), ['calls', 'sessions', 'recordings'])
  assert.equal(api.isNoiseCancellationEnabled('calls'), true)
  assert.equal(api.isNoiseCancellationEnabled('recordings'), true)
  assert.equal(api.isEchoCancellationEnabled('calls'), true)
  assert.equal(api.isEchoCancellationEnabled('recordings'), true)

  const track = makeTrack('recording-audio')
  const stream = makeStream([track])
  const gumCalls = []
  const mediaDevices = {
    getUserMedia: async (constraints) => {
      gumCalls.push(constraints)
      return stream
    }
  }
  const handle = await api.acquire({ scope: 'recordings', mediaDevices })
  assert.deepEqual(gumCalls[0], {
    audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
    video: false
  })
  assert.equal(handle.state, 'fallback')
  assert.equal(handle.noiseCancellation, true)

  api.setNoiseCancellation('recordings', false)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(values.get('app:voiceEnhance.recordings.noiseCancellation'), false)
  assert.equal(handle.noiseCancellation, false)
  assert.deepEqual(track.constraints.at(-1), {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: true
  })

  api.setNoiseCancellation('recordings', true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(track.constraints.at(-1), {
    echoCancellation: false,
    noiseSuppression: true,
    autoGainControl: true
  })

  handle.dispose()
  assert.equal(track.stopped, true)
  api.setNoiseCancellation('calls', false)
  assert.equal(api.isNoiseCancellationEnabled('calls'), false)
  api.setEchoCancellation('calls', false)
  assert.equal(values.get('app:voiceEnhance.calls.echoCancellation'), false)
  assert.equal(api.isEchoCancellationEnabled('calls'), false)
})

function makeVoiceEnhanceService (scope, stream) {
  const settings = { [scope]: true, [`${scope}Echo`]: true }
  const subscribers = new Map()
  const state = { acquireCalls: [], references: [], disposed: 0, handle: null }
  const service = {
    subscribeEcho (value, callback, signal) {
      const key = `${value}Echo`
      if (!subscribers.has(key)) subscribers.set(key, new Set())
      subscribers.get(key).add(callback)
      return () => subscribers.get(key)?.delete(callback)
    },
    isNoiseCancellationEnabled (value) {
      return settings[value] !== false
    },
    setNoiseCancellation (value, enabled) {
      settings[value] = Boolean(enabled)
      if (state.handle) void state.handle.setNoiseCancellation(settings[value])
      for (const callback of subscribers.get(value) ?? []) callback(settings[value])
      return settings[value]
    },
    isEchoCancellationEnabled (value) {
      return settings[`${value}Echo`] !== false
    },
    setEchoCancellation (value, enabled) {
      settings[`${value}Echo`] = Boolean(enabled)
      if (state.handle) void state.handle.setEchoCancellation(settings[`${value}Echo`])
      for (const callback of subscribers.get(`${value}Echo`) ?? []) callback(settings[`${value}Echo`])
      return settings[`${value}Echo`]
    },
    preload: async () => true,
    prime () {},
    async acquire (options) {
      state.acquireCalls.push(options)
      const handle = {
        stream,
        mediaState: stream ? 'live' : 'no-device',
        error: stream ? null : 'MediaDevices unavailable',
        noiseCancellation: settings[options.scope] !== false,
        echoCancellation: settings[`${options.scope}Echo`] !== false,
        state: 'enhanced',
        usesAudioContext: false,
        async setNoiseCancellation (enabled) { handle.noiseCancellation = Boolean(enabled) },
        async setEchoCancellation (enabled) { handle.echoCancellation = Boolean(enabled) },
        setReferences (refs) { state.references.push(refs) },
        dispose () { state.disposed += 1 }
      }
      state.handle = handle
      return handle
    }
  }
  // Noise and echo subscriptions share one map keyed by preference name.
  service.subscribe = (value, callback) => {
    if (!subscribers.has(value)) subscribers.set(value, new Set())
    subscribers.get(value).add(callback)
    return () => subscribers.get(value)?.delete(callback)
  }
  return { service, state, settings }
}

test('call plugin uses the scoped voice service and persists the in-call noise toggle', async () => {
  const audioTrack = makeTrack('call-audio')
  const stream = makeStream([audioTrack])
  const { service, state, settings } = makeVoiceEnhanceService('calls', stream)
  const api = (await callPlugin.client.context(testContext({})))(testContext({
    voiceEnhance: service,
    auth: { session: () => ({ user_id: 'u1' }) }
  }))

  const started = await api.start('room-voice', 'voice', { callId: 'call-voice' })
  assert.equal(started.noiseCancellation, true)
  assert.equal(started.echoCancellation, true)
  assert.deepEqual(state.acquireCalls[0], {
    scope: 'calls',
    audio: true,
    video: false,
    noiseCancellation: true,
    echoCancellation: true
  })
  assert.equal(api.localStream(), stream)

  assert.equal(api.toggleNoiseCancellation(), false)
  assert.equal(api.active().noiseCancellation, false)
  assert.equal(settings.calls, false)
  assert.equal(state.handle.noiseCancellation, false)

  assert.equal(api.toggleNoiseCancellation(), true)
  assert.equal(api.active().noiseCancellation, true)
  assert.equal(settings.calls, true)

  assert.equal(api.toggleEchoCancellation(), false)
  assert.equal(api.active().echoCancellation, false)
  assert.equal(settings.callsEcho, false)
  assert.equal(state.handle.echoCancellation, false)
  assert.equal(api.setEchoCancellation(true), true)
  assert.equal(api.active().echoCancellation, true)
  assert.equal(settings.callsEcho, true)
  assert.equal(state.handle.echoCancellation, true)

  await api.end()
  assert.equal(state.disposed, 1)
  assert.equal(audioTrack.stopped, true)
})

test('session plugin uses the scoped voice service, syncs references, and disposes on leave', async () => {
  const audioTrack = makeTrack('session-audio')
  const stream = makeStream([audioTrack])
  const { service, state, settings } = makeVoiceEnhanceService('sessions', stream)
  const api = (await sessionPlugin.client.context(testContext({})))(testContext({
    voiceEnhance: service
  }))
  const created = await api.create('room-sessions', { name: 'Voice Sync' })
  await api.join('room-sessions', created.id)
  assert.deepEqual(state.acquireCalls[0], { scope: 'sessions', audio: true, video: false })
  assert.equal(api.joined().noiseCancellation, true)
  assert.ok(Array.isArray(state.references[0]))

  assert.equal(api.toggleNoiseCancellation(), false)
  assert.equal(api.joined().noiseCancellation, false)
  assert.equal(settings.sessions, false)
  assert.equal(state.handle.noiseCancellation, false)

  await api.leave('room-sessions', created.id)
  assert.equal(state.disposed, 1)
  assert.equal(audioTrack.stopped, true)
})

test('preloadVoiceEnhanceAssets caches the manifest and every staged asset', async () => {
  const cacheStore = new Map()
  const fakeCache = {
    async match (url) {
      const response = cacheStore.get(url)
      if (!response) return undefined
      return {
        ok: true,
        async json () { return JSON.parse(await response.clone().text()) },
        async text () { return response.clone().text() }
      }
    },
    async put (url, response) {
      cacheStore.set(url, response)
    }
  }
  const manifestUrl = VOICE_ENHANCE_PRELOAD_MANIFEST_URL
  const assetUrl = '/vendor/gigaedge/v1.0.0/package/dist/index.js'
  const fetched = []
  const fetchImpl = async (url) => {
    fetched.push(url)
    const body = url === manifestUrl ? JSON.stringify({ version: '1.0.0', urls: [assetUrl] }) : 'asset'
    return {
      ok: true,
      clone () {
        return {
          async text () { return body }
        }
      },
      async json () { return JSON.parse(body) },
      body: { async cancel () {} }
    }
  }
  const ok = await preloadVoiceEnhanceAssets({
    fetchImpl,
    cachesImpl: { open: async () => fakeCache },
    manifestUrl
  })
  assert.equal(ok, true)
  assert.deepEqual(fetched, [manifestUrl, assetUrl])
  assert.equal(cacheStore.has(manifestUrl), true)
  assert.equal(cacheStore.has(assetUrl), true)
})
