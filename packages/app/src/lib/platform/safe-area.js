const SIDES = Object.freeze(['top', 'right', 'bottom', 'left'])
export const SAFE_AREA_INSETS_EVENT = 'atoll:safe-area-insets'

const normalizeInset = (value) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return 0
  return Math.round(numeric)
}

/**
 * Applies native safe-area insets to the root CSS custom properties.
 * Inactive payloads leave the stylesheet `env()` defaults untouched.
 */
export function applySafeAreaInsets(documentRef, insets) {
  if (!insets || insets.active !== true) return null
  const style = documentRef?.documentElement?.style
  if (!style || typeof style.setProperty !== 'function') return null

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
  if (typeof windowRef?.dispatchEvent !== 'function' || typeof EventCtor !== 'function') return
  windowRef.dispatchEvent(new EventCtor(SAFE_AREA_INSETS_EVENT, { detail: applied }))
}

const createNoopController = () => ({
  apply: () => null,
  refresh: () => null,
  stop: () => {},
  getLastInsets: () => null
})

/**
 * Starts the native Android inset bridge. On web and iOS the plugin is absent
 * and the CSS `env(safe-area-inset-*)` token defaults remain authoritative.
 */
export function startSafeAreaSync({
  windowRef = globalThis.window,
  documentRef = globalThis.document
} = {}) {
  const plugin = windowRef?.Capacitor?.Plugins?.SafeArea
  if (typeof plugin?.getInsets !== 'function' || typeof plugin?.addListener !== 'function') {
    return createNoopController()
  }

  let stopped = false
  let listenerHandle = null
  let lastInsets = null

  const apply = (insets) => {
    if (stopped) return null
    const applied = applySafeAreaInsets(documentRef, insets)
    if (!applied) return null
    lastInsets = applied
    dispatchInsets(windowRef, applied)
    return applied
  }

  const refresh = () => {
    if (stopped) return null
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

  refresh()

  const listener = plugin.addListener('insetsChanged', (insets) => {
    apply(insets)
  })
  if (listener && typeof listener.then === 'function') {
    listener
      .then((handle) => {
        if (stopped) handle?.remove?.()
        else listenerHandle = handle
      })
      .catch(() => {})
  } else {
    listenerHandle = listener
  }

  const stop = () => {
    stopped = true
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
