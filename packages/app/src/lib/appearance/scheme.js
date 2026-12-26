export const THEME_MODES = Object.freeze(['light', 'dark', 'system'])

export const normalizeThemeMode = (value) => (
  THEME_MODES.includes(value) ? value : 'system'
)

export const prefersDarkScheme = (windowRef = globalThis.window) => Boolean(
  windowRef?.matchMedia?.('(prefers-color-scheme: dark)')?.matches
)

/**
 * Reads the native platform dark-mode flag when a Capacitor bridge is present.
 * `authoritative` is true only where the native value must override the
 * WebView media query (Android); iOS keeps using the reliable WebKit media
 * query and native reads as a boot/visibility fallback.
 */
export const readNativeScheme = async (windowRef = globalThis.window) => {
  const plugin = windowRef?.Capacitor?.Plugins?.Appearance
  if (typeof plugin?.systemTheme !== 'function') return null
  try {
    const result = await plugin.systemTheme()
    if (typeof result?.dark !== 'boolean') return null
    return { dark: result.dark, authoritative: result.authoritative === true }
  } catch {
    return null
  }
}

/**
 * Reads the native platform dark-mode flag when a Capacitor bridge is present.
 * Returns null on web (or when the plugin is unavailable) so the media query
 * remains the fallback.
 */
export const readNativeDarkMode = async (windowRef = globalThis.window) => {
  const scheme = await readNativeScheme(windowRef)
  return scheme ? scheme.dark : null
}

/**
 * Resolves the effective root color scheme from the saved appearance mode and
 * the platform dark-mode preference. HTML always receives an explicit
 * `light`/`dark` value so CSS theme tokens never have to guess from
 * `prefers-color-scheme` (which can disagree with the OS inside WebViews).
 */
export const resolveColorScheme = (mode, systemPrefersDark) => {
  const preference = normalizeThemeMode(mode)
  if (preference === 'light' || preference === 'dark') return preference
  return systemPrefersDark ? 'dark' : 'light'
}

/**
 * Watches the platform `prefers-color-scheme` media query.
 * Returns a cleanup function.
 */
export const watchSystemColorScheme = (onChange, windowRef = globalThis.window) => {
  const query = windowRef?.matchMedia?.('(prefers-color-scheme: dark)') ?? null
  if (!query) return () => {}
  const handler = () => onChange(Boolean(query.matches))
  if (query.addEventListener) {
    query.addEventListener('change', handler)
    return () => query.removeEventListener('change', handler)
  }
  if (query.addListener) {
    query.addListener(handler)
    return () => query.removeListener(handler)
  }
  return () => {}
}

/**
 * Applies the resolved appearance to the document root.
 * `data-theme` is always the effective scheme; `data-theme-preference` keeps
 * the saved mode (`light`/`dark`/`system`) for inspection/debugging.
 */
export const applyRootTheme = ({
  root = globalThis.document?.documentElement,
  mode,
  systemPrefersDark = prefersDarkScheme()
} = {}) => {
  if (!root) return { mode: 'system', scheme: 'light' }
  const preference = normalizeThemeMode(mode)
  const scheme = resolveColorScheme(preference, systemPrefersDark)
  root.dataset.theme = scheme
  root.dataset.themePreference = preference
  root.style.colorScheme = scheme
  return { mode: preference, scheme }
}
