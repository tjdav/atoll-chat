import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import callPlugin from '../src/plugins/call-plugin.js'
import chatPlugin from '../src/plugins/chat-plugin.js'
import p2pPlugin from '../src/plugins/p2p-plugin.js'
import pushPlugin from '../src/plugins/push-plugin.js'
import sessionPlugin from '../src/plugins/session-plugin.js'
import speechPlugin from '../src/plugins/speech-plugin.js'
import { setSessionToken } from '../src/lib/auth/token-store.js'

const ok = (body = {}) => ({ ok: true, status: 200, json: async () => body })

function stubFetch(responses = []) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return responses.shift() ?? ok()
  }
  return { calls, restore: () => { globalThis.fetch = original } }
}

test('call start uses TURN urls array from the shared credentials plugin', async () => {
  const api = (await callPlugin.client.context(testContext({})))(testContext({
    turn: { credentials: async () => ({ urls: ['stun:1', 'turn:2'], username: 'u', credential: 'c', ttl: 3600 }) }
  }))
  const { calls, restore } = stubFetch([ok({ call_id: 'call-1' })])
  try {
    const call = await api.start('room-1', 'video')
    assert.equal(call.call_id, 'call-1')
    assert.equal(call.userId, 'local')
    assert.match(calls[0].url, /^\/api\/v1\/rooms\/room-1\/calls\/call-[^/]+\/join$/)
    const body = JSON.parse(calls[0].options.body)
    assert.deepEqual(body.ice_servers[0].urls, ['stun:1', 'turn:2'])
    assert.equal(body.mode, 'video')
  } finally {
    restore()
  }
})

test('call start cleans up the server session when LiveKit connection fails', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  const calls = []
  globalThis.localStorage = {
    getItem: (key) => (key === 'atoll_client_id' ? 'client-fail-123456' : null),
    setItem: () => {}
  }
  globalThis.fetch = async (url, options = {}) => {
    const href = String(url)
    calls.push({ href, method: options.method || 'GET' })
    if (href.includes('/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          call_id: 'call-fail',
          backend: 'livekit',
          livekit: { url: 'ws://127.0.0.1:1', token: 'invalid' }
        })
      }
    }
    return ok({})
  }
  setSessionToken('session-token')
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u1' }) }
    }))
    await assert.rejects(() => api.start('room-fail', 'voice', { callId: 'call-fail' }))
    assert.equal(api.active(), null)
    assert.ok(calls.some((call) => call.href.includes('/calls/call-fail/end') && call.method === 'POST'))
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage
  }
})

test('P2P signalling requires a target and listens on p2p.signal', async () => {
  const events = []
  const api = (await p2pPlugin.client.context(testContext({})))(testContext({
    socket: { on: (event, callback) => events.push([event, callback]) }
  }))
  await assert.rejects(api.signal('room-2', { type: 'offer', sdp: 'x' }), /target user and client/)
  api.onSignal((payload) => events.push(payload))
  assert.equal(events[0][0], 'p2p.signal')
})

test('session signals are verified client-side against the KT identity key', async () => {
  const api = (await sessionPlugin.client.context(testContext({})))(testContext({}))
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
  const payload = new TextEncoder().encode('session-signal')
  const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, payload))

  assert.equal(await api.verifySignal({ payload, signature }, publicKey), true)
  signature[0] ^= 0xff
  assert.equal(await api.verifySignal({ payload, signature }, publicKey), false)
})

test('call plugin tracks history, mute/video toggles, and notifies subscribers', async () => {
  const api = (await callPlugin.client.context(testContext({})))(testContext({}))
  const events = []
  const ac = new AbortController()
  api.onChange((active) => events.push(active), ac.signal)

  const started = await api.start('room-9', 'voice')
  assert.equal(api.history().length, 1)
  assert.equal(api.toggleMute(), true)
  assert.equal(api.active().muted, true)
  // No media hardware in this unit environment: enabling video reports failure.
  assert.equal(await api.toggleVideo(), false)
  assert.equal(api.active().videoEnabled, false)

  await api.end()
  assert.equal(api.active(), null)
  assert.equal(api.history()[0].status, 'ended')
  assert.equal(typeof api.history()[0].durationSec, 'number')
  assert.ok(events.length >= 4)
  assert.equal(started.roomId, 'room-9')
  ac.abort()
})

