import { expect, test } from '@playwright/test'

// The keystore VFS is exclusive per origin, so one project exercises it.
test.skip(({ viewport }) => viewport.width < 1400, 'keystore VFS is origin-exclusive')

const KEY = Array(32).fill(7)

test('the CoreCrypto keystore persists across reloads @security', async ({ page }) => {
  const run = (location) => page.evaluate(async ({ location, key }) => {
    const { probe } = await import('/assets/corecrypto-probe.js')
    try {
      return { ok: true, result: await probe(location, key) }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }, { location, key: KEY })

  await page.goto('/')

  const memory = await run(null)
  expect(memory.ok).toBe(true)
  expect(memory.result.created).toBe(true)

  const first = await run('probe.db')
  expect(first.ok).toBe(true)
  expect(first.result.existsBefore).toBe(false)

  await page.reload()
  const second = await run('probe.db')
  expect(second.ok).toBe(true)
  expect(second.result.existsBefore).toBe(true)

  await page.reload()
  const third = await run('probe.db')
  expect(third.ok).toBe(true)
  expect(third.result.existsBefore).toBe(true)
})
