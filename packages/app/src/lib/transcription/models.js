/**
 * Local speech-to-text model configuration.
 *
 * TinyASR is the only transcription engine across native and web builds. Models
 * are per-language quantized packs published through the server model manifest.
 */
export const TRANSCRIPTION_MODES = Object.freeze({
  fast: Object.freeze({
    id: 'tinyasr-en-es-it-pt',
    labelKey: 'settings.transcriptionModels',
    language: 'auto'
  })
})

export const TRANSCRIPTION_MODE_ORDER = Object.freeze(['fast'])
export const DEFAULT_TRANSCRIPTION_MODE = 'fast'

export const MULTILINGUAL_MODELS = Object.freeze({})
export const MULTILINGUAL_MODEL_ORDER = Object.freeze([])
export const DEFAULT_MULTILINGUAL_MODEL = null

export const normalizeMultilingualModel = () => null

export const normalizeMode = () => DEFAULT_TRANSCRIPTION_MODE

export function isTinyAsrModel(model) {
  if (!model || typeof model !== 'object') return false
  if (typeof model.engine === 'string' && model.engine) return model.engine === 'tinyasr'
  return typeof model.id === 'string' && model.id.startsWith('tinyasr-')
}

export function tinyAsrModels(manifest) {
  const section = manifest?.stt ?? manifest ?? {}
  const models = Array.isArray(section.models) ? section.models : []
  return models.filter(isTinyAsrModel)
}

export function modelLanguages(model) {
  if (Array.isArray(model?.languages) && model.languages.length > 0) {
    return model.languages.map((code) => String(code).toLowerCase()).filter(Boolean)
  }
  if (typeof model?.id === 'string' && model.id.startsWith('tinyasr-')) {
    return model.id
      .slice('tinyasr-'.length)
      .split('-')
      .map((code) => code.toLowerCase())
      .filter(Boolean)
  }
  return []
}

export function findModelForLanguage(models, language) {
  const wanted = String(language || '').toLowerCase()
  if (!wanted || wanted === 'auto') return null
  for (const model of models) {
    const languages = modelLanguages(model)
    const match = languages.find((code) => code === wanted || code.split('-')[0] === wanted)
    if (match) return { model, language: match }
  }
  return null
}

export function variantForModelId() {
  return null
}

export function modeForModelId(modelId, manifest = null) {
  if (typeof modelId === 'string' && modelId.startsWith('tinyasr-')) return DEFAULT_TRANSCRIPTION_MODE
  const defaultModel = manifest?.stt?.default_model
  return defaultModel && defaultModel === modelId ? DEFAULT_TRANSCRIPTION_MODE : null
}

export function targetModelId() {
  return TRANSCRIPTION_MODES.fast.id
}

export function resolveModelForMode(manifest, _mode = 'fast', _variant = null) {
  const stt = manifest?.stt ?? manifest ?? {}
  const models = tinyAsrModels(manifest)
  const requestedId = targetModelId()
  const model = models.find((entry) => entry?.id === requestedId) ?? models[0]
  if (!model) throw new Error(`transcription_model_unavailable:${requestedId}`)
  if (!Array.isArray(model.files) || model.files.length === 0) {
    throw new Error(`transcription_model_empty:${model.id}`)
  }
  return {
    mode: DEFAULT_TRANSCRIPTION_MODE,
    model,
    baseUrl: stt.base_url || '/models/stt/v1/'
  }
}

export function alternateMode() {
  return null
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
