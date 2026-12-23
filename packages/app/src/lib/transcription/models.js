/**
 * Local speech-to-text model configuration (client spec §11.9).
 *
 * Modes map to Moonshine (English) and Whisper (multilingual) ONNX model
 * packages published through the server model manifest.
 */
export const TRANSCRIPTION_MODES = Object.freeze({
  fast: Object.freeze({ id: 'moonshine-tiny', labelKey: 'settings.transcriptionModeFast', language: 'en' }),
  accurate: Object.freeze({ id: 'moonshine-small', labelKey: 'settings.transcriptionModeAccurate', language: 'en' }),
  multilingual: Object.freeze({ id: 'whisper-tiny', labelKey: 'settings.transcriptionModeMultilingual', language: 'auto' })
})

export const TRANSCRIPTION_MODE_ORDER = Object.freeze(['fast', 'accurate', 'multilingual'])

export const DEFAULT_TRANSCRIPTION_MODE = 'fast'

export const normalizeMode = (mode) =>
  Object.prototype.hasOwnProperty.call(TRANSCRIPTION_MODES, mode) ? mode : DEFAULT_TRANSCRIPTION_MODE

export function modeForModelId(modelId, manifest = null) {
  for (const mode of TRANSCRIPTION_MODE_ORDER) {
    if (TRANSCRIPTION_MODES[mode].id === modelId) return mode
  }
  const defaultModel = manifest?.stt?.default_model
  return defaultModel && defaultModel === modelId ? DEFAULT_TRANSCRIPTION_MODE : null
}

/**
 * Resolves a pipeline mode to its manifest entry and base URL.
 *
 * @param {{ stt?: { default_model?: string, base_url?: string, models?: Array<object> } }} manifest
 * @param {string} mode
 */
export function resolveModelForMode(manifest, mode) {
  const resolvedMode = normalizeMode(mode)
  const stt = manifest?.stt ?? manifest ?? {}
  const models = Array.isArray(stt.models) ? stt.models : []
  const config = TRANSCRIPTION_MODES[resolvedMode]
  let model = models.find((entry) => entry?.id === config.id)
  if (!model && resolvedMode === DEFAULT_TRANSCRIPTION_MODE && stt.default_model) {
    model = models.find((entry) => entry?.id === stt.default_model)
  }
  if (!model) {
    throw new Error(`transcription_model_unavailable:${config.id}`)
  }
  if (!Array.isArray(model.files) || model.files.length === 0) {
    throw new Error(`transcription_model_empty:${model.id}`)
  }
  return {
    mode: resolvedMode,
    model,
    baseUrl: stt.base_url || '/models/stt/v1/'
  }
}

export function alternateMode(mode) {
  const current = normalizeMode(mode)
  const index = TRANSCRIPTION_MODE_ORDER.indexOf(current)
  return TRANSCRIPTION_MODE_ORDER[(index + 1) % TRANSCRIPTION_MODE_ORDER.length]
}

export function manifestUrlFor(capabilities = null) {
  const base = capabilities?.stt_models_base_url
  if (!base) return '/models/manifest.json'
  try {
    const origin = globalThis.location?.href ?? 'http://localhost/'
    return new URL('/models/manifest.json', new URL(base, origin)).href
  } catch {
    return '/models/manifest.json'
  }
}
