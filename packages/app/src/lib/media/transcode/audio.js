import { resolvePreset } from '../presets.js'
import { throwIfAborted } from '../util.js'
import { UnsupportedMediaError } from './video.js'

export function supportsAudioEncoder(scope = globalThis) {
  return typeof scope.AudioEncoder === 'function' && typeof scope.AudioDecoder === 'function'
}

/**
 * Re-encodes audio when a transcoder is injected. Without one the pipeline
 * keeps the original bytes and only strips container tags.
 *
 * @param {Blob} file
 * @param {string | object} [preset]
 * @param {{ signal?: AbortSignal, onProgress?: Function, transcode?: (file: Blob, target: object, options: object) => Promise<{ blob: Blob, mimeType: string }> }} [options]
 */
export async function transcodeAudio(file, preset, options = {}) {
  const { signal, onProgress, transcode } = options
  throwIfAborted(signal)
  if (typeof transcode !== 'function') {
    throw new UnsupportedMediaError('Audio transcoding is unavailable without an encoder/muxer')
  }
  const target = resolvePreset(preset).audio
  onProgress?.({ percent: 10, stage: 'transcoding' })
  const result = await transcode(file, target, { onProgress, signal })
  throwIfAborted(signal)
  onProgress?.({ percent: 100, stage: 'transcoding' })
  return result
}
