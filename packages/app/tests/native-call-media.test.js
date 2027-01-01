import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import callPlugin from '../src/plugins/call-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'
import {
  NATIVE_CALL_MEDIA_FLAG,
  NATIVE_GIGAEDGE_FLAG,
  createNativeCallMediaTransport,
  nativeCallMediaAvailable,
  nativeCallMediaEnabled,
  nativeGigaEdgeEnabled
} from '../src/lib/calls/native-call-media.js'

const ok = (body = {}) => ({ ok: true, status: 200, json: async () => body })

test('native call media and GigaEdge are on by default with local kill switches', async () => {
  const storage = new Map()
  const localStorage = { getItem: (key) => storage.get(key) ?? null }
  assert.equal(nativeCallMediaEnabled(localStorage), true)
  assert.equal(nativeGigaEdgeEnabled(localStorage), true)
  storage.set(NATIVE_CALL_MEDIA_FLAG, '0')
  storage.set(NATIVE_GIGAEDGE_FLAG, '0')
  assert.equal(nativeCallMediaEnabled(localStorage), false)
  assert.equal(nativeGigaEdgeEnabled(localStorage), false)
  assert.equal(nativeCallMediaEnabled(null), false)

  assert.equal(await nativeCallMediaAvailable(null), false)
  const start = async () => ({ connected: true })
  assert.equal(await nativeCallMediaAvailable({ start, isAvailable: async () => ({ available: true }) }), true)
  assert.equal(await nativeCallMediaAvailable({ start, isAvailable: async () => ({ available: false }) }), false)
  assert.equal(await nativeCallMediaAvailable({ start, isAvailable: async () => { throw new Error('missing') } }), false)
})

test('native call media transport forwards join, mute, speaker, and teardown to the Android plugin', async () => {
  const calls = []
  const plugin = {
    start: async (opts) => { calls.push(['start', opts]); return { connected: true } },
    setMicrophoneMuted: async (opts) => { calls.push(['muted', opts.muted]) },
    setSpeaker: async (opts) => { calls.push(['speaker', opts.enabled]) },
    setNoiseCancellation: async (opts) => { calls.push(['noise', opts.enabled]) },
    setEchoCancellation: async (opts) => { calls.push(['echo', opts.enabled]) },
    stop: async () => { calls.push(['stop']) },
    getState: async () => ({ connected: true })
  }
  const states = []
  const transport = createNativeCallMediaTransport({
    plugin,
    muted: true,
    speakerOn: true,
    useGigaEdge: true,
    noiseCancellation: false,
    echoCancellation: false,
    onPeerState: (key, state) => states.push([key, state])
  })

  await transport.connect('wss://rtc.example', 'token-1')
  assert.deepEqual(calls[0], ['start', {
    url: 'wss://rtc.example',
    token: 'token-1',
    muted: true,
    speakerOn: true,
    useGigaEdge: true,
    noiseCancellation: false,
    echoCancellation: false
  }])
  assert.equal(transport.native, true)
  assert.deepEqual(transport.getLocalStream(), null)
  assert.deepEqual(transport.getRemoteStreams(), [])
  assert.equal(transport.getPeerStates().self, 'connected')
  assert.equal(transport.setAudioMuted(false), false)
  assert.equal(await transport.setSpeaker(false), false)
  assert.equal(await transport.setNoiseCancellation(true), true)
  assert.equal(await transport.setEchoCancellation(true), true)
  assert.equal(await transport.addLocalTrack({}), false)
  assert.equal(await transport.switchCamera(), false)
  transport.closeAll()
  transport.closeAll()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, [
    ['start', {
      url: 'wss://rtc.example',
      token: 'token-1',
      muted: true,
      speakerOn: true,
      useGigaEdge: true,
      noiseCancellation: false,
      echoCancellation: false
    }],
    ['muted', false],
    ['speaker', false],
    ['noise', true],
    ['echo', true],
    ['stop']
  ])
  assert.deepEqual(states, [['self', 'connected'], ['self', 'disconnected']])
  assert.deepEqual(transport.getPeerStates(), {})

  const unavailable = createNativeCallMediaTransport({ plugin: null })
  await assert.rejects(() => unavailable.connect('wss://rtc.example', 'token'), /native_call_media_unavailable/)
})

