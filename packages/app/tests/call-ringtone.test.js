import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import callPlugin from '../src/plugins/call-plugin.js'

const originalLocalStorage = globalThis.localStorage
globalThis.localStorage = {
  getItem: (key) => (key === 'atoll_client_id' ? 'client_self_123456' : null),
  setItem: () => {}
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const makeSocket = () => {
  const handlers = new Map()
  return {
    handlers,
    socket: {
      on: (event, handler) => {
        handlers.set(event, handler)
        return () => handlers.delete(event)
      }
    }
  }
}

const makePreferences = (initial = {}) => {
  const values = { ...initial }
  const subscribers = new Map()
  return {
    values,
    get: (key) => values[key],
    set: (key, value) => {
      values[key] = value
      for (const cb of subscribers.get(key) ?? []) cb(value)
    },
    subscribe: (key, cb) => {
      if (!subscribers.has(key)) subscribers.set(key, new Set())
      subscribers.get(key).add(cb)
      return () => subscribers.get(key)?.delete(cb)
    }
  }
}

const withCapacitor = async (capacitor, fn) => {
  const previous = globalThis.Capacitor
  if (capacitor === undefined) delete globalThis.Capacitor
  else globalThis.Capacitor = capacitor
  try {
    await fn()
  } finally {
    if (previous === undefined) delete globalThis.Capacitor
    else globalThis.Capacitor = previous
  }
}

const withAudio = async (AudioCtor, fn) => {
  const previous = globalThis.Audio
  if (AudioCtor === undefined) delete globalThis.Audio
  else globalThis.Audio = AudioCtor
  try {
    await fn()
  } finally {
    if (previous === undefined) delete globalThis.Audio
    else globalThis.Audio = previous
  }
}

const createApi = async (instanceContext) => {
  const factory = await callPlugin.client.context(testContext({}))
  return factory(testContext({
    auth: { session: () => ({ user_id: 'u1' }) },
    ...instanceContext
  }))
}

test('Android incoming ringtone uses the native bridge and stops when the caller cancels', async () => {
  const events = []
  let alertPrefs = null
  const nativePlugin = {
    configure: async () => {},
    setAlertPreferences: async (prefs) => { alertPrefs = prefs },
    startIncomingRingtone: async (opts) => { events.push(['start', opts]) },
    stopIncomingRingtone: async () => { events.push(['stop']) }
  }
  await withCapacitor({ getPlatform: () => 'android', Plugins: { CallUI: nativePlugin } }, async () => {
    const { socket, handlers } = makeSocket()
    const preferences = makePreferences({
      'app:ringtoneEnabled': true,
      'app:ringtoneSound': 'default',
      'app:notificationSound': true,
      'app:notificationVibration': true
    })
    const api = await createApi({ preferences, socket })
    await tick()
    assert.equal(alertPrefs?.ringtoneSound, 'default')

    handlers.get('call.started')({ call_id: 'c1', room_id: 'r1', initiator_id: 'u2' })
    await tick()
    assert.deepEqual(events.filter(([type]) => type === 'start').at(-1), [
      'start',
      { sound: 'default', preview: false }
    ])
    assert.equal(api.incoming()?.callId, 'c1')

    const stopsBefore = events.filter(([type]) => type === 'stop').length
    handlers.get('call.ended')({ call_id: 'c1', room_id: 'r1' })
    await tick()
    assert.equal(api.incoming(), null)
    assert.ok(events.filter(([type]) => type === 'stop').length > stopsBefore)
  })
})

test('ringtone preview asks the native bridge for a one-shot non-vibrating preview', async () => {
  const events = []
  const nativePlugin = {
    configure: async () => {},
    setAlertPreferences: async () => {},
    startIncomingRingtone: async (opts) => { events.push(['start', opts]) },
    stopIncomingRingtone: async () => { events.push(['stop']) }
  }
  await withCapacitor({ getPlatform: () => 'android', Plugins: { CallUI: nativePlugin } }, async () => {
    const { socket } = makeSocket()
    const preferences = makePreferences({
      'app:ringtoneEnabled': false,
      'app:ringtoneSound': 'default',
      'app:notificationSound': true,
      'app:notificationVibration': true
    })
    const api = await createApi({ preferences, socket })
    assert.equal(await api.previewRingtone('default'), true)
    assert.deepEqual(events.filter(([type]) => type === 'start').at(-1), [
      'start',
      { sound: 'default', preview: true }
    ])
    api.stopRingtonePreview()
    await tick()
    assert.ok(events.some(([type]) => type === 'stop'))
  })
})

test('native playback failure falls back to the bundled WAV default for system default', async () => {
  const played = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.paused = true
      played.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
    addEventListener() {}
  }
  const nativePlugin = {
    configure: async () => {},
    setAlertPreferences: async () => {},
    startIncomingRingtone: async () => { throw new Error('native unavailable') },
    stopIncomingRingtone: async () => {}
  }
  await withAudio(FakeAudio, async () => {
    await withCapacitor({ getPlatform: () => 'android', Plugins: { CallUI: nativePlugin } }, async () => {
      const { socket, handlers } = makeSocket()
      const preferences = makePreferences({
        'app:ringtoneEnabled': true,
        'app:ringtoneSound': 'system',
        'app:notificationSound': true,
        'app:notificationVibration': true
      })
      const api = await createApi({ preferences, socket })
      handlers.get('call.started')({ call_id: 'c1', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      await tick()
      assert.equal(played.at(-1)?.src, '/sounds/ringtone-default.wav')
      assert.equal(played.at(-1)?.loop, true)
      api.declineIncoming()
      await tick()
      assert.equal(played.at(-1)?.paused, true)
    })
  })
})

test('web fallback plays the selected built-in tone and respects the ringtone switch', async () => {
  const played = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.paused = true
      played.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
    addEventListener() {}
  }
  await withAudio(FakeAudio, async () => {
    await withCapacitor(undefined, async () => {
      const { socket, handlers } = makeSocket()
      const preferences = makePreferences({
        'app:ringtoneEnabled': true,
        'app:ringtoneSound': 'default',
        'app:notificationSound': true,
        'app:notificationVibration': true
      })
      const api = await createApi({ preferences, socket })
      handlers.get('call.started')({ call_id: 'c1', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      await tick()
      assert.equal(played.at(-1)?.src, '/sounds/ringtone-default.wav')
      assert.equal(played.at(-1)?.loop, true)
      const count = played.length
      handlers.get('call.ended')({ call_id: 'c1', room_id: 'r1' })
      await tick()
      assert.equal(played.at(-1)?.paused, true)

      // With the ringtone switch off, a new incoming call stays silent.
      preferences.set('app:ringtoneEnabled', false)
      handlers.get('call.started')({ call_id: 'c2', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      await tick()
      assert.equal(played.length, count)
      api.declineIncoming()
    })
  })
})

test('incoming call events are ignored while a call is active and start stops a stale ringtone', async () => {
  const events = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) })
  try {
    await withCapacitor({
      getPlatform: () => 'android',
      Plugins: {
        CallUI: {
          configure: async () => {},
          setAlertPreferences: async () => {},
          startIncomingRingtone: async (opts) => { events.push(['start', opts]) },
          stopIncomingRingtone: async () => { events.push(['stop']) }
        }
      }
    }, async () => {
      const { socket, handlers } = makeSocket()
      const preferences = makePreferences({
        'app:ringtoneEnabled': true,
        'app:ringtoneSound': 'default',
        'app:notificationSound': true,
        'app:notificationVibration': true
      })
      const api = await createApi({ preferences, socket })
      handlers.get('call.started')({ call_id: 'ringing', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      assert.equal(api.incoming()?.callId, 'ringing')

      // Starting a real call tears down any stale ringtone.
      const startsBefore = events.filter(([type]) => type === 'start').length
      await api.start('r1', 'voice', { callId: 'active' })
      assert.ok(events.filter(([type]) => type === 'stop').length > 0)
      assert.equal(events.filter(([type]) => type === 'start').length, startsBefore)
      assert.equal(api.incoming(), null)
      assert.equal(api.active()?.callId, 'active')

      // A different incoming call during the active call is ignored.
      handlers.get('call.started')({ call_id: 'second', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      assert.equal(api.incoming(), null)
      assert.equal(events.filter(([type]) => type === 'start').length, startsBefore)
      await api.end()
    })
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
  }
})

test('pending native ringtone start is stopped when the call is cancelled multiple times', async () => {
  const events = []
  let resolveStart
  const nativePlugin = {
    configure: async () => {},
    setAlertPreferences: async () => {},
    startIncomingRingtone: () => new Promise((resolve) => { resolveStart = resolve }),
    stopIncomingRingtone: async () => { events.push('stop') }
  }
  await withCapacitor({ getPlatform: () => 'android', Plugins: { CallUI: nativePlugin } }, async () => {
    const { socket, handlers } = makeSocket()
    const preferences = makePreferences({
      'app:ringtoneEnabled': true,
      'app:ringtoneSound': 'default',
      'app:notificationSound': true,
      'app:notificationVibration': true
    })
    const api = await createApi({ preferences, socket })
    handlers.get('call.started')({ call_id: 'c-race', room_id: 'r1', initiator_id: 'u2' })
    await tick()
    const stopsBefore = events.length
    handlers.get('call.ended')({ call_id: 'c-race', room_id: 'r1' })
    await tick()
    // Simulate several late transitions while native start was still pending.
    handlers.get('call.started')({ call_id: 'c-race-2', room_id: 'r1', initiator_id: 'u2' })
    handlers.get('call.ended')({ call_id: 'c-race-2', room_id: 'r1' })
    await tick()
    resolveStart?.({ handled: true })
    await tick()
    await tick()
    assert.ok(events.length > stopsBefore)
  })
})

test('end clears the active call synchronously before /end finishes', async () => {
  const originalFetch = globalThis.fetch
  let resolveEnd
  const endGate = new Promise((resolve) => { resolveEnd = resolve })
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href.includes('/calls/') && href.includes('/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          backend: 'mesh',
          participants: ['u1'],
          participant_clients: [{ user_id: 'u1', client_ids: ['client_self_123456'] }]
        })
      }
    }
    if (href.includes('/end')) return endGate
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const { socket } = makeSocket()
    const api = await createApi({ socket })
    await api.start('r1', 'voice', { callId: 'slow-end' })
    assert.equal(api.active()?.callId, 'slow-end')
    const ending = api.end()
    // Must be torn down before the network response arrives.
    assert.equal(api.active(), null)
    resolveEnd({ ok: true, status: 200, json: async () => ({}) })
    await ending
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('ringtone started by the socket API instance stops when another API instance accepts', async () => {
  const played = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.paused = true
      played.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
    addEventListener() {}
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes('/join')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          backend: 'mesh',
          participants: ['u1'],
          participant_clients: [{ user_id: 'u1', client_ids: ['client_self_123456'] }]
        })
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    await withAudio(FakeAudio, async () => {
      await withCapacitor(undefined, async () => {
        const factory = await callPlugin.client.context(testContext({}))
        const preferences = makePreferences({
          'app:ringtoneEnabled': true,
          'app:ringtoneSound': 'default',
          'app:notificationSound': true,
          'app:notificationVibration': true
        })
        const auth = { session: () => ({ user_id: 'u1' }) }
        const socketState = makeSocket()
        const socketApi = factory(testContext({ auth, preferences, socket: socketState.socket }))
        const uiApi = factory(testContext({ auth, preferences, socket: makeSocket().socket }))
        await tick()

        socketState.handlers.get('call.started')({ call_id: 'shared-ring', room_id: 'r1', initiator_id: 'u2' })
        await tick()
        await tick()
        assert.equal(uiApi.incoming()?.callId, 'shared-ring')
        const ring = played.at(-1)
        assert.equal(ring?.src, '/sounds/ringtone-default.wav')
        assert.equal(ring?.paused, false)

        // The UI API instance must stop the media owned by the socket API instance,
        // synchronously before the call join finishes.
        const accepting = uiApi.acceptIncoming()
        assert.equal(ring?.paused, true)
        const started = await accepting
        assert.equal(started?.callId, 'shared-ring')
        assert.equal(ring?.paused, true)
        await uiApi.end()
      })
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('remote call.ended stops a shared web ringtone even when a new API instance observes it', async () => {
  const played = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.paused = true
      played.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
    addEventListener() {}
  }
  await withAudio(FakeAudio, async () => {
    await withCapacitor(undefined, async () => {
      const factory = await callPlugin.client.context(testContext({}))
      const preferences = makePreferences({
        'app:ringtoneEnabled': true,
        'app:ringtoneSound': 'default',
        'app:notificationSound': true,
        'app:notificationVibration': true
      })
      const auth = { session: () => ({ user_id: 'u1' }) }
      const socketState = makeSocket()
      factory(testContext({ auth, preferences, socket: socketState.socket }))
      const uiApi = factory(testContext({ auth, preferences, socket: makeSocket().socket }))
      await tick()
      socketState.handlers.get('call.started')({ call_id: 'ended-ring', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      await tick()
      const ring = played.at(-1)
      assert.equal(ring?.paused, false)
      socketState.handlers.get('call.ended')({ call_id: 'ended-ring', room_id: 'r1' })
      await tick()
      assert.equal(ring?.paused, true)
      assert.equal(uiApi.incoming(), null)
    })
  })
})

test('call.answered for the same user stops ringing on their other device', async () => {
  const played = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.paused = true
      played.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
    addEventListener() {}
  }
  await withAudio(FakeAudio, async () => {
    await withCapacitor(undefined, async () => {
      const { socket, handlers } = makeSocket()
      const preferences = makePreferences({
        'app:ringtoneEnabled': true,
        'app:ringtoneSound': 'default'
      })
      const api = await createApi({ preferences, socket })
      handlers.get('call.started')({ call_id: 'c-answered', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      await tick()
      const ring = played.at(-1)
      assert.equal(api.incoming()?.callId, 'c-answered')
      assert.equal(ring?.paused, false)

      handlers.get('call.answered')({
        call_id: 'c-answered',
        room_id: 'r1',
        answered_by: 'u1',
        client_id: 'other-device'
      })
      await tick()
      assert.equal(api.incoming(), null)
      assert.equal(ring?.paused, true)
    })
  })
})

test('call.answered by another user leaves this group invitee ringing', async () => {
  const played = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.paused = true
      played.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
    addEventListener() {}
  }
  await withAudio(FakeAudio, async () => {
    await withCapacitor(undefined, async () => {
      const { socket, handlers } = makeSocket()
      const preferences = makePreferences({
        'app:ringtoneEnabled': true,
        'app:ringtoneSound': 'default'
      })
      const api = await createApi({ preferences, socket })
      handlers.get('call.started')({ call_id: 'c-group', room_id: 'r1', initiator_id: 'u2' })
      await tick()
      await tick()
      const ring = played.at(-1)
      handlers.get('call.answered')({
        call_id: 'c-group',
        room_id: 'r1',
        answered_by: 'u2',
        client_id: 'peer-device'
      })
      await tick()
      assert.equal(api.incoming()?.callId, 'c-group')
      assert.equal(ring?.paused, false)
      handlers.get('call.answered')({
        call_id: 'unrelated',
        room_id: 'r1',
        answered_by: 'u1',
        client_id: 'other-device'
      })
      await tick()
      assert.equal(api.incoming()?.callId, 'c-group')
      api.declineIncoming()
    })
  })
})

test('native answered/cancel actions and queued background dismissals clear incoming state', async () => {
  const events = []
  let listener = null
  let pendingDismissals = []
  let resumeCallback = null
  const nativePlugin = {
    configure: async () => {},
    setAlertPreferences: async () => {},
    startIncomingRingtone: async () => ({ handled: true }),
    stopIncomingRingtone: async () => { events.push('stop') },
    dismissIncomingCall: async (opts) => { events.push(['dismiss', opts.callId]) },
    addListener: (_event, callback) => {
      listener = callback
      return { remove: () => {} }
    },
    consumePendingAction: async () => ({}),
    consumePendingCallDismissals: async () => ({ actions: pendingDismissals.splice(0) })
  }
  await withCapacitor({ getPlatform: () => 'android', Plugins: { CallUI: nativePlugin } }, async () => {
    const { socket, handlers } = makeSocket()
    const preferences = makePreferences({ 'app:ringtoneEnabled': true })
    const lifecycle = {
      onResume: (callback) => { resumeCallback = callback; return () => {} },
      onPause: () => () => {}
    }
    const api = await createApi({ preferences, socket, lifecycle })
    await tick()

    handlers.get('call.started')({ call_id: 'native-answered', room_id: 'r1', initiator_id: 'u2' })
    await tick()
    listener({ type: 'call.answered', call_id: 'native-answered', room_id: 'r1' })
    await tick()
    assert.equal(api.incoming(), null)
    assert.ok(events.some((event) => event[0] === 'dismiss' && event[1] === 'native-answered'))

    handlers.get('call.started')({ call_id: 'native-resumed', room_id: 'r1', initiator_id: 'u2' })
    await tick()
    assert.equal(api.incoming()?.callId, 'native-resumed')
    pendingDismissals = [{ type: 'call.cancel', call_id: 'native-resumed', room_id: 'r1' }]
    resumeCallback?.()
    await tick()
    await tick()
    assert.equal(api.incoming(), null)
    assert.ok(events.some((event) => event[0] === 'dismiss' && event[1] === 'native-resumed'))
  })
})

test('outgoing calls play a web ringback tone and stop it when the callee answers', async () => {
  const played = []
  class FakeAudio {
    constructor(src) {
      this.src = src
      this.loop = false
      this.paused = true
      played.push(this)
    }
    play() { this.paused = false; return Promise.resolve() }
    pause() { this.paused = true }
    removeAttribute() {}
    load() {}
    addEventListener() {}
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) })
  try {
    await withAudio(FakeAudio, async () => {
      await withCapacitor(undefined, async () => {
        const { socket, handlers } = makeSocket()
        const preferences = makePreferences({
          'app:ringtoneEnabled': true,
          'app:ringtoneSound': 'default',
          'app:notificationSound': true,
          'app:notificationVibration': true
        })
        const api = await createApi({ preferences, socket })
        await api.start('r1', 'voice', { callId: 'out-1' })
        await tick()
        await tick()
        const ringback = played.at(-1)
        assert.equal(ringback?.src, '/sounds/ringtone-ringback.wav')
        assert.equal(ringback?.loop, true)
        assert.equal(ringback?.paused, false)

        handlers.get('call.answered')({ call_id: 'out-1', answered_by: 'u2' })
        await tick()
        assert.equal(ringback?.paused, true)
        await api.end()
      })
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('outgoing calls use the native ringback bridge and stop it on end', async () => {
  const events = []
  const nativePlugin = {
    configure: async () => {},
    setAlertPreferences: async () => {},
    startOutgoingRingtone: async () => { events.push('start'); return { handled: true } },
    stopOutgoingRingtone: async () => { events.push('stop') }
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) })
  try {
    await withCapacitor({ getPlatform: () => 'android', Plugins: { CallUI: nativePlugin } }, async () => {
      const { socket } = makeSocket()
      const preferences = makePreferences({
        'app:ringtoneEnabled': true,
        'app:ringtoneSound': 'default',
        'app:notificationSound': true,
        'app:notificationVibration': true
      })
      const api = await createApi({ preferences, socket })
      await api.start('r1', 'voice', { callId: 'out-native' })
      await tick()
      await tick()
      assert.ok(events.includes('start'))
      await api.end()
      await tick()
      assert.ok(events.includes('stop'))
      assert.equal(events.filter((type) => type === 'stop').length >= 1, true)
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})
