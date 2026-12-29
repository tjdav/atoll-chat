import assert from 'node:assert/strict'
import { test } from 'node:test'

import { authErrorMessage, instanceErrorMessage } from '../src/lib/auth/errors.js'
import { classifyAuthError } from '../src/lib/auth/auth-client.js'
import { translate } from '../src/locales/index.js'

const i18n = { t: (key, params) => translate('en', key, params) }
const fr = { t: (key, params) => translate('fr', key, params) }

test('classifyAuthError preserves a stable error code for UI translation', () => {
  const unauthorized = classifyAuthError(401, { error: 'invalid_credentials' })
  assert.equal(unauthorized.kind, 'error')
  assert.equal(unauthorized.code, 'invalid_credentials')

  const limited = classifyAuthError(429, { error: 'rate_limited', retry_after: 90 })
  assert.equal(limited.kind, 'rate-limited')
  assert.equal(limited.code, 'rate_limited')
  assert.equal(limited.retryAfterSec, 90)

  const network = classifyAuthError(0, {}, new TypeError('Failed to fetch'))
  assert.equal(network.kind, 'network-error')
  assert.equal(network.code, null)
})

test('authErrorMessage maps known server codes to concise localized copy', () => {
  assert.equal(authErrorMessage({ code: 'invalid_credentials' }, i18n), 'Invalid username or password')
  assert.equal(authErrorMessage({ code: 'invalid_credentials' }, i18n, { invalidCredentialsKey: 'auth.invalidRecovery' }), 'Invalid username or recovery code')
  assert.equal(authErrorMessage({ code: 'username_taken' }, i18n), 'That username is already taken. Try another.')
  assert.equal(authErrorMessage({ code: 'oprf_disabled' }, i18n), 'Username lookup is unavailable on this server.')
  assert.equal(authErrorMessage({ code: 'account_disabled' }, i18n), 'This account has been disabled.')
  assert.equal(authErrorMessage({ code: 'altcha_required' }, i18n), 'Complete the verification check.')
  assert.equal(authErrorMessage({ code: 'recovery_failed' }, i18n), 'Invalid username or recovery code')
  assert.equal(authErrorMessage({ kind: 'network-error' }, i18n), 'Could not reach the server. Check your connection.')
  assert.equal(authErrorMessage({ kind: 'rate-limited' }, i18n), 'Too many attempts. Try again later.')
  assert.equal(authErrorMessage({ code: 'username_taken' }, fr), 'Ce nom d’utilisateur est déjà pris.')
})

test('authErrorMessage never echoes unknown or verbose server messages', () => {
  const verbose = new Error('invalid registration upload: deserialize failed at byte 42')
  assert.equal(
    authErrorMessage(verbose, i18n, { fallbackKey: 'auth.registrationFailed' }),
    'Could not create your account. Try again.'
  )
  assert.equal(
    authErrorMessage({ code: 'invalid json body: expected value' }, i18n, { fallbackKey: 'auth.inviteCheckFailed' }),
    'Could not check that invite code. Try again.'
  )
})

test('instanceErrorMessage maps invalid, island, custom-domain, and unreachable instances', () => {
  assert.equal(instanceErrorMessage({ code: 'invalid_instance' }, i18n), 'Enter a valid server domain or HTTPS address.')
  assert.equal(instanceErrorMessage({ code: 'instance_unreachable' }, i18n), 'Could not connect to that server.')
  assert.equal(instanceErrorMessage(new Error('Instance returned HTTP 500'), i18n), 'Could not connect to that server.')
  assert.equal(
    instanceErrorMessage({ code: 'island_invalid' }, i18n),
    'Enter an Atoll Chat island name using 3–30 lowercase letters, numbers, or hyphens.'
  )
  assert.equal(
    instanceErrorMessage({ code: 'island_reserved', message: "The Atoll Chat island name 'api' is reserved" }, i18n),
    "The Atoll Chat island name 'api' is reserved. Choose another island name."
  )
  assert.equal(
    instanceErrorMessage({ code: 'island_custom_hint' }, i18n),
    'Use the Custom domain tab for domains outside atoll.chat.'
  )
  assert.equal(
    instanceErrorMessage({ code: 'custom_invalid' }, i18n),
    'Enter an HTTPS domain such as chat.example.com.'
  )
  assert.equal(
    instanceErrorMessage({ code: 'loopback_disabled' }, i18n),
    'Localhost servers are only available in development via ?instance=http://localhost:PORT.'
  )
})
