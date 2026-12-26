import { expect, test } from '@playwright/test'
import { attachStrictApiGuard, clickRail, ensureOwnerSession } from './helpers.js'

test('live curation documents and media list, detail, filter and delete from real attachments @curation @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  // The media viewer overlay temporarily puts the attachment id in the route
  // id, and background components that read it as a room id fetch its
  // sessions. Tracked separately; unrelated to curation.
  const guard = attachStrictApiGuard(page, { allow: ['/sessions'] })

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create input[data-room-name]').fill('Curation Room')
  await page.locator('chat-room-create [data-modal-confirm]').click()
  await expect(page.locator('chat-room-create')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator('chat-thread-view')).toBeVisible({ timeout: 15_000 })
  const roomId = new URL(page.url()).searchParams.get('id')
  expect(roomId).toBeTruthy()

  // Send a real text document through the composer.
  const docText = 'Curation preview body text'
  const uploadDoc = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/rooms\/[^/]+\/attachments$/.test(res.url())
  )
  await page.locator('chat-composer-bar input[type="file"]').setInputFiles({
    name: 'curation-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(docText)
  })
  expect((await uploadDoc).status()).toBe(201)
  await page.locator('chat-composer-bar button[type="submit"]').click()
  await expect(page.locator('chat-thread-view [data-attachment-id]').last()).toContainText('curation-notes.txt')

  // Send a real image; the media pipeline renames it to avif/webp.
  const uploadImage = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/rooms\/[^/]+\/attachments$/.test(res.url())
  )
  await page.locator('chat-composer-bar input[type="file"]').setInputFiles({
    name: 'curation-pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    )
  })
  expect((await uploadImage).status()).toBe(201)
  await page.locator('chat-composer-bar button[type="submit"]').click()
  await expect(page.locator('chat-thread-view [data-attachment-id]').last()).toHaveAttribute('aria-label', /curation-pixel\./)

  // Documents list shows the shared text file in today's group.
  await clickRail(page, 'core.documents')
  await expect(page.locator('documents-list-view')).toBeVisible()
  await expect(page.locator('documents-list-view .docs-list-view__group').first()).toHaveText('Today')
  const docRow = page.locator('documents-list-view button.c-list-btn', { hasText: 'curation-notes.txt' })
  await expect(docRow).toBeVisible()

  // Search filters the list and reports an empty state for misses.
  await page.locator('curation-documents').locator('input').first().fill('does-not-exist')
  await expect(page.locator('documents-list-view util-empty-state')).toBeVisible()
  await page.locator('curation-documents').locator('input').first().fill('curation-notes')
  await expect(docRow).toBeVisible()

  // Document detail renders the cached text preview and metadata.
  await docRow.click()
  await expect(page.locator('document-detail-view')).toBeVisible()
  await expect(page.locator('document-detail-view [data-doc-title="true"]')).toHaveText('curation-notes.txt')
  await expect(page.locator('document-detail-view .doc-detail__preview pre')).toHaveText(docText)
  await expect(page.locator('document-detail-view')).toContainText('text/plain')

  // View in chat returns to the room.
  await page.locator('curation-document-detail [data-action="open-in-chat"]').click()
  await expect(page.locator('chat-thread-view')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('id')).toBe(roomId)

  // Adding a local document from the documents view opens its detail.
  await clickRail(page, 'core.documents')
  await expect(page.locator('documents-list-view')).toBeVisible()
  await page.locator('documents-list-view input[type="file"]').setInputFiles({
    name: 'local-doc.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Local curation document')
  })
  await expect(page.locator('document-detail-view [data-doc-title="true"]')).toHaveText('local-doc.md')
  await expect(page.locator('document-detail-view .doc-detail__preview pre')).toContainText('# Local curation document')

  // Deleting the local document returns to the list without it.
  await page.locator('curation-document-detail [data-action="delete-document"]').click()
  await expect(page.locator('documents-list-view')).toBeVisible()
  await expect(page.locator('documents-list-view button.c-list-btn', { hasText: 'local-doc.md' })).toHaveCount(0)
  await expect(page.locator('documents-list-view button.c-list-btn', { hasText: 'curation-notes.txt' })).toBeVisible()

  // Media grid shows the shared image and filters by kind.
  await clickRail(page, 'core.media')
  await expect(page.locator('media-grid-view')).toBeVisible()
  const mediaTile = page.locator('media-grid-view button.media-tile').first()
  await expect(mediaTile).toBeVisible()
  await expect(mediaTile).toHaveAttribute('aria-label', /Photo: curation-pixel\./)
  await expect(mediaTile).not.toContainText(/curation-pixel\./)
  await expect(page.locator('curation-media-grid [data-filter="all"]')).toHaveAttribute('data-active', 'true')
  await page.locator('curation-media-grid [data-filter="video"]').click()
  await expect(page.locator('media-grid-view util-empty-state')).toBeVisible()
  await expect(page.locator('curation-media-grid [data-filter="video"]')).toHaveAttribute('data-active', 'true')
  await page.locator('media-grid-view util-empty-state button.util-empty__action').click()
  await expect(page.locator('media-grid-view button.media-tile').first()).toHaveAttribute('aria-label', /Photo: curation-pixel\./)

  // Opening the tile shows the media viewer with preview, zoom and room link.
  await mediaTile.click()
  await expect(page.locator('media-viewer-panel')).toBeVisible()
  await expect(page.locator('media-viewer-panel [data-media-title="true"]')).toContainText(/curation-pixel\./)
  await expect(page.locator('media-viewer-panel img.media-viewer__preview:not([hidden])')).toBeVisible()
  await expect(page.locator('media-viewer-panel')).toContainText(/image\/(webp|avif)/)
  await expect(page.locator('curation-media-viewer [data-counter="true"]')).toHaveText('1 of 1')
  await expect(page.locator('curation-media-viewer [data-action="close-viewer"]')).toBeVisible()
  await expect(page.locator('curation-media-viewer .media-viewer__thumb[aria-current="true"]')).toHaveCount(1)
  await page.locator('curation-media-viewer [data-action="zoom-in"]').click()
  await expect(page.locator('curation-media-viewer [data-zoom-label="true"]')).toHaveText('1.5×')

  // Open in chat navigates back to the source room.
  await page.locator('curation-media-viewer [data-action="open-media-chat"]').click()
  await expect(page.locator('chat-thread-view')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('id')).toBe(roomId)

  // Re-open the media viewer and delete the item; the grid no longer lists it.
  await clickRail(page, 'core.media')
  await expect(page.locator('media-grid-view button.media-tile').first()).toBeVisible()
  await page.locator('media-grid-view button.media-tile').first().click()
  await page.locator('curation-media-viewer [data-action="delete-media"]').click()
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(page.locator('media-grid-view util-empty-state')).toBeVisible()

  guard.assertClean()
})
