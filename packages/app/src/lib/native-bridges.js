/**
 * Platform-native capability bridges.
 *
 * Capacitor exposes plugins at window.Capacitor.Plugins; Tauri exposes invoke().
 * Both are optional so the web implementation remains the fallback.
 */

export function nativePlatform() {
  if (typeof window === 'undefined') return 'web'
  if (window.Capacitor?.getPlatform) return window.Capacitor.getPlatform()
  if (window.__TAURI__) return 'tauri'
  return 'web'
}

export async function callNative(pluginName, method, args = {}) {
  if (typeof window === 'undefined') return null

  const capacitorPlugin = window.Capacitor?.Plugins?.[pluginName]
  if (capacitorPlugin && typeof capacitorPlugin[method] === 'function') {
    return capacitorPlugin[method](args)
  }

  if (window.__TAURI__?.invoke) {
    return window.__TAURI__.invoke(`plugin:${pluginName}|${method}`, args)
  }

  return null
}