test('call plugin routes Android voice calls through NativeCallMedia by default', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  const originalWindow = globalThis.window
  const pluginCalls = []
  const plugin = {
    isAvailable: async () => ({ available: true }),
    start: async (opts) => { pluginCalls.push(['start', opts]); return { connected: true } },
    setMicrophoneMuted: async (opts) => { pluginCalls.push(['muted', opts.muted]) },
    setSpeaker: async (opts) => { pluginCalls.push(['speaker', opts.enabled]) },
    setNoiseCancellation: async (opts) => { pluginCalls.push(['noise', opts.enabled]) },
    setEchoCancellation: async (opts) => { pluginCalls.push(['echo', opts.enabled]) },
    stop: async () => { pluginCalls.push(['stop']) }
  }
  const values = new Map([
    ['atoll_client_id', 'client-native-1234']
  ])
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: (key) => { values.delete(key) }
  }
  globalThis.window = { Capacitor: { Plugins: { NativeCallMedia: plugin } } }
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes('/join')) {
      return ok({
        call_id: 'call-native',
        backend: 'livekit',
        livekit: { url: 'wss://rtc.example', token: 'rtc-token' }
      })
    }
    return ok({})
  }
  let voiceAcquires = 0
  setSessionToken('session-token')
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      voiceEnhance: {
        prime: () => null,
        acquire: async () => {
          voiceAcquires += 1
          throw new Error('WebView voice pipeline should not run for native calls')
        },
        setNoiseCancellation: () => true,
        subscribe: () => () => {}
      }
    }))

    const active = await api.start('room-native', 'voice', { callId: 'call-native' })
    assert.equal(active.backend, 'livekit')
    assert.equal(api.toggleMute(), true)
    assert.equal(api.toggleSpeaker(), true)
    assert.equal(api.toggleNoiseCancellation(), false)
    assert.equal(api.toggleEchoCancellation(), false)
    await api.end()
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(voiceAcquires, 0)
    assert.deepEqual(pluginCalls[0], ['start', {
      url: 'wss://rtc.example',
      token: 'rtc-token',
      muted: false,
      speakerOn: false,
      useGigaEdge: true,
      noiseCancellation: true,
      echoCancellation: true
    }])
    assert.deepEqual(pluginCalls.slice(1), [
      ['speaker', false],
      ['muted', true],
      ['speaker', true],
      ['noise', false],
      ['echo', false],
      ['stop']
    ])
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage
    globalThis.window = originalWindow
  }
})

test('call plugin falls back to the WebView LiveKit path when native connection fails', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  const originalWindow = globalThis.window
  const pluginCalls = []
  const plugin = {
    isAvailable: async () => ({ available: true }),
    start: async () => {
      pluginCalls.push('start')
      throw new Error('native connect failed')
    },
    stop: async () => { pluginCalls.push('stop') }
  }
  const values = new Map([['atoll_client_id', 'client-fallback-1234']])
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: (key) => { values.delete(key) }
  }
  globalThis.window = { Capacitor: { Plugins: { NativeCallMedia: plugin } } }
  const fetchCalls = []
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    fetchCalls.push({ href, method: options.method || 'GET' })
    if (href.includes('/join')) {
      return ok({
        call_id: 'call-fallback',
        backend: 'livekit',
        livekit: { url: 'ws://127.0.0.1:1', token: 'invalid' }
      })
    }
    return ok({})
  }
  let voiceAcquires = 0
  setSessionToken('session-token')
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u1' }) },
      voiceEnhance: {
        prime: () => null,
        isNoiseCancellationEnabled: () => true,
        acquire: async () => {
          voiceAcquires += 1
          return {
            stream: null,
            mediaState: 'no-device',
            error: null,
            noiseCancellation: true,
            usesAudioContext: false,
            setNoiseCancellation: async () => true,
            setReferences: () => {},
            dispose: () => {}
          }
        },
        setNoiseCancellation: () => true,
        subscribe: () => () => {}
      }
    }))

    await assert.rejects(() => api.start('room-fallback', 'voice', { callId: 'call-fallback' }))
    assert.equal(voiceAcquires, 1, 'fallback acquires the WebView voice pipeline')
    assert.deepEqual(pluginCalls, ['start', 'stop'])
    assert.ok(fetchCalls.some((call) => call.href.includes('/calls/call-fallback/end')))
    assert.equal(api.active(), null)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage
    globalThis.window = originalWindow
  }
})
