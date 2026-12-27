import { getActiveInstance, isNativeRuntime } from './instance.js'

export const ONBOARDING_NEXT_PARAM = 'next'

/** True when a native shell has not chosen an instance yet. */
export function requiresNativeServerOnboarding(options = {}) {
  return Boolean(isNativeRuntime(options.scope) && !getActiveInstance(options))
}

/** Accepts only same-app absolute paths as a post-onboarding destination. */
export function safeOnboardingNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return ''
  try {
    const base = 'https://atoll.local'
    const parsed = new URL(value, base)
    if (parsed.origin !== base) return ''
    if (parsed.pathname.startsWith('/api/') || parsed.pathname.startsWith('/ws/')) return ''
    if (parsed.pathname === '/' && !parsed.search && !parsed.hash) return ''
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return ''
  }
}

export function nextPathFromSearch(search = '') {
  try {
    return safeOnboardingNext(new URLSearchParams(search).get(ONBOARDING_NEXT_PARAM) ?? '')
  } catch {
    return ''
  }
}

export function onboardingRedirectUrl(location = globalThis.location) {
  const next = safeOnboardingNext(
    `${location?.pathname ?? '/'}${location?.search ?? ''}${location?.hash ?? ''}`
  )
  if (!next) return '/'
  return `/?${ONBOARDING_NEXT_PARAM}=${encodeURIComponent(next)}`
}

/**
 * Sends native shells to the onboarding screen when no server is remembered.
 * Returns true when a redirect was issued.
 */
export function redirectToNativeOnboardingIfNeeded(options = {}) {
  const scope = options.scope ?? globalThis
  if (!requiresNativeServerOnboarding({ ...options, scope })) return false
  scope.location?.replace?.(onboardingRedirectUrl(options.location ?? scope.location))
  return true
}
