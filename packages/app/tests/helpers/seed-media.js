const seedRoutes = new WeakMap()
let seedClock = Date.now()
const nextSeedTimestamp = () => {
  seedClock += 1000
  return seedClock
}

/**
 * Seeds encrypted attachments belonging to messages (the only kind shown in
 * curation surfaces now that local Add media is removed).
 */
export async function seedMessageAttachments(page, files, options = {}) {
  const { encryptAttachment, bytesToBase64Url } = await import('../../src/lib/c2sp.js')
  const roomId = options.roomId ?? 'general'
  const entries = []
  let ciphertexts = seedRoutes.get(page)
  if (!ciphertexts) {
    ciphertexts = new Map()
    seedRoutes.set(page, ciphertexts)
    await page.route(/\/api\/v1\/attachments\/([^/?]+)$/, async (route) => {
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop())
      const body = ciphertexts.get(id)
      if (!body) return route.fulfill({ status: 404, body: '' })
      await route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body
      })
    })
  }
  for (const [index, file] of files.entries()) {
    const id = file.id ?? `seed-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`
    const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer)
    const bytes = new Uint8Array(buffer)
    const mimeType = file.mimeType ?? 'application/octet-stream'
    const encrypted = await encryptAttachment(bytes, { purpose: 'message', roomId })
    const serverAttachmentId = file.serverAttachmentId ?? `serv-${id}`
    ciphertexts.set(serverAttachmentId, Buffer.from(encrypted.ciphertext))
    const thumbnailData = file.thumbnailData ?? (
      mimeType.startsWith('image/') ? `data:${mimeType};base64,${buffer.toString('base64')}` : null
    )
    entries.push({
      id,
      name: file.name,
      mimeType,
      size: bytes.byteLength,
      duration: file.duration ?? null,
      thumbnailData,
      thumbnailMimeType: thumbnailData ? mimeType : null,
      serverAttachmentId,
      inputKey: bytesToBase64Url(encrypted.inputKey),
      paddedSize: encrypted.paddedSize,
      roomId,
      messageId: file.messageId ?? `seed-msg-${id}`,
      sender: file.sender ?? 'You',
      createdAt: file.createdAt ?? nextSeedTimestamp()
    })
  }
  await page.evaluate(async (items) => {
    const ctx = document.querySelector('surface-host')._resolvedClientContext
    const userId = ctx.auth.session()?.user_id ?? '__anon__'
    const sqlite = await ctx.storage.openSqlite(userId)
    const curation = await ctx.storage.openCuration(userId)
    const roomIds = [...new Set(items.map((item) => item.roomId))]
    const now = Date.now()
    for (const roomId of roomIds) {
      await sqlite.repos.rooms.upsert({
        room_id: roomId,
        name: roomId,
        created_at: now,
        updated_at: now
      })
    }
    for (const item of items) {
      await sqlite.repos.messages.upsert({
        message_id: item.messageId,
        room_id: item.roomId,
        sender_id: 'user-test',
        sender_type: 'user',
        epoch: 0,
        seq: 0,
        content_type: 'application',
        ciphertext: new Uint8Array(),
        plaintext: item.name,
        reply_to: null,
        edit_of: null,
        edit_sequence: 0,
        send_state: 'sent',
        created_at: item.createdAt
      })
      await curation.put('attachments', item.id, item)
    }
  }, entries)
  if (options.reload !== false) {
    await page.reload()
    await page.waitForSelector('html[data-coralite-ready="true"]', { timeout: 15_000 })
    await page.waitForSelector('media-grid-view [data-ready="true"]', { timeout: 15_000 })
  }
  return entries
}
