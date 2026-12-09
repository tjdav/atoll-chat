/**
 * Tauri lifecycle around the current window's focus events (the window object
 * is injected so it can be tested without a Tauri shell).
 */
export function createTauriLifecycle({ currentWindow } = {}) {
  const listeners = new Set()
  let foreground = true
  const emit = (event) => {
    for (const listener of listeners) listener(event)
  }

  currentWindow?.onFocusChanged?.(({ payload } = {}) => {
    foreground = Boolean(payload)
    emit(foreground ? 'foreground' : 'background')
  })

  Promise.resolve(currentWindow?.isFocused?.())
    .then((focused) => {
      if (typeof focused === 'boolean') foreground = focused
    })
    .catch(() => {})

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
    onMemoryWarning: () => () => {}
  }
}
