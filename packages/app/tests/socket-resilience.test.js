import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import socketPlugin from '../src/plugins/socket-plugin.js'
import { clearSessionToken, setSessionToken } from '../src/lib/auth/token-store.js'
import { createSockudoClient } from '../src/lib/realtime/sockudo-client.js'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function fakeSocketClass(instances) {
  return class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 1
      this.listeners = new Map()
      this.sent = []
      instances.push(this)
    }

    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(cb)
    }

    send(data) {
      this.sent.push(JSON.parse(data))
    }

    close() {
      this.readyState = 3
    }

    emit(type, event) {
      for (const cb of this.listeners.get(type) ?? []) cb(event)
    }

    establish(socketId) {
      this.emit('message', {
        data: JSON.stringify({
          event: 'pusher:connection_established',
          data: JSON.stringify({ socket_id: socketId })
        })
      })
    }
  }
}

test('socket reports connected without waiting for private channel authorization', async () => {
  const instances = []
  const auth = deferred()
  const authCalls = []
  const client = createSockudoClient({
    WebSocket: fakeSocketClass(instances),
    fetch: async (url, init) => {
      authCalls.push(JSON.parse(init.body))
      await auth.promise
      return { ok: true, status: 200, json: async () => ({ auth: 'signed' }) }
    }
  })
  const connected = []
  client.on('socket:connected', (payload) => connected.push(payload))
  client.subscribeChannel('private-room-r1')
  client.connect({
    url: 'wss://ws.atoll.test',
    appKey: 'app1',
    authEndpoint: '/ws/auth',
    getToken: () => 'tok'
  })

  instances[0].establish('1.1')
  await flush()

  assert.equal(client.state(), 'connected')
  assert.equal(client.connected(), true)
  assert.equal(client.socketId(), '1.1')
  assert.deepEqual(connected, [{ socketId: '1.1' }])
  assert.equal(authCalls.length, 1)
  assert.equal(instances[0].sent.length, 0)

  auth.resolve()
  await flush()
  await flush()
  assert.equal(instances[0].sent[0].event, 'pusher:subscribe')
  assert.equal(instances[0].sent[0].data.auth, 'signed')
  client.disconnect()
})

test('a slow channel authorization does not block other channel subscriptions', async () => {
  const instances = []
  const slow = deferred()
  const client = createSockudoClient({
    WebSocket: fakeSocketClass(instances),
    fetch: async (_url, init) => {
      const { channel_name: channel } = JSON.parse(init.body)
      if (channel === 'private-room-slow') await slow.promise
      return { ok: true, status: 200, json: async () => ({ auth: channel }) }
    }
  })
  client.subscribeChannel('private-room-slow')
  client.subscribeChannel('private-user-u1')
  client.connect({
    url: 'wss://ws.atoll.test',
    appKey: 'app1',
    authEndpoint: '/ws/auth',
    getToken: () => 'tok'
  })

  instances[0].establish('1.1')
  await flush()
  await flush()
  await flush()

  const subscribed = instances[0].sent.filter((frame) => frame.event === 'pusher:subscribe')
  assert.ok(subscribed.some((frame) => frame.data.channel === 'private-user-u1'))
  assert.ok(!subscribed.some((frame) => frame.data.channel === 'private-room-slow'))

  slow.resolve()
  await flush()
  await flush()
  const afterSlow = instances[0].sent.filter((frame) => frame.event === 'pusher:subscribe')
  assert.ok(afterSlow.some((frame) => frame.data.channel === 'private-room-slow'))
  client.disconnect()
})

test('a stale close from a paused socket does not clobber the resumed connection', async () => {
  const instances = []
  const client = createSockudoClient({
    WebSocket: fakeSocketClass(instances),
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) })
  })
  const reconnects = []
  client.on('socket:reconnect', (payload) => reconnects.push(payload))
  client.connect({ url: 'wss://ws.atoll.test', appKey: 'app1' })
  instances[0].establish('1.1')
  await flush()
  assert.equal(client.state(), 'connected')

  client.pause()
  assert.equal(client.connected(), false)
  client.resume()
  assert.equal(instances.length, 2)
  instances[1].establish('2.2')
  await flush()
  assert.equal(client.state(), 'connected')
  assert.equal(client.socketId(), '2.2')
  assert.deepEqual(reconnects, [{ socketId: '2.2' }])

  // The previous WebSocket's close event can arrive after the replacement is
  // already connected (Android WebView freezes events while backgrounded).
  instances[0].emit('close', {})
  await flush()
  assert.equal(client.connected(), true)
  assert.equal(client.state(), 'connected')
  assert.equal(client.socketId(), '2.2')
  client.disconnect()
})

test('socket channel auth prefers the in-memory session token over secure storage', async () => {
  const instances = []
  const originalWebSocket = globalThis.WebSocket
  const originalFetch = globalThis.fetch
  let secureStorageReads = 0
  const fetchCalls = []
  globalThis.WebSocket = fakeSocketClass(instances)
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init })
    return { ok: true, status: 200, json: async () => ({ auth: 'signed' }) }
  }
  setSessionToken('memory-token')
  try {
    const api = (await socketPlugin.client.context(testContext({})))(testContext({
      capabilities: {
        get: async () => ({
          websocket: {
            url: 'wss://ws.atoll.test',
            app_key: 'app1',
            auth_endpoint: 'https://chat.atoll.test/ws/auth'
          }
        })
      },
      secureStorage: {
        get: async () => {
          secureStorageReads += 1
          return 'secure-token'
        }
      }
    }))
    api.subscribeChannel('private-user-u1')
    await api.connect()
    instances[0].establish('9.9')
    await flush()
    await flush()

    assert.equal(secureStorageReads, 0)
    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, 'https://chat.atoll.test/ws/auth')
    assert.equal(fetchCalls[0].init.headers.authorization, 'Bearer memory-token')
    assert.equal(instances[0].sent[0].data.channel, 'private-user-u1')
  } finally {
    clearSessionToken()
    globalThis.WebSocket = originalWebSocket
    globalThis.fetch = originalFetch
  }
})
