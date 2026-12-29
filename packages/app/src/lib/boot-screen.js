const PHRASE_KEYS = [
  'auth.bootCharting',
  'auth.bootLagoon',
  'auth.bootSand',
  'auth.bootCoconuts',
  'auth.bootCoral',
  'auth.bootWinds'
]
const PHRASE_FALLBACKS = [
  'Charting the atoll…',
  'Warming up the lagoon…',
  'Raking the sand…',
  'Counting the coconuts…',
  'Polishing the coral…',
  'Tuning the trade winds…'
]
const PHRASE_INTERVAL_MS = 2200
const PHRASE_FADE_MS = 140

/**
 * Drives the static boot screen markup present in the root login and app
 * pages: localizes its accessible label, rotates the playful status phrase,
 * and hides it once the page is ready.
 */
export function initBootScreen ({ i18n = null, signal } = {}) {
  const root = globalThis.document?.querySelector?.('[data-app-boot]')
  if (!root) return { hide () {} }
  const status = root.querySelector('[data-app-boot-status]')
  const translate = (key, fallback) => {
    const value = i18n?.t?.(key)
    return value && value !== key ? value : fallback
  }
  root.setAttribute('aria-label', translate('auth.loading', 'Loading…'))
  if (!status) return { hide () { root.hidden = true } }

  const reduced = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  let timer = null
  let fadeTimer = null
  let hidden = false
  let phraseIndex = 0

  const phraseAt = (index) => translate(
    PHRASE_KEYS[index],
    PHRASE_FALLBACKS[index]
  )
  const clearTimers = () => {
    if (timer) clearTimeout(timer)
    if (fadeTimer) clearTimeout(fadeTimer)
    timer = null
    fadeTimer = null
  }
  const setPhrase = (text) => {
    if (status.textContent !== text) status.textContent = text
  }
  const schedule = () => {
    if (hidden) return
    timer = setTimeout(rotate, PHRASE_INTERVAL_MS)
  }
  const rotate = () => {
    if (hidden) return
    phraseIndex = (phraseIndex + 1) % PHRASE_KEYS.length
    const next = phraseAt(phraseIndex)
    if (reduced) {
      setPhrase(next)
      schedule()
      return
    }
    status.dataset.fading = 'true'
    fadeTimer = setTimeout(() => {
      if (hidden) return
      setPhrase(next)
      status.dataset.fading = 'false'
      schedule()
    }, PHRASE_FADE_MS)
  }
  const cleanup = () => {
    hidden = true
    clearTimers()
    signal?.removeEventListener?.('abort', cleanup)
  }

  setPhrase(phraseAt(phraseIndex))
  schedule()
  signal?.addEventListener?.('abort', cleanup, { once: true })

  return {
    hide () {
      cleanup()
      root.hidden = true
      root.setAttribute('aria-hidden', 'true')
    }
  }
}