test('call plugin supports speaker/minimize toggles and incoming accept/missed lifecycle', async () => {
  const api = (await callPlugin.client.context(testContext({})))(testContext({}))

  const missed = api.receiveIncoming({ roomId: 'room-1', roomName: 'Design Team', callerName: 'Alice', mode: 'video', roomMemberCount: 4 })
  assert.equal(api.incoming().callId, missed.callId)
  assert.equal(api.incoming().roomMemberCount, 4)
  api.declineIncoming({ reason: 'missed' })
  assert.equal(api.incoming(), null)
  assert.equal(api.history()[0].status, 'missed')
  assert.equal(api.history()[0].direction, 'incoming')

  api.receiveIncoming({ roomId: 'room-2', roomName: 'Ops', callerName: 'Bob', mode: 'voice' })
  const active = await api.acceptIncoming()
  assert.equal(active.roomName, 'Ops')
  assert.equal(active.direction, 'incoming')
  // Speaker is opt-in: calls start on the system/earpiece route.
  assert.equal(active.speakerOn, false)
  assert.equal(api.toggleSpeaker(), true)
  assert.equal(api.active().speakerOn, true)
  assert.equal(api.toggleSpeaker(), false)
  assert.equal(api.active().speakerOn, false)
  assert.equal(api.setMinimized(true), true)
  assert.equal(api.active().minimized, true)
  await api.end()
})

test('call plugin restores the incoming call when accepting fails', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes('/join')) {
      return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
    }
    return ok({})
  }
  setSessionToken('session-token')
  try {
    const api = (await callPlugin.client.context(testContext({})))(testContext({
      auth: { session: () => ({ user_id: 'u1' }) }
    }))
    api.receiveIncoming({ callId: 'call-restore', roomId: 'room-3', roomName: 'Lounge', callerName: 'Alice', mode: 'voice' })
    await assert.rejects(() => api.acceptIncoming())
    assert.equal(api.incoming()?.callId, 'call-restore')
    assert.equal(api.active(), null)
  } finally {
    setSessionToken(null)
    globalThis.fetch = originalFetch
  }
})

test('session plugin creates, lists, joins, toggles media, and leaves persistent hangouts without deleting them', async () => {
  const api = (await sessionPlugin.client.context(testContext({})))(testContext({}))
  const created = await api.create('room-5', { name: 'Design Sync', icon: '🌴', description: 'Weekly chat' })
  assert.equal(created.name, 'Design Sync')
  assert.equal(created.icon, '🌴')
  assert.equal(api.active('room-5').length, 1)
  assert.equal(api.joined(), null)

  const listed = await api.list('room-5')
  assert.equal(listed.length, 1)

  await api.join('room-5', created.id)
  assert.equal(api.joined()?.sessionId, created.id)
  assert.equal(api.joined()?.state, 'connected')
  assert.equal(api.toggleMic(), false)
  assert.equal(api.toggleCamera(), true)
  assert.equal(api.toggleSpeaker(), false)

  // Leaving clears occupancy & roster, but keeps the persistent space in the room
  await api.leave('room-5', created.id)
  assert.equal(api.joined(), null)
  assert.equal(api.active('room-5').length, 1)
  assert.equal(api.active('room-5')[0].participantCount, 0)

  // Explicit remove deletes the persistent space
  await api.remove('room-5', created.id)
  assert.equal(api.active('room-5').length, 0)
})

test('session remove honours server authorization, treats 404 as settled, and keeps failed sessions', async () => {
  const api = (await sessionPlugin.client.context(testContext({})))(testContext({}))
  setSessionToken('session-token')
  const { calls, restore } = stubFetch([
    ok({ id: 's-server', participant_count: 0 }),
    { ok: false, status: 403, json: async () => ({}) },
    ok(),
    ok({ id: 's-gone', participant_count: 0 }),
    { ok: false, status: 404, json: async () => ({}) }
  ])
  try {
    const created = await api.create('room-7', { name: 'Close Me' })
    assert.equal(created.id, 's-server')
    assert.equal(api.active('room-7').length, 1)

    const forbidden = await api.remove('room-7', 's-server')
    assert.deepEqual(forbidden, { ok: false, status: 403 })
    assert.equal(api.active('room-7').length, 1)

    const deleted = await api.remove('room-7', 's-server')
    assert.deepEqual(deleted, { ok: true, status: 200 })
    assert.equal(api.active('room-7').length, 0)

    await api.create('room-7', { name: 'Already Gone' })
    const gone = await api.remove('room-7', 's-gone')
    assert.deepEqual(gone, { ok: true, status: 404 })
    assert.equal(api.active('room-7').length, 0)

    assert.equal(calls.filter((call) => call.options?.method === 'DELETE').length, 3)
  } finally {
    setSessionToken(null)
    restore()
  }
})

