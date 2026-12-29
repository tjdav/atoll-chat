const indexes = new Map()

const cacheKey = (roomId) => roomId ?? ''

export function getCachedAttachmentIndex(roomId) {
  return indexes.get(cacheKey(roomId)) ?? null
}

export function setCachedAttachmentIndex(roomId, index) {
  if (!index) return
  indexes.set(cacheKey(roomId), {
    media: Array.isArray(index.media) ? index.media : [],
    documents: Array.isArray(index.documents) ? index.documents : []
  })
}

export function clearCachedAttachmentIndex(roomId) {
  indexes.delete(cacheKey(roomId))
}
