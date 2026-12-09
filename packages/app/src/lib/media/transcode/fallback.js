import { extensionForMime } from '../presets.js'

/** ffmpeg arguments shared by the fallback transcoder. */
export function buildFfmpegArgs(target = {}) {
  const args = []
  if (target.maxWidth && target.maxHeight) {
    args.push('-vf', `scale='min(${target.maxWidth},iw)':'min(${target.maxHeight},ih)':force_original_aspect_ratio=decrease`)
  }
  if (target.videoBitrate) args.push('-b:v', String(target.videoBitrate))
  if (target.audioBitrate) args.push('-b:a', String(target.audioBitrate))
  return args
}

/**
 * Transcodes through an injected ffmpeg.wasm instance. The ~30 MB dependency
 * is intentionally not bundled; callers that ship it pass the loaded module.
 *
 * @param {Blob} file
 * @param {object} target
 * @param {{ ffmpeg?: { FS: Function, run: Function }, outputType?: string, extraArgs?: string[] }} [options]
 */
export async function transcodeWithFfmpeg(file, target, options = {}) {
  const { ffmpeg, outputType = 'video/webm', extraArgs = [] } = options
  if (!ffmpeg?.FS || typeof ffmpeg.run !== 'function') {
    throw new Error('ffmpeg.wasm is not loaded')
  }
  const inputName = `input.${extensionForMime(file.type)}`
  const outputName = `output.${extensionForMime(outputType)}`
  ffmpeg.FS('writeFile', inputName, new Uint8Array(await file.arrayBuffer()))
  try {
    await ffmpeg.run('-i', inputName, ...buildFfmpegArgs(target), ...extraArgs, outputName)
    const output = ffmpeg.FS('readFile', outputName)
    return { blob: new Blob([output.buffer], { type: outputType }), mimeType: outputType }
  } finally {
    ffmpeg.FS('unlink', inputName)
    try { ffmpeg.FS('unlink', outputName) } catch {}
  }
}
