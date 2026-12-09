/**
 * Capacitor lifecycle around the `@capacitor/app` plugin (injected so it can be
 * tested without a native shell).
 */
export function createCapacitorLifecycle({ app, onUrlOpen = null } = {}) {
  const listeners = new Set()
  let foreground = true
  const emit = (event) => {
    for (const listener of listeners) listener(event)
  }

  app?.addListener?.('resume', () => {
    foreground = true
    emit('foreground')
  })
  app?.addListener?.('pause', () => {
    foreground = false
    emit('background')
  })
  app?.addListener?.('appStateChange', ({ isActive } = {}) => {
    foreground = Boolean(isActive)
    emit(foreground ? 'foreground' : 'background')
  })
  if (typeof onUrlOpen === 'function') {
    app?.addListener?.('appUrlOpen', (event) => {
      if (event?.url) onUrlOpen(event.url)
    })
  }

  const subscribe = (kind, callback, signal) => {
    const wrapped = (event) => { if (event === kind) callback() }
    listeners.add(wrapped)
    const unsub = () => listeners.delete(wrapped)
    signal?.addEventListener?.('abort', unsub, { once: true })
    return unsub
  }

  return {
    isForeground: () => foreground,
    currentState: () => (foreground ? 'foreground' : 'background'),
    onForeground: (callback, signal) => subscribe('foreground', callback, signal),
    onBackground: (callback, signal) => subscribe('background', callback, signal),
    // Capacitor exposes no memory-warning event; a pause is the closest hint.
    onMemoryWarning: (callback, signal) => subscribe('background', callback, signal)
  }
}
