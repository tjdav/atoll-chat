import { definePlugin } from 'coralite'

/**
 * Level 0, position 2 - locale lookup, switching and formatting.
 *
 * The plugin uses a single isomorphic context (no server/client split), so
 * getters, slots and styles can resolve `i18n` by name. The catalogs travel
 * through plugin config; every helper is defined inside the context itself,
 * because the isomorphic context is inlined without import rewriting.
 */
export default definePlugin({
  name: 'i18n',
  config: { locales: Object, defaultLocale: String },
  context: (pluginContext) => {
    const { locales = {}, defaultLocale = 'en' } = pluginContext?.config ?? {}
    const STORAGE_KEY = 'atoll_locale'

    const translate = (locale, key, params) => {
      const fallback = locales[defaultLocale] ?? {}
      let value = locales[locale]?.[key] ?? fallback[key] ?? key
      if (params) {
        for (const [name, replacement] of Object.entries(params)) {
          value = value.replaceAll(`{${name}}`, String(replacement))
        }
      }
      return value
    }

    const detectLocale = () => {
      const preferred = String(globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language ?? defaultLocale)
      const base = preferred.toLowerCase().split('-')[0]
      return Object.hasOwn(locales, base) ? base : defaultLocale
    }

    const readStoredLocale = () => {
      try {
        const value = globalThis.localStorage?.getItem?.(STORAGE_KEY)
        return value && Object.hasOwn(locales, value) ? value : null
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
    const RTL_LOCALES = new Set(['ar', 'fa', 'he', 'ur'])
    const directionFor = (value) => (RTL_LOCALES.has(value) ? 'rtl' : 'ltr')
    const applyDocumentLocale = (value) => {
      const root = globalThis.document?.documentElement
      if (!root) return
      root.lang = value
      root.dir = directionFor(value)
    }
    applyDocumentLocale(locale)
    const listeners = new Set()

    const api = {
      get locale() { return locale },
      t: (key, params) => translate(locale, key, params),
      getLocale: () => locale,
      isRtl: () => directionFor(locale) === 'rtl',
      direction: () => directionFor(locale),
      availableLocales: () => Object.keys(locales),
      setLocale(next) {
        if (!Object.hasOwn(locales, next) || next === locale) return false
        locale = next
        storeLocale(next)
        applyDocumentLocale(next)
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

    return (_runtimeCtx) => api
  }
})
