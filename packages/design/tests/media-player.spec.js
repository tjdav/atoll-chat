import { expect, test } from '@playwright/test'

test('media player demo uses the shared Solar transport in all tones', async ({ page }) => {
  await page.goto('/4-12-3-media-player/')
  const players = page.locator('ui-media-player')
  await expect(players).toHaveCount(4)
  await expect(page.locator('ui-media-player audio[controls], ui-media-player video[controls]')).toHaveCount(0)

  const playButtons = page.locator('ui-media-player [data-action="player-play"]')
  await expect(playButtons).toHaveCount(4)
  await expect(playButtons.first().locator('ui-icon')).toHaveAttribute('name', 'play')
  await expect(playButtons.first().locator('ui-icon')).toHaveAttribute('variant', 'bold-duotone')
  await expect(page.locator('ui-media-player [data-action="player-mute"]:visible ui-icon')).toHaveCount(3)
  await expect(page.locator('ui-media-player[compact] [data-action="player-mute"]').first()).toBeHidden()
  await expect(page.locator('ui-media-player[compact] [data-action="player-fullscreen"]').first()).toBeHidden()
  await expect(page.locator('ui-media-player .ui-player__mark:visible ui-icon')).toHaveCount(2)
  await expect(page.locator('ui-media-player [data-action="player-fullscreen"]:visible')).toHaveCount(1)
  await expect(page.locator('ui-media-player [data-action="player-fullscreen"]:visible ui-icon')).toHaveAttribute('name', 'maximize-square')

  const sizes = await playButtons.evaluateAll((buttons) => buttons.map((button) => {
    const rect = button.getBoundingClientRect()
    return { width: rect.width, height: rect.height }
  }))
  for (const size of sizes) {
    expect(size.width).toBeGreaterThanOrEqual(44)
    expect(size.height).toBeGreaterThanOrEqual(44)
  }

  const seek = page.locator('ui-media-player .ui-player__seek').first()
  await expect(seek).toHaveAttribute('aria-label', 'Seek')
  await expect(page.locator('ui-media-player .ui-player__time').first()).toHaveText('0:00 / 3:00')
})