test('native push registration posts the device token to the subscriptions endpoint', async () => {
  const previousWindow = globalThis.window
  const previousLocalStorage = globalThis.localStorage
  const store = new Map()
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  }
  const listeners = new Map()
  globalThis.window = {
    Capacitor: {
      getPlatform: () => 'android',
      Plugins: {
        CallUI: {
          pushAvailable: async () => ({ available: true }),
          unifiedPushStatus: async () => ({ available: true, distributor: 'io.heckel.ntfy', distributors: ['io.heckel.ntfy'] }),
          unifiedPushRegistration: async () => null,
          unifiedPushRegister: async () => ({
            endpoint: 'https://ntfy.atoll.chat/up/token-123',
            p256dh: 'key-123',
            auth: 'auth-123',
            distributor: 'io.heckel.ntfy'
          }),
          unifiedPushUnregister: async () => {},
          requestNotificationPermission: async () => ({ granted: true }),
          configure: async () => {},
          getPreviewKey: async () => ({ publicKey: 'preview-key' }),
          addListener: (name, callback) => {
            listeners.set(name, callback)
            return { remove: () => listeners.delete(name) }
          }
        }
      }
    }
  }

  const api = (await pushPlugin.client.context(testContext({})))(testContext({}))
  const { calls, restore } = stubFetch([ok({ id: 'sub-1' })])
  try {
    const row = await api.subscribe()
    assert.equal(row.id, 'sub-1')
    assert.equal(calls[0].url, '/api/v1/users/me/push-subscriptions')
    const body = JSON.parse(calls[0].options.body)
    assert.equal(body.platform, 'unifiedpush')
    assert.equal(body.endpoint, 'https://ntfy.atoll.chat/up/token-123')
    assert.equal(body.p256dh, 'key-123')
    assert.equal(body.auth, 'auth-123')
    assert.equal(api.permission(), 'granted')
    assert.deepEqual(await api.subscription(), {
      endpoint: 'https://ntfy.atoll.chat/up/token-123',
      platform: 'unifiedpush'
    })

    await api.unsubscribe()
    assert.equal(calls[1].url, '/api/v1/users/me/push-subscriptions/sub-1')
    assert.equal(calls[1].options.method, 'DELETE')
    assert.equal(await api.subscription(), null)
  } finally {
    restore()
    globalThis.window = previousWindow
    globalThis.localStorage = previousLocalStorage
  }
})

test('ownership transfer methods post to the room endpoints', async () => {
  const { calls, restore } = stubFetch()
  try {
    const chat = (await chatPlugin.client.context(testContext({})))(testContext({}))
    await chat.initiateOwnershipTransfer('r1', 'u2')
    await chat.acceptOwnershipTransfer('r1')
    await chat.cancelOwnershipTransfer('r1')

    assert.deepEqual(calls.map((call) => call.url), [
      '/api/v1/rooms/r1/transfer-ownership',
      '/api/v1/rooms/r1/transfer-ownership/accept',
      '/api/v1/rooms/r1/transfer-ownership/cancel'
    ])
    assert.deepEqual(JSON.parse(calls[0].options.body), { user_id: 'u2' })
  } finally {
    restore()
  }
})

test('speech plugin speaks and stops through the Web Speech API', async () => {
  const spoken = []
  let cancelled = 0
  const previousSynth = globalThis.speechSynthesis
  const previousUtterance = globalThis.SpeechSynthesisUtterance
  globalThis.speechSynthesis = {
    getVoices: () => [{ name: 'Test voice' }],
    speaking: false,
    speak: (utterance) => spoken.push(utterance),
    cancel: () => { cancelled += 1 }
  }
  globalThis.SpeechSynthesisUtterance = class {
    constructor (text) { this.text = text }
  }
  try {
    const speech = (await speechPlugin.client.context(testContext({})))(testContext({}))
    assert.equal(speech.availability(), 'available')
    assert.equal(speech.voices().length, 1)
    assert.equal(await speech.speak('hello', { rate: 1.2 }), true)
    assert.equal(spoken[0].text, 'hello')
    assert.equal(spoken[0].rate, 1.2)
    speech.stop()
    assert.equal(cancelled, 2, 'cancelled before speaking and on stop')
  } finally {
    if (previousSynth === undefined) delete globalThis.speechSynthesis
    else globalThis.speechSynthesis = previousSynth
    if (previousUtterance === undefined) delete globalThis.SpeechSynthesisUtterance
    else globalThis.SpeechSynthesisUtterance = previousUtterance
  }
})

