/**
 * Bundled sticker pack loader (V2-123).
 *
 * The default pack ships with the app under public/stickers, so stickers work
 * offline and never need an upload: a message only carries the pack/sticker id.
 */

let cached = null

export function resetStickerCache () {
  cached = null
}

/**
 * Loads (and caches) the bundled pack manifest.
 *
 * @param {typeof fetch} [fetchImpl]
 * @param {string} [url]
 */
export async function loadStickerPack (fetchImpl = globalThis.fetch, url = '/stickers/manifest.json') {
  if (cached) return cached
  if (typeof fetchImpl !== 'function') return null
  try {
    const response = await fetchImpl(url)
    if (!response?.ok) return null
    const manifest = await response.json()
    if (!manifest || !Array.isArray(manifest.stickers)) return null
    cached = manifest
    return manifest
  } catch {
    return null
  }
}

/** Resolves a sticker reference against a manifest. */
export function findSticker (manifest, packId, stickerId) {
  if (!manifest || manifest.id !== packId) return null
  return manifest.stickers.find((sticker) => sticker.id === stickerId) ?? null
}
