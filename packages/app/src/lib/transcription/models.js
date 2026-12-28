/**
 * Local speech-to-text model configuration (client spec §11.9).
 *
 * All modes use Whisper ONNX model packages published through the server
 * model manifest. Fast uses Whisper Small; the multilingual/high-quality mode
 * defaults to Whisper Large v3 Turbo with an optional full Large v3 variant.
 */
export const FAST_COMPACT_MODELS = Object.freeze({
  base: Object.freeze({
    id: 'whisper-base',
    labelKey: 'settings.transcriptionModelFastCompact'
  }),
  tiny: Object.freeze({
    id: 'whisper-tiny',
    labelKey: 'settings.transcriptionModelFastMinimal'
  })
})

export const MULTILINGUAL_MODELS = Object.freeze({
  turbo: Object.freeze({
    id: 'whisper-large-v3-turbo',
    labelKey: 'settings.transcriptionModelTurbo'
  }),
  'large-v3': Object.freeze({
    id: 'whisper-large-v3',
    labelKey: 'settings.transcriptionModelLarge'
  })
})

export const TRANSCRIPTION_MODES = Object.freeze({
  fast: Object.freeze({
    id: 'whisper-small',
    labelKey: 'settings.transcriptionModeFast',
    language: 'auto'
  }),
  multilingual: Object.freeze({
    id: MULTILINGUAL_MODELS.turbo.id,
    labelKey: 'settings.transcriptionModeMultilingual',
    language: 'auto',
    variants: MULTILINGUAL_MODELS
  })
})

export const TRANSCRIPTION_MODE_ORDER = Object.freeze(['fast', 'multilingual'])

export const MULTILINGUAL_MODEL_ORDER = Object.freeze(['turbo', 'large-v3'])

export const DEFAULT_MULTILINGUAL_MODEL = 'turbo'

export const DEFAULT_TRANSCRIPTION_MODE = 'fast'

/**
 * Picks a smaller Fast model on memory-constrained devices so loading both
 * Whisper encoder/decoder sessions stays within the WebView memory budget.
 * Falls back to Whisper Small when the browser does not expose deviceMemory.
 */
export function fastModelIdForDevice(nav = globalThis.navigator) {
  const memory = Number(nav?.deviceMemory)
  const android = /Android/i.test(String(nav?.userAgent ?? ''))
  if (Number.isFinite(memory) && memory > 0) {
    if (memory <= 2 || (android && memory <= 4)) return FAST_COMPACT_MODELS.tiny.id
    if (memory <= 4) return FAST_COMPACT_MODELS.base.id
  }
  return TRANSCRIPTION_MODES.fast.id
}

export function isFastModelId(modelId) {
  return modelId === TRANSCRIPTION_MODES.fast.id ||
    modelId === FAST_COMPACT_MODELS.base.id ||
    modelId === FAST_COMPACT_MODELS.tiny.id
}

export const normalizeMultilingualModel = (variant) => (
  Object.prototype.hasOwnProperty.call(MULTILINGUAL_MODELS, variant)
    ? variant
    : DEFAULT_MULTILINGUAL_MODEL
)

export const normalizeMode = (mode) => {
  if (mode === 'accurate') return 'multilingual'
  return Object.prototype.hasOwnProperty.call(TRANSCRIPTION_MODES, mode)
    ? mode
    : DEFAULT_TRANSCRIPTION_MODE
}

export function variantForModelId(modelId) {
  for (const variant of MULTILINGUAL_MODEL_ORDER) {
    if (MULTILINGUAL_MODELS[variant].id === modelId) return variant
  }
  return null
}

export function modeForModelId(modelId, manifest = null) {
  if (isFastModelId(modelId)) return 'fast'
  for (const mode of TRANSCRIPTION_MODE_ORDER) {
    if (TRANSCRIPTION_MODES[mode].id === modelId) return mode
  }
  if (variantForModelId(modelId)) return 'multilingual'
  const defaultModel = manifest?.stt?.default_model
  return defaultModel && defaultModel === modelId ? DEFAULT_TRANSCRIPTION_MODE : null
}

export function targetModelId(mode, variant = DEFAULT_MULTILINGUAL_MODEL) {
  const resolvedMode = normalizeMode(mode)
  if (resolvedMode === 'multilingual') {
    return MULTILINGUAL_MODELS[normalizeMultilingualModel(variant)].id
  }
  return TRANSCRIPTION_MODES[resolvedMode].id
}

/**
 * Resolves a pipeline mode to its manifest entry and base URL.
 *
 * @param {{ stt?: { default_model?: string, base_url?: string, models?: Array<object> } }} manifest
 * @param {string} mode
 * @param {string} variant
 */
export function resolveModelForMode(manifest, mode, variant = DEFAULT_MULTILINGUAL_MODEL, { preferredFastId = null } = {}) {
  const resolvedMode = normalizeMode(mode)
  const stt = manifest?.stt ?? manifest ?? {}
  const models = Array.isArray(stt.models) ? stt.models : []
  const requestedId = targetModelId(resolvedMode, variant)
  let model = null
  if (resolvedMode === 'fast') {
    const fastCandidates = [
      preferredFastId,
      fastModelIdForDevice(),
      TRANSCRIPTION_MODES.fast.id,
      FAST_COMPACT_MODELS.base.id,
      FAST_COMPACT_MODELS.tiny.id
    ].filter(Boolean)
    for (const id of fastCandidates) {
      model = models.find((entry) => entry?.id === id)
      if (model) break
    }
  } else {
    model = models.find((entry) => entry?.id === requestedId)
  }
  // The optional Large v3 model may not be deployed yet; fall back to Turbo.
  if (!model && resolvedMode === 'multilingual' && normalizeMultilingualModel(variant) !== DEFAULT_MULTILINGUAL_MODEL) {
    const fallbackId = MULTILINGUAL_MODELS[DEFAULT_MULTILINGUAL_MODEL].id
    model = models.find((entry) => entry?.id === fallbackId)
  }
  if (!model && resolvedMode === DEFAULT_TRANSCRIPTION_MODE && stt.default_model) {
    model = models.find((entry) => entry?.id === stt.default_model)
  }
  if (!model) {
    throw new Error(`transcription_model_unavailable:${requestedId}`)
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