test('speech plugin routes through the native Capacitor Speech plugin', async () => {
  const previousWindow = globalThis.window
  const previousSynth = globalThis.speechSynthesis
  const previousUtterance = globalThis.SpeechSynthesisUtterance
  const calls = []
  let endListener = null
  const nativePlugin = {
    available: async () => ({ available: true }),
    voices: async () => ({ voices: [{ id: 'voice-1', name: 'System Voice', language: 'en-US', local: true }] }),
    speak: async (args) => {
      calls.push({ type: 'speak', args })
      return { started: true, utteranceId: args.utteranceId }
    },
    stop: async () => {
      calls.push({ type: 'stop' })
      return { stopped: true }
    },
    addListener: async (event, callback) => {
      calls.push({ type: 'listen', event })
      endListener = callback
      return { remove: async () => {} }
    }
  }
  globalThis.window = { Capacitor: { Plugins: { Speech: nativePlugin } } }
  delete globalThis.speechSynthesis
  delete globalThis.SpeechSynthesisUtterance
  try {
    const speech = (await speechPlugin.client.context(testContext({})))(testContext({}))
    assert.equal(speech.availability(), 'unknown')
    assert.equal(await speech.ready(), 'available')
    assert.equal(speech.availability(), 'available')
    assert.deepEqual(speech.voices().map((voice) => voice.name), ['System Voice'])

    const endings = []
    const started = await speech.speak('hello', {
      rate: 1.25,
      pitch: 0.9,
      voice: { id: 'voice-1', name: 'System Voice' },
      lang: 'fr-FR',
      onEnd: (event) => endings.push(event)
    })
    assert.equal(started, true)
    const speakCall = calls.find((call) => call.type === 'speak').args
    assert.equal(speakCall.text, 'hello')
    assert.equal(speakCall.rate, 1.25)
    assert.equal(speakCall.pitch, 0.9)
    assert.equal(speakCall.voice, 'voice-1')
    assert.equal(speakCall.language, 'fr-FR')
    assert.equal(speakCall.cancel, true)
    assert.equal(speech.speaking(), true)

    endListener({ utteranceId: speakCall.utteranceId, cancelled: false })
    assert.equal(endings.length, 1)
    assert.equal(speech.speaking(), false)
    endListener({ utteranceId: 'stale-utterance', cancelled: true })
    assert.equal(endings.length, 1)

    const pending = []
    await speech.speak('second', { onEnd: (event) => pending.push(event) })
    speech.stop()
    assert.equal(pending.length, 1)
    assert.equal(pending[0].cancelled, true)
    assert.ok(calls.some((call) => call.type === 'stop'))

    const voiceEvents = []
    speech.onVoicesChange((voices) => voiceEvents.push(voices.length))
    await speech.refreshVoices()
    assert.deepEqual(voiceEvents, [1])
    assert.equal(calls.filter((call) => call.type === 'listen').length, 1)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    if (previousSynth === undefined) delete globalThis.speechSynthesis
    else globalThis.speechSynthesis = previousSynth
    if (previousUtterance === undefined) delete globalThis.SpeechSynthesisUtterance
    else globalThis.SpeechSynthesisUtterance = previousUtterance
  }
})

test('speech plugin reports unavailable when neither native nor Web Speech exists', async () => {
  const previousWindow = globalThis.window
  const previousSynth = globalThis.speechSynthesis
  const previousUtterance = globalThis.SpeechSynthesisUtterance
  delete globalThis.window
  delete globalThis.speechSynthesis
  delete globalThis.SpeechSynthesisUtterance
  try {
    const speech = (await speechPlugin.client.context(testContext({})))(testContext({}))
    assert.equal(speech.availability(), 'unavailable')
    assert.equal(await speech.ready(), 'unavailable')
    assert.equal(await speech.available(), false)
    assert.equal(await speech.speak('hello'), false)
    assert.deepEqual(speech.voices(), [])
  } finally {
    if (previousWindow !== undefined) globalThis.window = previousWindow
    if (previousSynth !== undefined) globalThis.speechSynthesis = previousSynth
    if (previousUtterance !== undefined) globalThis.SpeechSynthesisUtterance = previousUtterance
  }
})

test('speech plugin reports unavailable when the native engine cannot initialize', async () => {
  const previousWindow = globalThis.window
  const previousSynth = globalThis.speechSynthesis
  const previousUtterance = globalThis.SpeechSynthesisUtterance
  globalThis.window = {
    Capacitor: {
      Plugins: {
        Speech: {
          available: async () => ({ available: false }),
          voices: async () => ({ voices: [] }),
          speak: async () => ({ started: false }),
          stop: async () => ({ stopped: true }),
          addListener: async () => ({ remove: async () => {} })
        }
      }
    }
  }
  delete globalThis.speechSynthesis
  delete globalThis.SpeechSynthesisUtterance
  try {
    const speech = (await speechPlugin.client.context(testContext({})))(testContext({}))
    assert.equal(await speech.ready(), 'unavailable')
    assert.equal(speech.availability(), 'unavailable')
    assert.equal(await speech.speak('hello'), false)
    assert.deepEqual(speech.voices(), [])
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    if (previousSynth === undefined) delete globalThis.speechSynthesis
    else globalThis.speechSynthesis = previousSynth
    if (previousUtterance === undefined) delete globalThis.SpeechSynthesisUtterance
    else globalThis.SpeechSynthesisUtterance = previousUtterance
  }
})
