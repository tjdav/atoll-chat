/**
 * Opens an http(s) link in the best available surface (V2-117).
 *
 * Native shells get the link handed to the system: Tauri through the already
 * installed opener plugin command, Capacitor through the App plugin's
 * openUrl. The web keeps window.open. Everything is injected so the decision
 * is testable without a shell.
 *
 * @param {string} url
 * @param {{ windowRef?: Window & typeof globalThis }} [options]
 * @returns {Promise<boolean>} true when some surface accepted the link
 */
export async function openExternal(url, { windowRef = globalThis.window } = {}) {
  if (!url) return false
  let target
  try {
    target = new URL(String(url))
  } catch {
    return false
  }
  // Never hand anything but web links to the platform.
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
  const href = target.href

  const tauri = windowRef?.__TAURI__
  const internals = windowRef?.__TAURI_INTERNALS__
  const invoke = tauri?.core?.invoke?.bind?.(tauri.core) ?? internals?.invoke?.bind?.(internals)
  if (invoke) {
    try {
      await invoke('plugin:opener|open_url', { url: href })
      return true
    } catch {}
  }

  const capacitorApp = windowRef?.Capacitor?.Plugins?.App
  if (capacitorApp?.openUrl) {
    try {
      await capacitorApp.openUrl({ url: href })
      return true
    } catch {}
  }

  if (typeof windowRef?.open === 'function') {
    windowRef.open(href, '_blank', 'noopener,noreferrer')
    return true
  }
  return false
}
