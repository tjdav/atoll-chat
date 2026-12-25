import { adjectives as oceanAdjectives, animals as oceanAnimals, places as oceanPlaces } from './wordlists/ocean.js'
import { adjectives as forestAdjectives, animals as forestAnimals, places as forestPlaces } from './wordlists/forest.js'

export const USERNAME_BANK_SIZE = 512
export const USERNAME_THEMES = Object.freeze({
  ocean: Object.freeze({ adjectives: oceanAdjectives, animals: oceanAnimals, places: oceanPlaces }),
  forest: Object.freeze({ adjectives: forestAdjectives, animals: forestAnimals, places: forestPlaces })
})

const randomInt = (max, randomSource) => {
  if (!Number.isInteger(max) || max <= 0) return 0
  const limit = Math.floor(0x100000000 / max) * max
  const buf = new Uint32Array(1)
  let value
  do {
    randomSource.getRandomValues(buf)
    value = buf[0]
  } while (value >= limit)
  return value % max
}

const pickDistinctPair = (list, randomSource) => {
  const first = randomInt(list.length, randomSource)
  let second = randomInt(list.length - 1, randomSource)
  if (second >= first) second += 1
  return [list[first], list[second]]
}

/**
 * Generate four-word + four-digit usernames: adjective-adjective-animal-place-NNNN.
 * Uniform selection uses rejection sampling to avoid modulo bias. Two adjectives
 * are drawn without replacement. Returns up to `count` unique candidates.
 */
export function generateUsernames (theme = 'ocean', count = 5, randomSource = globalThis.crypto) {
  const bank = USERNAME_THEMES[theme] ?? USERNAME_THEMES.ocean
  if (!randomSource?.getRandomValues) throw new Error('Secure random source unavailable')
  const total = Math.max(0, Math.floor(Number(count) || 0))
  const out = []
  const seen = new Set()
  let guard = 0
  const maxGuard = Math.max(100, total * 100)
  while (out.length < total && guard < maxGuard) {
    guard += 1
    const [first, second] = pickDistinctPair(bank.adjectives, randomSource)
    const animal = bank.animals[randomInt(bank.animals.length, randomSource)]
    const place = bank.places[randomInt(bank.places.length, randomSource)]
    const digits = String(1000 + randomInt(9000, randomSource))
    const candidate = `${first}-${second}-${animal}-${place}-${digits}`
    if (seen.has(candidate)) continue
    seen.add(candidate)
    out.push(candidate)
  }
  return out
}
