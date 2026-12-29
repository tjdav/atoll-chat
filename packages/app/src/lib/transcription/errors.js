/**
 * Maps transcription pipeline failures to stable UI error classes and copy
 * keys. The raw exception stays out of user-facing text; it is only matched
 * here so the transcript card can explain what to do next.
 */

const PATTERNS = [
  {
    code: 'unavailable',
    messageKey: 'voice.transcribeUnavailable',
    match: /transcription_model_unavailable|model_unavailable|transcription_model_empty/i
  },
  {
    code: 'manifest',
    messageKey: 'voice.transcribeManifestError',
    match: /transcription_manifest_unavailable|manifest_http|transcription_model_load_failed/i
  },
  {
    code: 'audio',
    messageKey: 'voice.transcribeAudioFailed',
    match: /transcription_audio_|voice_attachment_unavailable/i
  },
  {
    code: 'memory',
    messageKey: 'voice.transcribeMemory',
    match: /bad_alloc|array buffer allocation failed|out of memory|allocation failed|not enough memory/i
  },
  {
    code: 'download',
    messageKey: 'voice.transcribeDownloadFailed',
    match: /transcription_model_download_failed|transcription_model_size_mismatch|model_download|network|failed to fetch|load failed/i
  },
  {
    code: 'audio',
    messageKey: 'voice.transcribeAudioFailed',
    match: /decode|audiocontext|notsupported|unsupported audio/i
  }
]

/**
 * @param {unknown} error
 * @returns {{ code: 'unavailable'|'manifest'|'download'|'audio'|'failed', messageKey: string }}
 */
export function classifyTranscriptionError(error) {
  const text = [
    typeof error === 'string' ? error : error?.code,
    typeof error === 'string' ? '' : error?.message,
    typeof error === 'string' ? '' : error?.name
  ].filter(Boolean).join(' ')
  for (const entry of PATTERNS) {
    if (entry.match.test(text)) return { code: entry.code, messageKey: entry.messageKey }
  }
  return { code: 'failed', messageKey: 'voice.transcribeError' }
}
