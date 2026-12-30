import { expect, test } from '@playwright/test'
import { attachStrictApiGuard, clickRail, ensureOwnerSession } from './helpers.js'

test('live curation documents and media list, detail, filter and delete from real attachments @curation @slow', async ({ page }) => {
  await ensureOwnerSession(page)
  // The media viewer overlay temporarily puts the attachment id in the route
  // id, and background components that read it as a room id fetch its
  // sessions. Tracked separately; unrelated to curation.
  const guard = attachStrictApiGuard(page, { allow: ['/sessions'] })

  await page.locator('[data-action="create-room"]').first().click()
  await page.locator('chat-room-create [data-testid="disclosure-trigger"]').click()
  await page.locator('chat-room-create ui-input[data-room-name] input').fill('Curation Room')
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

  // The media grid lists the shared document alongside the image.
  await clickRail(page, 'core.media')
  await expect(page.locator('media-grid-view')).toBeVisible()
  const docTile = page.locator('media-grid-view button.media-tile[data-kind="document"]')
  await expect(docTile).toHaveCount(1)
  await expect(docTile).toHaveAttribute('aria-label', /^File: curation-notes\.txt, /)
  await expect(page.locator('curation-media-grid [data-filter="all"]')).toHaveAttribute('data-active', 'true')

  // The Documents filter narrows the grid to documents only.
  await page.locator('curation-media-grid [data-filter="document"]').click()
  await expect(page.locator('media-grid-view button.media-tile')).toHaveCount(1)
  await expect(page.locator('media-grid-view button.media-tile[data-kind="document"]')).toBeVisible()
  await expect(page.locator('curation-media-grid [data-filter="document"]')).toHaveAttribute('data-active', 'true')

  // Opening a document tile renders the document detail in the media surface.
  await docTile.click()
  const documentDetail = page.locator('media-viewer-panel curation-document-detail')
  await expect(documentDetail).toBeVisible()
  await expect(documentDetail.locator('[data-doc-title="true"]')).toHaveText('curation-notes.txt')
  await expect(documentDetail.locator('.doc-detail__preview pre')).toHaveText(docText)
  await expect(documentDetail).toContainText('text/plain')

  // View in chat returns to the room.
  await documentDetail.locator('[data-action="open-in-chat"]').click()
  await expect(page.locator('chat-thread-view')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('id')).toBe(roomId)

  // Adding a local document from Media opens its detail.
  await clickRail(page, 'core.media')
  await page.locator('media-grid-view input[type="file"]').setInputFiles({
    name: 'local-doc.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Local curation document')
  })
  await expect(documentDetail.locator('[data-doc-title="true"]')).toHaveText('local-doc.md')
  await expect(documentDetail.locator('.doc-detail__preview pre')).toContainText('# Local curation document')

  // Deleting the local document asks for confirmation and returns to the grid without it.
  await documentDetail.locator('[data-action="delete-document"]').click()
  const deleteDialog = page.locator('ui-modal .ui-modal')
  await expect(deleteDialog).toBeVisible()
  await expect(deleteDialog).toContainText('Delete document?')
  await deleteDialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(page.locator('media-grid-view button.media-tile[data-kind="document"]')).toHaveCount(1)

  // Media grid shows the shared image and filters by kind.
  await expect(page.locator('curation-media-grid [data-filter="all"]')).toHaveAttribute('data-active', 'true')
  const mediaTile = page.locator('media-grid-view button.media-tile[data-kind="photo"]').first()
  await expect(mediaTile).toBeVisible()
  await expect(mediaTile).toHaveAttribute('aria-label', /Photo: curation-pixel\./)
  await expect(mediaTile).not.toContainText(/curation-pixel\./)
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

  // Re-open the media viewer and delete the image; the grid keeps the document.
  await clickRail(page, 'core.media')
  await expect(page.locator('media-grid-view button.media-tile').first()).toBeVisible()
  await page.locator('media-grid-view button.media-tile[data-kind="photo"]').first().click()
  await page.locator('curation-media-viewer [data-action="delete-media"]').click()
  const photoDeleteDialog = page.locator('ui-modal .ui-modal')
  await expect(photoDeleteDialog).toBeVisible()
  await photoDeleteDialog.locator('[data-modal-confirm]').click()
  await expect(page.locator('media-grid-view')).toBeVisible()
  await expect(page.locator('media-grid-view button.media-tile[data-kind="photo"]')).toHaveCount(0)
  await expect(page.locator('media-grid-view button.media-tile[data-kind="document"]')).toHaveCount(1)

  guard.assertClean()
})
