import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_LOCALE, LOCALES, detectLocale, translate } from '../src/locales/index.js'
import i18nPlugin from '../src/plugins/i18n-plugin.js'

const isoContext = async () =>
  (await i18nPlugin.context(testContext({ config: { locales: LOCALES, defaultLocale: DEFAULT_LOCALE } })))(testContext({}))


test('translate interpolates and falls back to English', () => {
  assert.equal(translate('en', 'composer.readyToSend', { size: '1 KB' }), '1 KB · Ready to send')
  assert.equal(translate('fr', 'composer.readyToSend', { size: '1 KB' }), '1 KB · Prêt à envoyer')
  // Missing in French -> English fallback.
  assert.equal(translate('fr', 'app.name'), 'Atoll Chat')
  // Unknown key stays visible.
  assert.equal(translate('en', 'missing.key'), 'missing.key')
  // Unknown locale -> default.
  assert.equal(translate('xx', 'app.name'), 'Atoll Chat')
})

test('detectLocale matches the navigator prefix', () => {
  assert.equal(detectLocale({ language: 'fr-FR' }), 'fr')
  assert.equal(detectLocale({ languages: ['fr-CA', 'en'] }), 'fr')
  assert.equal(detectLocale({ language: 'de-DE' }), DEFAULT_LOCALE)
  assert.equal(detectLocale({}), DEFAULT_LOCALE)
  assert.deepEqual(Object.keys(LOCALES), ['en', 'fr'])
})

test('i18n plugin switches locale, notifies subscribers and honours abort', async () => {
  const i18n = await isoContext()
  i18n.setLocale('en')
  assert.equal(i18n.locale, 'en')
  assert.equal(i18n.t('composer.waitingForUpload'), 'Waiting for upload…')

  const seen = []
  const controller = new AbortController()
  i18n.subscribe((locale) => seen.push(locale), controller.signal)

  assert.equal(i18n.setLocale('xx'), false)
  assert.equal(i18n.setLocale('fr'), true)
  assert.equal(i18n.locale, 'fr')
  assert.equal(i18n.t('composer.waitingForUpload'), 'En attente de l’envoi…')
  assert.deepEqual(seen, ['fr'])

  controller.abort()
  assert.equal(i18n.setLocale('en'), true)
  assert.deepEqual(seen, ['fr'])
})

test('i18n plugin formats numbers, dates and relative time', async () => {
  const i18n = await isoContext()
  assert.equal(i18n.formatNumber(1234.5, { maximumFractionDigits: 0 }), '1,235')
  assert.match(
    i18n.formatDate(Date.UTC(2026, 0, 2), { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }),
    /2026/
  )
  assert.equal(i18n.formatRelativeTime(-2, 'day'), '2 days ago')
})

test('isomorphic context exposes live translations to getters', async () => {
  const factory = await i18nPlugin.context(testContext({ config: { locales: LOCALES, defaultLocale: DEFAULT_LOCALE } }))
  const getterCtx = factory(testContext({}))
  const clientCtx = factory(testContext({}))
  assert.equal(getterCtx, clientCtx, 'one api is shared by getters and client code')

  clientCtx.setLocale('en')
  assert.equal(getterCtx.t('app.name'), 'Atoll Chat')
  assert.equal(clientCtx.setLocale('fr'), true)
  assert.equal(getterCtx.t('composer.waitingForUpload'), 'En attente de l’envoi…')
  assert.equal(clientCtx.setLocale('en'), true)
})

test('the French catalog covers every English key except the brand', () => {
  const missing = Object.keys(LOCALES.en).filter((key) => !(key in LOCALES.fr))
  assert.deepEqual(missing, ['app.name'])
})
