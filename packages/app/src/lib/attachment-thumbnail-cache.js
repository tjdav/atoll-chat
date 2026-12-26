import { blobCache } from './blob-cache.js'

export const thumbnailCacheKey = (id) => `${id}:thumbnail`

export const cacheAttachmentThumbnail = (id, bytes, mimeType = 'application/octet-stream') => {
  if (!id || !bytes) return null
  return blobCache.put(thumbnailCacheKey(id), bytes, mimeType)
}

export const cachedAttachmentThumbnail = (id) => {
  if (!id) return null
  return blobCache.get(thumbnailCacheKey(id))
}

export const cachedAttachmentThumbnailUrl = (id) => {
  if (!id) return null
  return blobCache.url(thumbnailCacheKey(id))
}

export const removeAttachmentThumbnail = (id) => {
  if (!id) return false
  return blobCache.remove(thumbnailCacheKey(id))
}
