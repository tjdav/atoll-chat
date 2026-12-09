/** Web lifecycle: visibilitychange, pagehide and pageshow. */
export function createWebLifecycle(target = globalThis) {
  const listeners = new Set()
  const documentRef = target.document
  const emit = (event) => {
    for (const listener of listeners) listener(event)
  }

  const visibilityTarget = documentRef?.addEventListener ? documentRef : target
  visibilityTarget.addEventListener?.('visibilitychange', () => emit(documentRef?.hidden ? 'background' : 'foreground'))
  target.addEventListener?.('pagehide', () => emit('background'))
  target.addEventListener?.('pageshow', () => emit('foreground'))

  const subscribe = (kind, callback, signal) => {
    const wrapped = (event) => { if (event === kind) callback() }
    listeners.add(wrapped)
    const unsub = () => listeners.delete(wrapped)
    signal?.addEventListener?.('abort', unsub, { once: true })
    return unsub
  }

  return {
    isForeground: () => !documentRef?.hidden,
    currentState: () => (documentRef?.hidden ? 'background' : 'foreground'),
    onForeground: (callback, signal) => subscribe('foreground', callback, signal),
    onBackground: (callback, signal) => subscribe('background', callback, signal),
    onMemoryWarning: () => () => {}
  }
}
