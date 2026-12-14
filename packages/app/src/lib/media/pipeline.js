import { mediaPool } from './worker-pool.js'
import { resolvePreset } from './presets.js'
import { probe } from './probe.js'
import { transcodeImage } from './transcode/image.js'
import { transcodeVideo } from './transcode/video.js'
import { transcodeAudio } from './transcode/audio.js'
import { generateThumbnail } from './thumbnail.js'
import { extractPoster } from './poster.js'
import { stripMetadata } from './strip-metadata.js'
import { isAbortError, throwIfAborted } from './util.js'

const report = (onProgress, percent, stage) =>
  onProgress?.({ percent: Math.round(percent), stage })

/**
 * Runs a file through probe → transcode → metadata strip → thumbnail.
 *
 * Failures degrade to the original bytes (`quality: 'passthrough'`) instead of
 * blocking the upload; cancellation is the only fatal outcome.
 *
 * @param {File | Blob} file
 * @param {{ preset?: string | object, stripMetadata?: boolean, signal?: AbortSignal, onProgress?: Function }} [options]
 */
export async function processAttachment(file, options = {}) {
  const { preset = 'balanced', stripMetadata: shouldStrip = true, onProgress, signal } = options
  const target = resolvePreset(preset)
  throwIfAborted(signal)

  const meta = await probe(file, { signal })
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
    poster: null,
    quality: 'original'
  }

  if (meta.category === 'image') {
    try {
      const out = await transcodeImage(file, target, {
        signal,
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
        result.blob = await stripMetadata(result.blob, { signal })
      } catch (err) {
        if (isAbortError(err)) throw err
      }
    }
  } else if (meta.category === 'video') {
    try {
      const out = await transcodeVideo(file, target, {
        signal,
        onProgress: (event) => report(onProgress, 10 + event.percent * 0.5, event.stage)
      })
      Object.assign(result, {
        blob: out.blob,
        mimeType: out.mimeType,
        width: out.width ?? result.width,
        height: out.height ?? result.height,
        quality: 'transcoded'
      })
    } catch (err) {
      if (isAbortError(err)) throw err
      result.quality = 'passthrough'
    }
    result.poster = await extractPoster(result.blob, 1000, { signal }).catch((err) => {
      if (isAbortError(err)) throw err
      return null
    })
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
        result.blob = await stripMetadata(result.blob, { signal })
      } catch (err) {
        if (isAbortError(err)) throw err
      }
    }
  }

  if (meta.category !== 'file') {
    report(onProgress, 80, 'thumbnailing')
    try {
      result.thumbnail = await generateThumbnail(result.poster ?? result.blob, { signal })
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
