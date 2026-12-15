/**
 * WebSocket reconnect state machine.
 *
 * Pure bookkeeping: no WebSocket code. The socket layer reports transitions
 * and extensions subscribe to "we were connected, lost it, and got it back"
 * through `onReconnect`.
 *
 * States: disconnected | connecting | connected | reconnecting.
 */
export function createReconnectTracker({ maxAttempts = Infinity, onStateChange } = {}) {
  let state = 'disconnected'
  let attempts = 0
  const listeners = new Set()

  const setState = (next) => {
    if (state === next) return
    state = next
    onStateChange?.(next)
  }

  const markConnecting = () => {
    if (state === 'reconnecting') return
    setState('connecting')
  }

  const markConnected = (isInitial = true) => {
    const wasReconnecting = state === 'reconnecting'
    attempts = 0
    setState('connected')
    if (isInitial || !wasReconnecting) return
    for (const callback of [...listeners]) {
      try {
        callback()
      } catch {}
    }
  }

  const markDisconnected = () => {
    if (state === 'connected') {
      attempts = 1
      setState(attempts >= maxAttempts ? 'disconnected' : 'reconnecting')
      return
    }
    if (state === 'reconnecting') {
      attempts += 1
      if (attempts >= maxAttempts) setState('disconnected')
      return
    }
    setState('disconnected')
  }

  const onReconnect = (callback) => {
    listeners.add(callback)
    return () => listeners.delete(callback)
  }

  return {
    state: () => state,
    markConnecting,
    markConnected,
    markDisconnected,
    onReconnect
  }
}
