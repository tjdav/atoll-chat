const SIDES = Object.freeze(['top', 'right', 'bottom', 'left'])
export const SAFE_AREA_INSETS_EVENT = 'atoll:safe-area-insets'

const normalizeInset = (value) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 0
  }
  return Math.round(numeric)
}

/**
 * Applies native safe-area insets to the root CSS custom properties.
 * The native plugin is authoritative whenever it is present, including zero
 * overlaps on devices that lay the WebView out above the system bars.
 */
export function applySafeAreaInsets (documentRef, insets) {
  if (!insets || typeof insets !== 'object') {
    return null
  }
  const style = documentRef?.documentElement?.style
  if (!style || typeof style.setProperty !== 'function') {
    return null
  }

  const applied = {}
  for (const side of SIDES) {
    const value = normalizeInset(insets[side])
    applied[side] = value
    style.setProperty(`--safe-area-inset-${side}`, `${value}px`)
  }
  return applied
}

const dispatchInsets = (windowRef, applied) => {
  const EventCtor = windowRef?.CustomEvent
  if (typeof windowRef?.dispatchEvent !== 'function' || typeof EventCtor !== 'function') {
    return
  }
  windowRef.dispatchEvent(new EventCtor(SAFE_AREA_INSETS_EVENT, { detail: applied }))
}

const createNoopController = () => ({
  apply: () => null,
  refresh: () => null,
  stop: () => {
  },
  getLastInsets: () => null
})

/**
 * Starts the native Android inset bridge. On web and iOS the plugin is absent
 * and the CSS `env(safe-area-inset-*)` token defaults remain authoritative.
 */
export function startSafeAreaSync ({
  windowRef = globalThis.window,
  documentRef = globalThis.document
} = {}) {
  const capacitor = windowRef?.Capacitor
  const plugins = capacitor?.Plugins
  const plugin = plugins?.SafeArea
  if (!plugin || typeof plugin.getInsets !== 'function' || typeof plugin.addListener !== 'function') {
    return createNoopController()
  }

  let stopped = false
  let listenerHandle = null
  let lastInsets = null
  const abortController = new AbortController()

  const apply = (insets) => {
    if (stopped) {
      return null
    }
    const applied = applySafeAreaInsets(documentRef, insets)
    if (!applied) {
      return null
    }
    lastInsets = applied
    dispatchInsets(windowRef, applied)
    return applied
  }

  const refresh = () => {
    if (stopped) {
      return null
    }
    try {
      const result = plugin.getInsets()
      if (result && typeof result.then === 'function') {
        return result
          .then((insets) => apply(insets))
          .catch(() => null)
      }
      return apply(result)
    } catch {
      return null
    }
  }

  const refreshWhenVisible = () => {
    if (documentRef?.visibilityState === 'hidden') {
      return
    }
    refresh()
  }

  refresh()

  const listener = plugin.addListener('insetsChanged', (insets) => {
    apply(insets)
  })
  if (listener && typeof listener.then === 'function') {
    listener
      .then((handle) => {
        if (stopped) {
          handle?.remove?.()
        } else {
          listenerHandle = handle
        }
      })
      .catch(() => {
      })
  } else {
    listenerHandle = listener
  }

  documentRef?.addEventListener?.('visibilitychange', refreshWhenVisible, { signal: abortController.signal })
  windowRef?.addEventListener?.('focus', refreshWhenVisible, { signal: abortController.signal })

  const stop = () => {
    stopped = true
    abortController.abort()
    listenerHandle?.remove?.()
    listenerHandle = null
  }

  return {
    apply,
    refresh,
    stop,
    getLastInsets: () => lastInsets
  }
}
