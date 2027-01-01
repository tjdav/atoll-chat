import { resolvePreset } from '../presets.js'
import { isUniversalVideoProfile, VIDEO_OUTPUT_PROFILES } from '../video-codec-profiles.js'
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

const readTrackCodec = async (track) => {
  if (!track) return null
  try {
    const codec = await track.getCodec?.()
    return typeof codec === 'string' && codec ? codec : null
  } catch {
    return null
  }
}

const readTrackCanDecode = async (track) => {
  if (!track) return false
  if (typeof track.canDecode !== 'function') return true
  try {
    return Boolean(await track.canDecode())
  } catch {
    return false
  }
}

const readDimension = async (track, method, property) => {
  try {
    const value = Number(await track[method]?.())
    if (Number.isFinite(value) && value > 0) return value
  } catch {}
  const fallback = Number(track?.[property])
  return Number.isFinite(fallback) && fallback > 0 ? fallback : null
}

const discardReasonIsUser = (entry) => entry?.reason === 'discarded_by_user'
const isAudioTrack = (track) => track?.type === 'audio' || Boolean(track?.isAudioTrack?.())
const isVideoTrack = (track) => track?.type === 'video' || Boolean(track?.isVideoTrack?.())

/**
 * Re-encodes video with Mediabunny, negotiating an allowlisted container/codec
 * profile supported by the current runtime. Audio is copied when compatible
 * with the target profile or transcoded to its audio codec; audio is never
 * silently dropped when the source has audio. If the original is already a
 * universal H.264/AAC MP4 and primary mode cannot encode H.264/AAC, the
 * original is retained as primary while fallback variants remain possible.
 *
 * @param {Blob} file
 * @param {object} target
 * @param {{
 *   signal?: AbortSignal,
 *   onProgress?: Function,
 *   stripMetadata?: boolean,
 *   allowRetainedOriginal?: boolean,
 *   load?: () => Promise<object>
 * }} [options]
 */
