import { resolvePreset } from '../presets.js'
import { throwIfAborted } from '../util.js'

/** A format the current runtime cannot process without an extra codec or container. */
export class UnsupportedMediaError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UnsupportedMediaError'
  }
}

export function supportsWebCodecs(scope = globalThis) {
  return typeof scope.VideoEncoder === 'function' && typeof scope.VideoDecoder === 'function'
}

/**
 * Re-encodes video when a transcoder is injected. The app does not bundle a
 * demuxer/muxer, so by default this reports the capability as unsupported and
 * the pipeline keeps the original bytes (`quality: 'passthrough'`).
 *
 * @param {Blob} file
 * @param {string | object} [preset]
 * @param {{ signal?: AbortSignal, onProgress?: Function, transcode?: (file: Blob, target: object, options: object) => Promise<{ blob: Blob, mimeType: string, width?: number, height?: number }> }} [options]
 */
export async function transcodeVideo(file, preset, options = {}) {
  const { signal, onProgress, transcode } = options
  throwIfAborted(signal)
  if (typeof transcode !== 'function') {
    throw new UnsupportedMediaError('Video transcoding is unavailable without a demuxer/muxer')
  }
  const target = resolvePreset(preset).video
  onProgress?.({ percent: 10, stage: 'transcoding' })
  const result = await transcode(file, target, { onProgress, signal })
  throwIfAborted(signal)
  onProgress?.({ percent: 100, stage: 'transcoding' })
  return result
}
