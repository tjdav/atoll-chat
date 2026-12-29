import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  nextPathFromSearch,
  onboardingRedirectUrl,
  redirectToNativeOnboardingIfNeeded,
  requiresNativeServerOnboarding,
  safeOnboardingNext
} from '../src/lib/native-onboarding.js'

const memoryStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial))
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: (key) => { values.delete(key) }
  }
}

const nativeScope = {
  Capacitor: { isNativePlatform: () => true },
  location: { origin: 'https://localhost', search: '' }
}

test('native onboarding is required only for a native shell without a remembered server', () => {
  assert.equal(requiresNativeServerOnboarding({
    scope: nativeScope,
    localStorage: memoryStorage()
  }), true)
  assert.equal(requiresNativeServerOnboarding({
    scope: nativeScope,
    localStorage: memoryStorage({ atoll_instance_origin: 'https://wake.atoll.chat' })
  }), false)
  assert.equal(requiresNativeServerOnboarding({
    scope: { location: { origin: 'https://atoll.chat' } },
    localStorage: memoryStorage()
  }), false)
})

test('onboarding next paths only accept local app routes', () => {
  assert.equal(safeOnboardingNext('/register/?invite=ABC#form'), '/register/?invite=ABC#form')
  assert.equal(safeOnboardingNext('/recover/'), '/recover/')
  assert.equal(safeOnboardingNext('/'), '')
  assert.equal(safeOnboardingNext('//evil.example/path'), '')
  assert.equal(safeOnboardingNext('https://evil.example/path'), '')
  assert.equal(safeOnboardingNext('/\\evil.example'), '')
  assert.equal(safeOnboardingNext('/api/v1/capabilities'), '')
  assert.equal(safeOnboardingNext('/ws/auth'), '')
  assert.equal(nextPathFromSearch('?next=%2Fregister%2F%3Finvite%3DABC'), '/register/?invite=ABC')
  assert.equal(nextPathFromSearch('?next=https%3A%2F%2Fevil.example%2F'), '')
})

test('onboarding redirects preserve the current auth route and skip when a server is remembered', () => {
  assert.equal(
    onboardingRedirectUrl({
      pathname: '/register/index.html',
      search: '?invite=ABC',
      hash: ''
    }),
    '/?next=%2Fregister%2Findex.html%3Finvite%3DABC'
  )
  assert.equal(onboardingRedirectUrl({ pathname: '/', search: '', hash: '' }), '/')

  const replacements = []
  const scope = {
    Capacitor: { isNativePlatform: () => true },
    location: {
      pathname: '/recover/index.html',
      search: '',
      hash: '',
      replace: (url) => replacements.push(url)
    }
  }
  assert.equal(redirectToNativeOnboardingIfNeeded({ scope, localStorage: memoryStorage() }), true)
  assert.deepEqual(replacements, ['/?next=%2Frecover%2Findex.html'])

  const remembered = {
    ...scope,
    location: { ...scope.location, replace: (url) => replacements.push(`remembered:${url}`) }
  }
  assert.equal(redirectToNativeOnboardingIfNeeded({
    scope: remembered,
    localStorage: memoryStorage({ atoll_instance_origin: 'https://wake.atoll.chat' })
  }), false)
  assert.equal(replacements.length, 1)
})
