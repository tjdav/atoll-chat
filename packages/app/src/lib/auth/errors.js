const AUTH_CODE_KEYS = Object.freeze({
  account_disabled: 'auth.accountDisabledError',
  altcha_required: 'auth.altchaRequired',
  invalid_altcha: 'auth.altchaError',
  username_taken: 'auth.usernameTaken',
  reregistration_required: 'auth.reregistrationRequired',
  oprf_disabled: 'auth.usernameUnavailable',
  blind_disabled: 'auth.usernameUnavailable',
  invalid_blinded: 'auth.usernameUnavailable',
  invite_not_found: 'auth.inviteNotFound',
  invite_expired: 'auth.inviteExpired',
  invite_revoked: 'auth.inviteRevoked',
  invite_exhausted: 'auth.inviteExhausted',
  'invalid or expired invite': 'auth.inviteInvalid',
  invalid_invite_ticket: 'auth.inviteInvalid'
})

const RECOVERY_CODE_KEYS = new Set([
  'recovery_failed',
  'invalid_recovery_code',
  'recovery_session_invalid'
])

export function authErrorMessage(err, i18n, options = {}) {
  const fallbackKey = options.fallbackKey ?? 'auth.genericError'
  const invalidCredentialsKey = options.invalidCredentialsKey ?? 'auth.invalidCredentials'
  if (err?.kind === 'network-error') return i18n.t('auth.networkError')
  if (err?.kind === 'rate-limited' || err?.status === 429) return i18n.t('auth.rateLimited')
  const code = String(err?.code ?? '').trim()
  if (code === 'invalid_credentials') return i18n.t(invalidCredentialsKey)
  if (RECOVERY_CODE_KEYS.has(code)) return i18n.t('auth.invalidRecovery')
  return i18n.t(AUTH_CODE_KEYS[code] ?? fallbackKey)
}

const INSTANCE_ERROR_KEYS = Object.freeze({
  invalid_instance: 'auth.instanceInvalid',
  island_invalid: 'auth.islandInvalid',
  island_reserved: 'auth.islandReserved',
  island_custom_hint: 'auth.islandCustomHint',
  custom_invalid: 'auth.customDomainInvalid',
  loopback_disabled: 'auth.loopbackDisabled'
})

export function instanceErrorMessage(err, i18n) {
  if (err?.code === 'island_reserved') {
    const slug = String(err.message ?? '').match(/'([^']+)'/)?.[1]
    if (slug) return i18n.t('auth.islandReserved', { island: slug })
  }
  return i18n.t(INSTANCE_ERROR_KEYS[err?.code] ?? 'auth.instanceUnreachable')
}
