import { definePlugin } from 'coralite'

/**
 * Level 0, position 2 - locale lookup, switching and formatting.
 *
 * The plugin uses a single isomorphic context (no server/client split), so
 * getters, slots and styles can resolve `i18n` by name. The API is one object
 * created here and shared by every consumer; all helpers live inside the
 * context so nothing is closed over after serialization.
 */
export default definePlugin({
  name: 'i18n',
  context: async (_pluginContext) => {
    const { DEFAULT_LOCALE, LOCALES, detectLocale, translate } = await import('../locales/index.js')
    const STORAGE_KEY = 'atoll_locale'

    const readStoredLocale = () => {
      try {
        const value = globalThis.localStorage?.getItem?.(STORAGE_KEY)
        return value && Object.hasOwn(LOCALES, value) ? value : null
      } catch {
        return null
      }
    }

    const storeLocale = (next) => {
      try {
        globalThis.localStorage?.setItem?.(STORAGE_KEY, next)
      } catch {}
    }

    let locale = readStoredLocale() ?? detectLocale()
    const listeners = new Set()

    const api = {
      get locale() { return locale },
      t: (key, params) => translate(locale, key, params),
      getLocale: () => locale,
      availableLocales: () => Object.keys(LOCALES),
      setLocale(next) {
        if (!Object.hasOwn(LOCALES, next) || next === locale) return false
        locale = next
        storeLocale(next)
        for (const callback of listeners) callback(next)
        return true
      },
      subscribe(callback, signal) {
        listeners.add(callback)
        const unsub = () => listeners.delete(callback)
        signal?.addEventListener?.('abort', unsub, { once: true })
        return unsub
      },
      formatNumber: (value, options) => new Intl.NumberFormat(locale, options).format(value),
      formatDate: (value, options) => new Intl.DateTimeFormat(locale, options).format(value),
      formatRelativeTime: (value, unit, options) => new Intl.RelativeTimeFormat(locale, options).format(value, unit)
    }

    // The server has no browser locale storage; it always starts at English.
    if (typeof globalThis.localStorage === 'undefined') locale = DEFAULT_LOCALE

    return (_runtimeCtx) => api
  }
})
