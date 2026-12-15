/**
 * Sockudo / Pusher-protocol WebSocket client with /ws/auth channel authorization
 * and exponential backoff reconnection.
 */
import { createReconnectTracker } from '../socket/reconnect.js'

export function createSockudoClient(options = {}) {
  const handlers = new Map()
  const channels = new Set()
  const WebSocketImpl = options.WebSocket ?? globalThis.WebSocket
  const fetchImpl = options.fetch ?? globalThis.fetch

  let ws = null
  let socketId = null
  let connected = false
  let reconnectAttempt = 0
  let reconnectTimer = null
  let lastConfig = null
  let intentionallyClosed = false
  let paused = false
  let everConnected = false
  const maxReconnectAttempts = options.maxReconnectAttempts ?? Infinity
  // Tracks connection transitions and owns the "reconnected" decision, so
  // extensions get one onReconnect signal after the socket is back.
  const tracker = createReconnectTracker({
    maxAttempts: maxReconnectAttempts,
    onStateChange: (state) => emitLocal('socket:state', { state })
  })
  tracker.onReconnect(() => emitLocal('socket:reconnect', { socketId }))

  const emitLocal = (event, payload) => {
    for (const cb of handlers.get(event) ?? []) {
      try { cb(payload) } catch {}
    }
  }

  const sendFrame = (frame) => {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(frame))
      return true
    }
    return false
  }

  const authorizeAndSubscribe = async (channel) => {
    if (!socketId || !ws || ws.readyState !== 1) return
    let authPayload = {}
    if (channel.startsWith('private-') && lastConfig?.authEndpoint) {
      const headers = { 'content-type': 'application/json' }
      const token = typeof lastConfig.getToken === 'function' ? await lastConfig.getToken() : null
      if (token) headers.authorization = `Bearer ${token}`
      const res = await fetchImpl(lastConfig.authEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ socket_id: socketId, channel_name: channel })
      })
      if (!res.ok) throw new Error(`Channel auth failed (${res.status}) for ${channel}`)
      authPayload = await res.json().catch(() => ({}))
    }
    sendFrame({
      event: 'pusher:subscribe',
      data: { channel, ...authPayload }
    })
  }

  const scheduleReconnect = () => {
    if (paused || intentionallyClosed || !lastConfig) return
    if (reconnectAttempt >= maxReconnectAttempts) {
      emitLocal('socket:reconnect-failed', { attempts: reconnectAttempt })
      return
    }
    const delayMs = Math.min(30000, 1000 * (2 ** reconnectAttempt))
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect(lastConfig)
    }, delayMs)
  }

  const connect = (config) => {
    lastConfig = config
    intentionallyClosed = false
    tracker.markConnecting()
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (!WebSocketImpl || !config?.url) {
      return
    }

    const baseUrl = config.url
    const sep = baseUrl.includes('?') ? '&' : '?'
    const fullUrl = config.appKey
      ? `${baseUrl}/app/${encodeURIComponent(config.appKey)}?protocol=7&client=atoll-web`
      : `${baseUrl}${sep}protocol=7&client=atoll-web`

    ws = new WebSocketImpl(fullUrl)

    ws.addEventListener?.('open', () => {
      connected = true
      reconnectAttempt = 0
      emitLocal('socket:open', {})
    })

    ws.addEventListener?.('message', async (ev) => {
      let frame
      try {
        frame = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))
      } catch {
        return
      }
      const data = typeof frame.data === 'string'
        ? (() => { try { return JSON.parse(frame.data) } catch { return frame.data } })()
        : frame.data

      if (frame.event === 'pusher:connection_established') {
        socketId = data?.socket_id ?? null
        connected = true
        for (const ch of channels) {
          await authorizeAndSubscribe(ch).catch(() => {})
        }
        tracker.markConnected(!everConnected)
        everConnected = true
        emitLocal('socket:connected', { socketId })
        return
      }
      if (frame.event === 'pusher:ping') {
        sendFrame({ event: 'pusher:pong', data: {} })
        return
      }
      if (frame.event) {
        emitLocal(frame.event, { ...(typeof data === 'object' && data !== null ? data : { value: data }), channel: frame.channel })
      }
    })

    ws.addEventListener?.('close', () => {
      connected = false
      socketId = null
      tracker.markDisconnected()
      emitLocal('socket:close', {})
      scheduleReconnect()
    })
  }

  const closeSocket = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    connected = false
    socketId = null
    ws?.close?.()
    ws = null
  }

  return {
    connected: () => connected,
    socketId: () => socketId,
    /** Current connection state of the reconnect tracker. */
    state: () => tracker.state(),

    connect,

    disconnect: () => {
      intentionallyClosed = true
      closeSocket()
    },

    /**
     * Drops the socket without reconnecting (app backgrounded). `resume`
     * reconnects with the last configuration and re-subscribes the channels.
     */
    pause: () => {
      paused = true
      intentionallyClosed = true
      closeSocket()
    },

    resume: () => {
      if (!paused) return
      paused = false
      if (lastConfig) connect(lastConfig)
    },

    paused: () => paused,

    on: (event, callback, signal) => {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event).add(callback)
      const unsub = () => handlers.get(event)?.delete(callback)
      signal?.addEventListener?.('abort', unsub, { once: true })
      return unsub
    },

    trigger: (event, payload, channel) => {
      const name = event.startsWith('client-') ? event : `client-${event}`
      emitLocal(name, payload)
      if (channel) {
        sendFrame({ event: name, channel, data: payload })
      }
    },

    subscribeChannel: (channel) => {
      channels.add(channel)
      if (socketId) {
        authorizeAndSubscribe(channel).catch(() => {})
      }
      return { channel }
    },

    unsubscribeChannel: (channel) => {
      channels.delete(channel)
      sendFrame({ event: 'pusher:unsubscribe', data: { channel } })
      return channel
    },

    reconnect: () => {
      if (lastConfig) connect(lastConfig)
    }
  }
}
