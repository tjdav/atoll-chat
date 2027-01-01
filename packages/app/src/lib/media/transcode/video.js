import { resolvePreset } from '../presets.js'
import { throwIfAborted } from '../util.js'

/** A format the current runtime cannot process without an extra codec or container. */
export class UnsupportedMediaError extends Error {
  constructor (message) {
    super(message)
    this.name = 'UnsupportedMediaError'
  }
}

export function supportsWebCodecs (scope = globalThis) {
  return typeof scope.VideoEncoder === 'function' && typeof scope.VideoDecoder === 'function'
}

const even = (value) => {
  const n = Math.max(2, Math.round(Number(value) || 2))
  return n % 2 === 0 ? n : n - 1
}

/**
 * Re-encodes video to H.264/AAC MP4 with Mediabunny + WebCodecs.
 * Audio is copied when already MP4-compatible; incompatible audio falls back
 * to a video-only rendition so playback remains possible everywhere.
 *
 * @param {Blob} file
 * @param {object} target
 * @param {{ signal?: AbortSignal, onProgress?: Function, stripMetadata?: boolean, load?: () => Promise<object> }} [options]
 */
export async function transcodeVideoWithMediabunny (file, target, options = {}) {
  const { signal, onProgress, stripMetadata = true, load = () => import('mediabunny') } = options
  throwIfAborted(signal)
  const mediabunny = await load()
  const {
    Input,
    Output,
    Conversion,
    ALL_FORMATS,
    BlobSource,
    Mp4OutputFormat,
    BufferTarget
  } = mediabunny ?? {}
  if (!Input || !Output || !Conversion || !ALL_FORMATS || !BlobSource || !Mp4OutputFormat || !BufferTarget) {
    throw new UnsupportedMediaError('Mediabunny transcode APIs are unavailable')
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const inputVideo = await input.getPrimaryVideoTrack?.()
    if (!inputVideo) throw new UnsupportedMediaError('Video track is unavailable')
    let width = null
    let height = null
    try {
      width = Number(await inputVideo.getDisplayWidth?.()) || null
      height = Number(await inputVideo.getDisplayHeight?.()) || null
    } catch {}
    if (!width || !height) {
      width = Number(inputVideo.displayWidth) || null
      height = Number(inputVideo.displayHeight) || null
    }

    let inputAudio = null
    try {
      inputAudio = await input.getPrimaryAudioTrack?.() ?? null
    } catch {}
    let audioCodec = null
    if (inputAudio) {
      try {
        audioCodec = await inputAudio.getCodec?.() ?? null
      } catch {}
    }
    const audioPreservedAsIs = audioCodec === 'aac'

    const sourceWidth = Math.max(2, even(width))
    const sourceHeight = Math.max(2, even(height))
    const scale = Math.min(
      1,
      target.maxWidth ? target.maxWidth / sourceWidth : 1,
      target.maxHeight ? target.maxHeight / sourceHeight : 1
    )
    const outputWidth = Math.max(2, even(sourceWidth * scale))
    const outputHeight = Math.max(2, even(sourceHeight * scale))
    const resize = outputWidth !== width || outputHeight !== height

    const run = async ({ includeAudio }) => {
      const output = new Output({
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
        target: new BufferTarget()
      })
      const conversion = await Conversion.init({
        input,
        output,
        showWarnings: false,
        copy: { mode: 'preferred' },
        ...(stripMetadata ? { tags: {} } : {}),
        video: {
          codec: 'avc',
          ...(resize
            ? { width: outputWidth, height: outputHeight, fit: 'fill' }
            : {}),
          ...(target.videoBitrate ? { bitrate: target.videoBitrate } : {}),
          keyFrameInterval: 2,
          forceTranscode: true
        },
        audio: includeAudio
          ? (audioPreservedAsIs
              ? {}
              : {
                  codec: 'aac',
                  ...(target.audioBitrate ? { bitrate: target.audioBitrate } : {})
                })
          : { discard: true }
      })
      if (!conversion.isValid) {
        throw new UnsupportedMediaError('Video conversion configuration is not supported')
      }
      conversion.onProgress = (progress) => {
        onProgress?.({ percent: Math.round(Math.max(0, Math.min(1, progress)) * 100), stage: 'transcoding' })
      }
      const onAbort = () => { void conversion.cancel?.().catch?.(() => {}) }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      try {
        await conversion.execute()
      } finally {
        signal?.removeEventListener?.('abort', onAbort)
      }
      throwIfAborted(signal)
      const buffer = output.target?.buffer
      if (!buffer) throw new Error('Video conversion produced no output')
      return buffer
    }

    let buffer
    if (!inputAudio) {
      buffer = await run({ includeAudio: false })
    } else {
      try {
        buffer = await run({ includeAudio: true })
      } catch (error) {
        if (signal?.aborted) throw error
        buffer = await run({ includeAudio: false })
      }
    }

    return {
      blob: new Blob([buffer], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      width: outputWidth,
      height: outputHeight
    }
  } finally {
    try { await input.dispose?.() } catch {}
  }
}

/**
 * Re-encodes video when a transcoder is injected or WebCodecs + Mediabunny are
 * available. Unsupported runtimes throw so the pipeline keeps the original
 * bytes (`quality: 'passthrough'`).
 *
 * @param {Blob} file
 * @param {string | object} [preset]
 * @param {{ signal?: AbortSignal, onProgress?: Function, stripMetadata?: boolean, transcode?: (file: Blob, target: object, options: object) => Promise<{ blob: Blob, mimeType: string, width?: number, height?: number }>, load?: () => Promise<object> }} [options]
 */
export async function transcodeVideo (file, preset, options = {}) {
  const { signal, onProgress, stripMetadata = true, transcode, load } = options
  throwIfAborted(signal)
  const target = resolvePreset(preset).video
  onProgress?.({ percent: 10, stage: 'transcoding' })
  const run = typeof transcode === 'function'
    ? transcode
    : (supportsWebCodecs()
        ? (blob, videoTarget, runOptions) => transcodeVideoWithMediabunny(blob, videoTarget, { ...runOptions, stripMetadata, load })
        : null)
  if (!run) {
    throw new UnsupportedMediaError('Video transcoding requires WebCodecs and Mediabunny')
  }
  const result = await run(file, target, { onProgress, signal })
  throwIfAborted(signal)
  onProgress?.({ percent: 100, stage: 'transcoding' })
  return result
}
