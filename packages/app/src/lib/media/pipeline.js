import { mediaPool } from './worker-pool.js'
import { resolvePreset } from './presets.js'
import { probe } from './probe.js'
import { transcodeImage } from './transcode/image.js'
import { transcodeVideo } from './transcode/video.js'
import { transcodeAudio } from './transcode/audio.js'
import { generateThumbnail } from './thumbnail.js'
import { extractPoster } from './poster.js'
import { extractMetadataThumbnails } from './metadata-thumbnail.js'
import { stripMetadata } from './strip-metadata.js'
import { isAbortError, throwIfAborted } from './util.js'

const report = (onProgress, percent, stage) =>
  onProgress?.({ percent: Math.round(percent), stage })

const VIDEO_POSTER_TIMES_MS = [1000, 0]

/**
 * Runs a file through probe → transcode → metadata strip → thumbnail.
 *
 * Video thumbnails prefer embedded cover/poster art from the container
 * metadata, then fall back to a generated poster frame. Failures degrade to
 * the original bytes (`quality: 'passthrough'`) instead of blocking the
 * upload; cancellation is the only fatal outcome.
 *
 * @param {File | Blob} file
 * @param {{
 *   preset?: string | object,
 *   stripMetadata?: boolean,
 *   signal?: AbortSignal,
 *   onProgress?: Function,
 *   documentRef?: Document,
 *   createBitmap?: typeof createImageBitmap,
 *   extractMetadataThumbnails?: typeof extractMetadataThumbnails,
 *   extractPoster?: typeof extractPoster,
 *   generateThumbnail?: typeof generateThumbnail
 * }} [options]
 */
export async function processAttachment(file, options = {}) {
  const {
    preset = 'balanced',
    stripMetadata: shouldStrip = true,
    onProgress,
    signal,
    documentRef,
    createBitmap,
    extractMetadataThumbnails: extractMetadataThumbnailsFn = extractMetadataThumbnails,
    extractPoster: extractPosterFn = extractPoster,
    generateThumbnail: generateThumbnailFn = generateThumbnail
  } = options
  const target = resolvePreset(preset)
  throwIfAborted(signal)

  const meta = await probe(file, { signal, documentRef, createBitmap })
  report(onProgress, 5, 'probing')

  const result = {
    category: meta.category,
    mimeType: meta.mimeType,
    size: meta.size ?? file.size,
    width: meta.width ?? null,
    height: meta.height ?? null,
    duration: meta.duration ?? null,
    blob: file,
    thumbnail: null,
    thumbnailMimeType: null,
    thumbnailSource: null,
    poster: null,
    quality: 'original',
    videoCodec: null,
    audioCodec: null,
    retainedOriginal: false,
    fallbackAvailable: false
  }

  let metadataThumbnails = []
  const thumbnailOptions = { signal, documentRef, createBitmap }

  if (meta.category === 'image') {
    try {
      const out = await transcodeImage(file, target, {
        signal,
        createBitmap,
        onProgress: (event) => report(onProgress, 10 + event.percent * 0.5, event.stage)
      })
      Object.assign(result, {
        blob: out.blob,
        mimeType: out.mimeType,
        width: out.width,
        height: out.height,
        quality: 'transcoded'
      })
    } catch (err) {
      if (isAbortError(err)) throw err
      result.quality = 'passthrough'
    }
    if (shouldStrip) {
      report(onProgress, 65, 'stripping')
      try {
        result.blob = await stripMetadata(result.blob, { signal, createBitmap })
      } catch (err) {
        if (isAbortError(err)) throw err
      }
    }
  } else if (meta.category === 'video') {
    // Read embedded cover/poster art from the original file before any
    // transcode could strip container metadata.
    try {
      metadataThumbnails = await extractMetadataThumbnailsFn(file, { signal }) ?? []
    } catch (err) {
      if (isAbortError(err)) throw err
      metadataThumbnails = []
    }
    try {
      const out = await transcodeVideo(file, target, {
        signal,
        stripMetadata: shouldStrip,
        onProgress: (event) => report(onProgress, 10 + event.percent * 0.5, event.stage)
      })
      Object.assign(result, {
        blob: out.blob,
        mimeType: out.mimeType,
        width: out.width ?? result.width,
        height: out.height ?? result.height,
        quality: out.retainedOriginal ? 'original' : 'transcoded',
        videoCodec: out.videoCodec ?? null,
        audioCodec: out.audioCodec ?? null,
        retainedOriginal: Boolean(out.retainedOriginal),
        fallbackAvailable: Boolean(out.fallbackAvailable)
      })
    } catch (err) {
      if (isAbortError(err)) throw err
      result.quality = 'passthrough'
    }
  } else if (meta.category === 'audio') {
    try {
      const out = await transcodeAudio(file, target, {
        signal,
        onProgress: (event) => report(onProgress, 10 + event.percent * 0.5, event.stage)
      })
      Object.assign(result, { blob: out.blob, mimeType: out.mimeType, quality: 'transcoded' })
    } catch (err) {
      if (isAbortError(err)) throw err
      result.quality = 'passthrough'
    }
    if (shouldStrip) {
      try {
        result.blob = await stripMetadata(result.blob, { signal, createBitmap })
      } catch (err) {
        if (isAbortError(err)) throw err
      }
    }
  }

  if (meta.category === 'video') {
    report(onProgress, 80, 'thumbnailing')
    for (const candidate of metadataThumbnails) {
      try {
        const thumb = await generateThumbnailFn(candidate.blob, thumbnailOptions)
        if (thumb) {
          result.thumbnail = thumb
          result.thumbnailMimeType = thumb.type || candidate.mimeType || 'image/webp'
          result.thumbnailSource = 'metadata'
          break
        }
      } catch (err) {
        if (isAbortError(err)) throw err
      }
    }

    if (!result.thumbnail) {
      for (const atTimeMs of VIDEO_POSTER_TIMES_MS) {
        throwIfAborted(signal)
        let poster = null
        try {
          poster = await extractPosterFn(result.blob, atTimeMs, { signal, documentRef })
        } catch (err) {
          if (isAbortError(err)) throw err
        }
        if (!poster) continue
        result.poster = poster
        try {
          const thumb = await generateThumbnailFn(poster, thumbnailOptions)
          if (thumb) {
            result.thumbnail = thumb
            result.thumbnailMimeType = thumb.type || poster.type || 'image/jpeg'
            result.thumbnailSource = 'poster'
            break
          }
        } catch (err) {
          if (isAbortError(err)) throw err
        }
      }
    }
  } else if (meta.category !== 'file') {
    report(onProgress, 80, 'thumbnailing')
    try {
      const thumb = await generateThumbnailFn(result.poster ?? result.blob, thumbnailOptions)
      if (thumb) {
        result.thumbnail = thumb
        result.thumbnailMimeType = thumb.type || 'image/webp'
        result.thumbnailSource = result.poster ? 'poster' : 'source'
      }
    } catch (err) {
      if (isAbortError(err)) throw err
    }
  }

  report(onProgress, 100, 'done')
  return result
}

/**
 * Processes files through the shared worker pool, preserving input order.
 *
 * @param {Iterable<File | Blob>} files
 * @param {{ onFileProgress?: (index: number, event: { percent: number, stage: string }) => void } & Parameters<typeof processAttachment>[1]} [options]
 */
export async function processAttachments(files, options = {}) {
  const list = [...files]
  const results = new Array(list.length)
  await Promise.all(list.map((file, index) => mediaPool.run(async () => {
    results[index] = await processAttachment(file, {
      ...options,
      onProgress: (event) => options.onFileProgress?.(index, event)
    })
  })))
  return results
}
