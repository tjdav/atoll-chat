import { callNative } from '../native-bridges.js'

/**
 * Capacitor StatusBar style values describe the perceived colour of the
 * status-bar content, not the background:
 *   LIGHT => dark icons for a light background
 *   DARK  => light icons for a dark background
 */
export const STATUS_BAR_STYLE = Object.freeze({
  DARK_ICONS: 'LIGHT',
  LIGHT_ICONS: 'DARK'
})

// Relative luminance where black and white content have equal contrast
// against the background: (L + 0.05)^2 = 0.0525 => L ~= 0.1791.
const ICON_CONTRAST_THRESHOLD = 0.1791

const readNativeStatusBar = () => globalThis.window?.Capacitor?.Plugins?.StatusBar ?? null

const clampByte = (value) => Math.max(0, Math.min(255, Number(value) || 0))
const clampAlpha = (value) => Math.max(0, Math.min(1, Number.isFinite(Number(value)) ? Number(value) : 1))

/**
 * Parses the CSS colour formats produced by getComputedStyle plus hex values
 * (used by tests and explicit overrides). Returns channels in 0..255 and alpha
 * in 0..1, or null when the input is not a colour.
 */
export function parseCssColor (value) {
  if (value && typeof value === 'object' && 'r' in value && 'g' in value && 'b' in value) {
    return {
      r: clampByte(value.r),
      g: clampByte(value.g),
      b: clampByte(value.b),
      a: clampAlpha(value.a ?? 1)
    }
  }
  const text = String(value ?? '').trim().toLowerCase()
  if (!text) return null
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (text === 'white') return { r: 255, g: 255, b: 255, a: 1 }
  if (text === 'black') return { r: 0, g: 0, b: 0, a: 1 }

  if (text.startsWith('#')) {
    const hex = text.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16)
      const g = Number.parseInt(hex[1] + hex[1], 16)
      const b = Number.parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1
      if ([r, g, b, a].some((part) => Number.isNaN(part))) return null
      return { r, g, b, a }
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16)
      const g = Number.parseInt(hex.slice(2, 4), 16)
      const b = Number.parseInt(hex.slice(4, 6), 16)
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
      if ([r, g, b, a].some((part) => Number.isNaN(part))) return null
      return { r, g, b, a }
    }
    return null
  }

  const match = text.match(/^rgba?\((.*)\)$/)
  if (!match) return null
  const parts = match[1].split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 3) return null
  const channel = (part) => {
    const numeric = Number.parseFloat(part)
    return part.endsWith('%') ? numeric * 2.55 : numeric
  }
  const alphaPart = parts[3]
  let alpha = 1
  if (alphaPart !== undefined) {
    const numeric = Number.parseFloat(alphaPart)
    alpha = alphaPart.endsWith('%') ? numeric / 100 : numeric
  }
  return {
    r: clampByte(channel(parts[0])),
    g: clampByte(channel(parts[1])),
    b: clampByte(channel(parts[2])),
    a: clampAlpha(alpha)
  }
}

/** Composites a (possibly translucent) top colour over an opaque bottom colour. */
export function compositeColor (top, bottom = { r: 255, g: 255, b: 255, a: 1 }) {
  const topColor = parseCssColor(top)
  const bottomColor = parseCssColor(bottom) ?? { r: 255, g: 255, b: 255, a: 1 }
  if (!topColor) return bottomColor
  const alpha = topColor.a + bottomColor.a * (1 - topColor.a)
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: (topColor.r * topColor.a + bottomColor.r * bottomColor.a * (1 - topColor.a)) / alpha,
    g: (topColor.g * topColor.a + bottomColor.g * bottomColor.a * (1 - topColor.a)) / alpha,
    b: (topColor.b * topColor.a + bottomColor.b * bottomColor.a * (1 - topColor.a)) / alpha,
    a: alpha
  }
}

