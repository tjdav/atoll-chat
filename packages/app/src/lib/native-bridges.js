/**
 * Platform-native capability bridges.
 *
 * Capacitor exposes plugins at window.Capacitor.Plugins; Tauri v2 exposes
 * window.__TAURI__.core.invoke (and window.__TAURI_INTERNALS__.invoke).
 * Both are optional so the web implementation remains the fallback.
 */

/** Explicit Tauri v2 command names. Capacitor keeps its plugin/method names. */
export const TAURI_COMMANDS = Object.freeze({
  SecureStorage: Object.freeze({
    get: 'secure_storage_get',
    set: 'secure_storage_set',
    delete: 'secure_storage_delete',
    clear: 'secure_storage_clear'
  }),
  Biometrics: Object.freeze({
    available: 'biometrics_available',
    enrol: 'biometrics_enrol',
    verify: 'biometrics_verify',
    wipePIN: 'biometrics_wipe_pin'
  }),
  Pickers: Object.freeze({
    file: 'pickers_file',
    image: 'pickers_image',
    camera: 'pickers_camera',
    contact: 'pickers_contact'
  })
})

/**
 *
 */
export function nativePlatform () {
  if (typeof window === 'undefined') {
    return 'web'
  }
  if (window.Capacitor?.getPlatform) {
    return window.Capacitor.getPlatform()
  }
  if (window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.invoke) {
    return 'tauri'
  }
  return 'web'
}

function tauriInvoke () {
  if (window.__TAURI__?.core?.invoke) {
    return window.__TAURI__.core.invoke.bind(window.__TAURI__.core)
  }
  if (window.__TAURI_INTERNALS__?.invoke) {
    return window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__)
  }
  if (window.__TAURI__?.invoke) {
    return window.__TAURI__.invoke.bind(window.__TAURI__)
  }
  return null
}

/**
 *
 */
export async function callNative (pluginName, method, args = {}) {
  if (typeof window === 'undefined') {
    return null
  }

  const capacitorPlugin = window.Capacitor?.Plugins?.[pluginName]
  if (capacitorPlugin && typeof capacitorPlugin[method] === 'function') {
    return capacitorPlugin[method](args)
  }

  const invoke = tauriInvoke()
  if (!invoke) {
    return null
  }

  const command = TAURI_COMMANDS[pluginName]?.[method]
  if (!command) {
    return null
  }

  return invoke(command, args)
}
