import { definePlugin } from 'coralite'
import { DEFAULT_LOCALE, LOCALES, translate } from '../locales/index.js'

/** Level 0, position 2 - locale lookup, switching and formatting. */
export default definePlugin({
  name: 'i18n',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      locale: DEFAULT_LOCALE,
      t: (key, params) => translate(DEFAULT_LOCALE, key, params),
      getLocale: () => DEFAULT_LOCALE,
      availableLocales: () => Object.keys(LOCALES),
      setLocale: () => false,
      subscribe: () => () => {},
      formatNumber: (value, options) => new Intl.NumberFormat(DEFAULT_LOCALE, options).format(value),
      formatDate: (value, options) => new Intl.DateTimeFormat(DEFAULT_LOCALE, options).format(value),
      formatRelativeTime: (value, unit, options) => new Intl.RelativeTimeFormat(DEFAULT_LOCALE, options).format(value, unit)
    })
  },
  client: {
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

      return (_instanceContext) => ({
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
      })
    }
  }
})
