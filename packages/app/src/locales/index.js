import en from './en.js'
import fr from './fr.js'

/** Locale catalogs. English is always the fallback. */
export const LOCALES = Object.freeze({ en, fr })
export const DEFAULT_LOCALE = 'en'

/** Best supported locale for a navigator-like object. */
export function detectLocale(navigatorRef = globalThis.navigator) {
  const preferred = String(navigatorRef?.languages?.[0] ?? navigatorRef?.language ?? DEFAULT_LOCALE)
  const base = preferred.toLowerCase().split('-')[0]
  return Object.hasOwn(LOCALES, base) ? base : DEFAULT_LOCALE
}

/** Look a key up with fallback and `{name}` interpolation. */
export function translate(locale, key, params) {
  const catalog = LOCALES[locale] ?? LOCALES[DEFAULT_LOCALE]
  let value = catalog[key] ?? LOCALES[DEFAULT_LOCALE][key] ?? key
  if (params) {
    for (const [name, replacement] of Object.entries(params)) {
      value = value.replaceAll(`{${name}}`, String(replacement))
    }
  }
  return value
}