export async function transcodeVideoWithMediabunny (file, target, options = {}) {
  const {
    signal,
    onProgress,
    stripMetadata = true,
    allowRetainedOriginal = true,
    load = () => import('mediabunny')
  } = options
  throwIfAborted(signal)
  const mediabunny = await load()
  const {
    Input,
    Output,
    Conversion,
    ALL_FORMATS,
    BlobSource,
    Mp4OutputFormat,
    WebMOutputFormat,
    BufferTarget,
    canEncodeVideo,
    canEncodeAudio
  } = mediabunny ?? {}
  if (
    !Input ||
    !Output ||
    !Conversion ||
    !ALL_FORMATS ||
    !BlobSource ||
    !Mp4OutputFormat ||
    !WebMOutputFormat ||
    !BufferTarget
  ) {
    throw new UnsupportedMediaError('Mediabunny transcode APIs are unavailable')
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const inputVideo = await input.getPrimaryVideoTrack?.()
    if (!inputVideo) throw new UnsupportedMediaError('Video track is unavailable')
    const width = await readDimension(inputVideo, 'getDisplayWidth', 'displayWidth')
    const height = await readDimension(inputVideo, 'getDisplayHeight', 'displayHeight')
    if (!width || !height) throw new UnsupportedMediaError('Video dimensions are unavailable')
    const sourceVideoCodec = await readTrackCodec(inputVideo)

    let inputMimeType = ''
    try {
      inputMimeType = String(await input.getMimeType?.() ?? '')
    } catch {}
    if (!inputMimeType) {
      try {
        inputMimeType = String(await input.getFormat?.()?.mimeType ?? '')
      } catch {}
    }
    const normalizedMime = inputMimeType.toLowerCase()
    const sourceContainer = normalizedMime.startsWith('video/mp4')
      ? 'mp4'
      : normalizedMime.startsWith('video/webm')
        ? 'webm'
        : null

    let inputAudio = null
    try {
      inputAudio = await input.getPrimaryAudioTrack?.() ?? null
    } catch {}
    const sourceAudioCodec = inputAudio ? await readTrackCodec(inputAudio) : null
    let sourceAudioChannels = null
    let sourceAudioSampleRate = null
    if (inputAudio) {
      try {
        const channels = Number(await inputAudio.getNumberOfChannels?.())
        if (Number.isFinite(channels) && channels > 0) sourceAudioChannels = channels
      } catch {}
      try {
        const sampleRate = Number(await inputAudio.getSampleRate?.())
        if (Number.isFinite(sampleRate) && sampleRate > 0) sourceAudioSampleRate = sampleRate
      } catch {}
    }

    const sourceUniversal = sourceContainer === 'mp4' &&
      sourceVideoCodec === 'avc' &&
      (!inputAudio || sourceAudioCodec === 'aac')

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

    const sourceVideoCanDecode = await readTrackCanDecode(inputVideo)
    const sourceAudioCanDecode = inputAudio ? await readTrackCanDecode(inputAudio) : false

    const canEncodeVideoCodec = async (codec) => {
      if (typeof canEncodeVideo !== 'function') return true
      try {
        return await canEncodeVideo(codec, {
          width: outputWidth,
          height: outputHeight,
          ...(target.videoBitrate ? { bitrate: target.videoBitrate } : {})
        })
      } catch {
        return false
      }
    }

    const canEncodeAudioCodec = async (codec) => {
      if (typeof canEncodeAudio !== 'function') return true
      try {
        return await canEncodeAudio(codec, {
          ...(sourceAudioChannels ? { numberOfChannels: sourceAudioChannels } : {}),
          ...(sourceAudioSampleRate ? { sampleRate: sourceAudioSampleRate } : {}),
          ...(target.audioBitrate ? { bitrate: target.audioBitrate } : {})
        })
      } catch {
        return false
      }
    }

    const profilePreservesAudio = async (profile) => {
      if (!inputAudio) return true
      if (sourceAudioCodec && sourceAudioCodec === profile.audioCodec) return true
      if (!sourceAudioCanDecode) return false
      return canEncodeAudioCodec(profile.audioCodec)
    }

    const profileIsSupported = async (profile) => {
      if (!sourceVideoCanDecode) return false
      if (!(await canEncodeVideoCodec(profile.videoCodec))) return false
      return profilePreservesAudio(profile)
    }

    const runConversion = async (profile) => {
      const Format = profile.container === 'mp4' ? Mp4OutputFormat : WebMOutputFormat
      const output = new Output({
        format: profile.container === 'mp4'
          ? new Format({ fastStart: 'in-memory' })
          : new Format(),
        target: new BufferTarget()
      })
      const copyAudio = Boolean(
        inputAudio &&
        sourceAudioCodec &&
        sourceAudioCodec === profile.audioCodec
      )
      const audioOptions = !inputAudio
        ? { discard: true }
        : copyAudio
          ? {}
          : {
              codec: profile.audioCodec,
              ...(target.audioBitrate ? { bitrate: target.audioBitrate } : {})
            }
      const conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        showWarnings: false,
        copy: { mode: 'preferred' },
        ...(stripMetadata ? { tags: {} } : {}),
        video: {
          codec: profile.videoCodec,
          ...(resize
            ? { width: outputWidth, height: outputHeight, fit: 'fill' }
            : {}),
          ...(target.videoBitrate ? { bitrate: target.videoBitrate } : {}),
          keyFrameInterval: 2,
          forceTranscode: true
        },
        audio: audioOptions
      })
      if (!conversion.isValid) {
        throw new UnsupportedMediaError(`Video conversion profile ${profile.id} is not supported`)
      }
      const discardedTracks = Array.isArray(conversion.discardedTracks) ? conversion.discardedTracks : []
      const audioDiscarded = Boolean(inputAudio) && discardedTracks.some((entry) => (
        !discardReasonIsUser(entry) && isAudioTrack(entry?.track)
      ))
      const videoDiscarded = discardedTracks.some((entry) => (
        !discardReasonIsUser(entry) && isVideoTrack(entry?.track)
      ))
      if (audioDiscarded || videoDiscarded) {
        throw new UnsupportedMediaError(`Video conversion profile ${profile.id} discarded a primary track`)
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

    const convertWithProfiles = async (profiles) => {
      for (const profile of profiles) {
        throwIfAborted(signal)
        if (!(await profileIsSupported(profile))) continue
        try {
          const buffer = await runConversion(profile)
          return { buffer, profile }
        } catch (error) {
          if (signal?.aborted || error?.name === 'AbortError') throw error
        }
      }
      return null
    }

    const retainedResult = (fallbackAvailable) => {
      const mimeType = sourceContainer === 'mp4'
        ? 'video/mp4'
        : sourceContainer === 'webm'
          ? 'video/webm'
          : (file.type || inputMimeType.split(';')[0] || 'video/mp4')
      return {
        blob: file,
        mimeType,
        width,
        height,
        videoCodec: sourceVideoCodec,
        audioCodec: inputAudio ? sourceAudioCodec : null,
        container: sourceContainer,
        profileId: sourceUniversal ? 'mp4-h264-aac' : null,
        retainedOriginal: true,
        fallbackAvailable: Boolean(fallbackAvailable)
      }
    }

    const probeFallbackAvailable = async (profiles) => {
      for (const profile of profiles) {
        if (await profileIsSupported(profile)) return true
      }
      return false
    }

    const universalProfile = VIDEO_OUTPUT_PROFILES.find(isUniversalVideoProfile)
    const fallbackProfiles = VIDEO_OUTPUT_PROFILES.filter((profile) => !isUniversalVideoProfile(profile))

    if (allowRetainedOriginal && sourceUniversal) {
      const converted = universalProfile
        ? await convertWithProfiles([universalProfile])
        : null
      if (converted) {
        return {
          blob: new Blob([converted.buffer], { type: converted.profile.mimeType }),
          mimeType: converted.profile.mimeType,
          width: outputWidth,
          height: outputHeight,
          videoCodec: converted.profile.videoCodec,
          audioCodec: inputAudio ? converted.profile.audioCodec : null,
          container: converted.profile.container,
          profileId: converted.profile.id,
          retainedOriginal: false,
          fallbackAvailable: false
        }
      }
      const fallbackAvailable = await probeFallbackAvailable(fallbackProfiles)
      return retainedResult(fallbackAvailable)
    }

    const converted = await convertWithProfiles(VIDEO_OUTPUT_PROFILES)
    if (!converted) {
      if (allowRetainedOriginal && sourceUniversal) return retainedResult(false)
      throw new UnsupportedMediaError('No compatible video output profile is supported')
    }
    return {
      blob: new Blob([converted.buffer], { type: converted.profile.mimeType }),
      mimeType: converted.profile.mimeType,
      width: outputWidth,
      height: outputHeight,
      videoCodec: converted.profile.videoCodec,
      audioCodec: inputAudio ? converted.profile.audioCodec : null,
      container: converted.profile.container,
      profileId: converted.profile.id,
      retainedOriginal: false,
      fallbackAvailable: false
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
 * @param {{
 *   signal?: AbortSignal,
 *   onProgress?: Function,
 *   stripMetadata?: boolean,
 *   allowRetainedOriginal?: boolean,
 *   transcode?: (file: Blob, target: object, options: object) => Promise<object>,
 *   load?: () => Promise<object>
 * }} [options]
 */
export async function transcodeVideo (file, preset, options = {}) {
  const {
    signal,
    onProgress,
    stripMetadata = true,
    allowRetainedOriginal = true,
    transcode,
    load
  } = options
  throwIfAborted(signal)
  const target = resolvePreset(preset).video
  onProgress?.({ percent: 10, stage: 'transcoding' })
  const run = typeof transcode === 'function'
    ? transcode
    : ((!load && !supportsWebCodecs())
        ? null
        : (blob, videoTarget, runOptions) => transcodeVideoWithMediabunny(blob, videoTarget, {
            ...runOptions,
            stripMetadata,
            allowRetainedOriginal,
            load
          }))
  if (!run) {
    throw new UnsupportedMediaError('Video transcoding requires WebCodecs and Mediabunny')
  }
  const result = await run(file, target, {
    onProgress,
    signal,
    stripMetadata,
    allowRetainedOriginal
  })
  throwIfAborted(signal)
  onProgress?.({ percent: 100, stage: 'transcoding' })
  return result
}