/** WCAG relative luminance of an opaque colour. */
export function relativeLuminance (value) {
  const color = parseCssColor(value)
  if (!color) return 1
  const channel = (part) => {
    const normalized = part / 255
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

export function contrastRatio (foreground, background) {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background))
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

/** Picks dark or light status-bar icons for the given background colour. */
export function statusBarStyleForColor (value) {
  const color = parseCssColor(value)
  if (!color) return null
  return relativeLuminance(color) > ICON_CONTRAST_THRESHOLD
    ? STATUS_BAR_STYLE.DARK_ICONS
    : STATUS_BAR_STYLE.LIGHT_ICONS
}

/** Reads an explicit CSS color-scheme value; ambiguous/unknown values return null. */
export function statusBarStyleForScheme (colorScheme) {
  const tokens = String(colorScheme ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const hasDark = tokens.includes('dark')
  const hasLight = tokens.includes('light')
  if (hasDark && !hasLight) return STATUS_BAR_STYLE.LIGHT_ICONS
  if (hasLight && !hasDark) return STATUS_BAR_STYLE.DARK_ICONS
  return null
}

/**
 * Resolves the Capacitor status-bar style from the rendered surface.
 * Explicit `color-scheme` wins; ambiguous or missing values fall back to the
 * background's relative luminance so custom and future themes stay legible.
 */
export function resolveStatusBarStyle ({ colorScheme = '', backgroundColor = null, systemPrefersDark = false } = {}) {
  const schemeStyle = statusBarStyleForScheme(colorScheme)
  if (schemeStyle) return schemeStyle
  const colorStyle = statusBarStyleForColor(backgroundColor)
  if (colorStyle) return colorStyle
  return systemPrefersDark ? STATUS_BAR_STYLE.LIGHT_ICONS : STATUS_BAR_STYLE.DARK_ICONS
}

const INSET_PROBE_STYLE = 'position:fixed;top:0;left:0;width:1px;height:var(--safe-area-inset-top, env(safe-area-inset-top, 0px));visibility:hidden;pointer-events:none'

function createInsetProbe (doc) {
  const probe = doc.createElement?.('div')
  if (!probe) return null
  probe.setAttribute?.('aria-hidden', 'true')
  if (probe.style) probe.style.cssText = INSET_PROBE_STYLE
  return probe
}

function measureTopInset (doc, win, persistentProbe = null) {
  try {
    const probe = persistentProbe ?? createInsetProbe(doc)
    if (!probe) return 0
    const parent = doc.body || doc.documentElement
    if (probe.parentNode !== parent) parent?.appendChild?.(probe)
    const height = probe.getBoundingClientRect?.().height ?? 0
    if (!persistentProbe) probe.remove?.()
    return Number.isFinite(height) ? height : 0
  } catch {
    return 0
  }
}

function resolveBackgroundColor (element, doc, win) {
  const getStyle = win?.getComputedStyle?.bind(win)
  if (!getStyle) return { r: 255, g: 255, b: 255, a: 1 }
  const layers = []
  let node = element
  while (node) {
    try {
      const background = parseCssColor(getStyle(node).backgroundColor)
      if (background && background.a > 0) layers.push(background)
    } catch {}
    node = node.parentElement
  }
  let result = { r: 255, g: 255, b: 255, a: 1 }
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    result = compositeColor(layers[index], result)
  }
  if (layers.length === 0) {
    try {
      const rootBackground = parseCssColor(getStyle(doc.documentElement).backgroundColor)
      if (rootBackground && rootBackground.a > 0) result = compositeColor(rootBackground, result)
    } catch {}
  }
  return result
}

/**
 * Samples the element under the native status-bar area and chooses the
 * icon style that contrasts with what is actually rendered there.
 */
export function resolveStatusBarStyleForDocument (doc = globalThis.document, win = globalThis, persistentProbe = null) {
  const root = doc?.documentElement
  if (!root) return STATUS_BAR_STYLE.DARK_ICONS
  const getStyle = win?.getComputedStyle?.bind(win)

  let element = null
  const width = Number(win?.innerWidth) || Number(root.clientWidth) || 0
  const height = Number(win?.innerHeight) || Number(root.clientHeight) || 0
  if (width > 0 && height > 0 && typeof doc.elementsFromPoint === 'function') {
    const inset = measureTopInset(doc, win, persistentProbe)
    const y = Math.max(1, Math.min(height - 1, inset > 0 ? inset / 2 : 8))
    const stack = doc.elementsFromPoint(width / 2, y)
    element = stack?.find((node) => node && node.nodeType === 1) ?? null
  }
  if (!element) element = doc.body || root

  const elementStyle = getStyle?.(element)
  const rootStyle = getStyle?.(root)
  const colorScheme = elementStyle?.colorScheme && elementStyle.colorScheme !== 'normal'
    ? elementStyle.colorScheme
    : (rootStyle?.colorScheme ?? 'normal')
  const backgroundColor = resolveBackgroundColor(element, doc, win)
  const systemPrefersDark = Boolean(win?.matchMedia?.('(prefers-color-scheme: dark)')?.matches)
  return resolveStatusBarStyle({ colorScheme, backgroundColor, systemPrefersDark })
}

const createNoopController = () => ({
  sync: () => null,
  schedule: () => {},
  observeRouter: () => {},
  stop: () => {},
  getLastStyle: () => null
})

let activeController = null

/**
 * Starts one app-wide status-bar synchronizer. It observes theme changes,
 * media-query changes, route/surface changes and resume events, and only
 * sends a native setStyle call when the resolved style actually changes.
 */
export function startStatusBarSync (options = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return createNoopController()
  if (!readNativeStatusBar() && !options.force) return createNoopController()
  if (activeController) return activeController

  const doc = options.document ?? document
  const win = options.window ?? window
  const nativeCall = options.callNative ?? callNative
  const abort = new AbortController()
  const { signal } = abort
  let lastStyle = null
  let scheduled = false
  let started = false
  let routerObserved = false
  let rootObserver = null
  let treeObserver = null
  let mediaQuery = null
  let mediaHandler = null
  let stopped = false
  let insetProbe = null

  const sync = () => {
    if (stopped) return null
    const style = resolveStatusBarStyleForDocument(doc, win, insetProbe)
    if (!style || style === lastStyle) return style
    const previous = lastStyle
    lastStyle = style
    try {
      const result = nativeCall('StatusBar', 'setStyle', { style })
      if (result === null || result === undefined) {
        lastStyle = previous
        return style
      }
      if (typeof result.catch === 'function') {
        result.catch(() => {
          if (lastStyle === style) lastStyle = previous
        })
      }
    } catch {
      lastStyle = previous
    }
    return style
  }

  const schedule = () => {
    if (scheduled || stopped) return
    scheduled = true
    const raf = win.requestAnimationFrame?.bind(win) ?? ((callback) => win.setTimeout(callback, 0))
    raf(() => {
      scheduled = false
      if (!stopped) sync()
    })
  }

  const start = () => {
    if (started) return
    started = true
    try {
      const overlayResult = nativeCall('StatusBar', 'setOverlaysWebView', { overlay: true })
      if (overlayResult && typeof overlayResult.catch === 'function') overlayResult.catch(() => {})
    } catch {}

    // Keep one hidden probe for the safe-area inset instead of adding and
    // removing a node on every sync: the tree observer below watches body
    // childList mutations, so a transient probe would retrigger itself every
    // animation frame on native shells.
    insetProbe = createInsetProbe(doc)
    if (insetProbe) (doc.body || doc.documentElement)?.appendChild?.(insetProbe)

    if (typeof win.MutationObserver === 'function') {
      rootObserver = new win.MutationObserver(() => schedule())
      rootObserver.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'class', 'style']
      })
      if (doc.body) {
        rootObserver.observe(doc.body, {
          attributes: true,
          attributeFilter: ['data-theme', 'class', 'style']
        })
      }
      // Surface components (calls, sessions, overlays) mount asynchronously
      // after route sync, so watch the app tree for new/removed surfaces.
      treeObserver = new win.MutationObserver(() => schedule())
      treeObserver.observe(doc.body || doc.documentElement, {
        childList: true,
        subtree: true
      })
    }

    mediaQuery = win.matchMedia?.('(prefers-color-scheme: dark)') ?? null
    mediaHandler = () => schedule()
    if (mediaQuery?.addEventListener) mediaQuery.addEventListener('change', mediaHandler, { signal })
    else if (mediaQuery?.addListener) mediaQuery.addListener(mediaHandler)

    win.addEventListener?.('resize', schedule, { signal })
    win.addEventListener?.('orientationchange', schedule, { signal })
    win.addEventListener?.('pageshow', schedule, { signal })
    win.addEventListener?.('focus', schedule, { signal })
    doc.addEventListener?.('visibilitychange', schedule, { signal })
    win.addEventListener?.('atoll:surface-changed', schedule, { signal })
    win.addEventListener?.('atoll:safe-area-insets', schedule, { signal })

    if (doc.readyState === 'loading') {
      doc.addEventListener?.('DOMContentLoaded', () => {
        sync()
        schedule()
      }, { once: true, signal })
    } else {
      sync()
      schedule()
    }
    win.setTimeout?.(() => sync(), 0)

    if (win.Capacitor?.isNativePlatform?.()) {
      void import('@capacitor/app')
        .then(({ App }) => App.addListener('appStateChange', ({ isActive }) => {
          if (isActive) schedule()
        }))
        .catch(() => {})
    }
  }

  const observeRouter = (router) => {
    if (routerObserved || !router || typeof router.subscribe !== 'function') return
    routerObserved = true
    router.subscribe(() => {
      schedule()
      win.setTimeout?.(schedule, 0)
    }, signal)
  }

  const stop = () => {
    stopped = true
    abort.abort()
    rootObserver?.disconnect?.()
    treeObserver?.disconnect?.()
    insetProbe?.remove?.()
    insetProbe = null
    if (mediaQuery && mediaHandler) {
      if (mediaQuery.removeEventListener) mediaQuery.removeEventListener('change', mediaHandler)
      else if (mediaQuery.removeListener) mediaQuery.removeListener(mediaHandler)
    }
    if (activeController === controller) activeController = null
  }

  const controller = {
    sync,
    schedule,
    observeRouter,
    stop,
    getLastStyle: () => lastStyle
  }
  activeController = controller
  start()
  return controller
}

export function resetStatusBarSync () {
  activeController?.stop?.()
  activeController = null
}
