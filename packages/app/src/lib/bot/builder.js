/**
 * Pure helpers for the Capsule builder UI flow: telemetry consent validation,
 * engine response normalization, slot question handling, approval/preview
 * summaries, and deploy request validation.
 */

export const TELEMETRY_TIERS = Object.freeze(['ephemeral', 'match_only', 'intent_match'])

function nonEmptyObject (value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0)
}

export function validateTelemetrySelection ({ tier = 'ephemeral', consent = false, previewAcknowledged = false } = {}) {
  const normalized = tier || 'ephemeral'
  if (!TELEMETRY_TIERS.includes(normalized)) return 'invalid_telemetry_tier'
  if (normalized !== 'ephemeral' && !consent) return 'telemetry_consent_required'
  if (normalized === 'intent_match' && !previewAcknowledged) return 'telemetry_preview_not_acknowledged'
  return null
}

export function buildTelemetryPayload ({ tier = 'ephemeral', consent = false, previewAcknowledged = false } = {}) {
  const normalized = tier || 'ephemeral'
  if (normalized === 'ephemeral') return {}
  const payload = {
    telemetryTier: normalized,
    telemetryConsent: Boolean(consent)
  }
  if (normalized === 'intent_match') payload.telemetryPreviewAcknowledged = Boolean(previewAcknowledged)
  return payload
}

export function normalizeCandidates (result = {}) {
  const raw = Array.isArray(result.candidates) ? result.candidates : []
  return raw.map((candidate) => ({
    recipeId: candidate.recipeId ?? candidate.id ?? '',
    label: candidate.label ?? candidate.recipeId ?? candidate.id ?? '',
    description: candidate.description ?? '',
    version: candidate.version ?? null,
    confidence: typeof candidate.confidence === 'number' ? candidate.confidence : null,
    capabilities: Array.isArray(candidate.capabilities) ? [...candidate.capabilities] : []
  })).filter((candidate) => candidate.recipeId)
}

export function normalizeMatch (result = {}) {
  const recipe = result.recipe ?? null
  const kind = result.kind ?? 'refusal'
  const recipeId = result.recipeId ?? recipe?.id ?? null
  return {
    kind,
    recipeId,
    label: recipe?.label ?? recipeId ?? '',
    description: recipe?.description ?? '',
    version: recipe?.version ?? null,
    confidence: typeof result.confidence === 'number' ? result.confidence : null,
    capabilities: Array.isArray(recipe?.capabilities) ? [...recipe.capabilities] : [],
    refusalCode: result.refusal?.code ?? null,
    message: result.refusal?.message ?? result.message ?? '',
    candidates: normalizeCandidates(result)
  }
}

export function buildComposeRequest ({ intent, locale = null, match = null, recipeId = null, slots = null, telemetry = {} } = {}) {
  const chosenRecipe = recipeId || match?.recipeId || match?.recipe?.id || null
  return {
    intent: String(intent ?? '').trim(),
    ...(chosenRecipe ? { recipeId: chosenRecipe } : {}),
    ...(nonEmptyObject(slots) ? { slots } : {}),
    ...(locale ? { locale } : {}),
    ...(telemetry ?? {})
  }
}

export function slotQuestions (composeResult = {}) {
  if (composeResult?.kind !== 'needs_slots') return []
  const questions = Array.isArray(composeResult.slots) ? composeResult.slots : []
  return questions.map((slot) => ({
    name: slot.name,
    type: slot.type ?? 'string',
    question: slot.question ?? slot.name,
    hint: slot.hint ?? '',
    required: slot.required !== false,
    default: slot.default,
    options: Array.isArray(slot.options) ? [...slot.options] : []
  })).filter((slot) => slot.name)
}

function convertSlotValue (question, raw) {
  if (question.type === 'boolean') return Boolean(raw)
  if (question.type === 'number') {
    const value = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim())
    return Number.isFinite(value) ? value : NaN
  }
  if (question.type === 'select') return raw == null ? '' : String(raw)
  return raw == null ? '' : String(raw).trim()
}

export function collectSlotValues (questions = [], rawValues = {}) {
  const values = {}
  const errors = {}
  for (const question of questions) {
    const raw = rawValues[question.name]
    const missing = question.type !== 'boolean' && (raw === undefined || raw === null || String(raw).trim() === '')
    if (missing) {
      if (question.required) errors[question.name] = 'required'
      continue
    }
    const value = convertSlotValue(question, raw)
    if (question.type === 'number' && !Number.isFinite(value)) {
      errors[question.name] = 'number'
      continue
    }
    values[question.name] = value
  }
  return { values, errors, valid: Object.keys(errors).length === 0 }
}

export function summarizeComposition (composition = {}) {
  if (!composition || composition.kind !== 'composition') return null
  const recipe = composition.recipe ?? {}
  return {
    recipeId: composition.recipeId ?? recipe.id ?? '',
    label: recipe.label ?? composition.recipeId ?? '',
    description: recipe.description ?? '',
    version: composition.recipeVersion ?? recipe.version ?? '',
    capabilities: Array.isArray(composition.capabilities) ? [...composition.capabilities] : [],
    slots: composition.slots && typeof composition.slots === 'object' ? { ...composition.slots } : {},
    ui: composition.ui ?? null,
    operatorPolicy: composition.operatorPolicy ?? null,
    provenance: composition.provenance ?? null,
    draftId: composition.draftId ?? null
  }
}

export function buildPreviewRequest ({ draftId = null, composition = null, locale = null, telemetry = {} } = {}) {
  return {
    ...(draftId ? { draftId } : {}),
    ...(composition ? { composition } : {}),
    ...(locale ? { locale } : {}),
    ...(telemetry ?? {})
  }
}

export function summarizePreview (preview = {}) {
  if (!preview) return null
  const effects = Array.isArray(preview.effects) ? [...preview.effects] : []
  const stateDiffs = Array.isArray(preview.stateDiffs) ? [...preview.stateDiffs] : []
  return {
    kind: preview.kind ?? 'preview',
    synthetic: Boolean(preview.synthetic),
    sideEffects: Boolean(preview.sideEffects),
    trigger: preview.trigger ?? null,
    result: preview.result ?? null,
    suspended: Boolean(preview.suspended),
    effects,
    stateDiffs
  }
}

export function validateDeployment ({ composition = null, preview = null, approved = false, name = '' } = {}) {
  const errors = []
  if (!composition || composition.kind !== 'composition' || !composition.draftId) errors.push('composition_required')
  if (!approved) errors.push('approval_required')
  if (!preview || preview.kind !== 'preview') errors.push('preview_required')
  if (!String(name ?? '').trim()) errors.push('name_required')
  return { valid: errors.length === 0, errors }
}

export function buildDeployRequest ({ composition, name, handle = '', description = null, icon = null, approved = false, preview = null } = {}) {
  const validation = validateDeployment({ composition, preview, approved, name })
  if (!validation.valid) throw Object.assign(new Error(`invalid_deployment:${validation.errors.join(',')}`), { code: 'invalid_deployment', errors: validation.errors })
  return {
    name: String(name).trim(),
    ...(String(handle ?? '').trim() ? { handle: String(handle).trim() } : {}),
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
    draft_id: composition.draftId,
    approved_composition: composition
  }
}

const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/

function parseSemver (version) {
  const match = SEMVER_PATTERN.exec(String(version ?? '').trim())
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

export function suggestUpgradeVersion (existingVersions = []) {
  const versions = (Array.isArray(existingVersions) ? existingVersions : [])
    .map((entry) => typeof entry === 'string' ? entry : entry?.version)
    .map(parseSemver)
    .filter(Boolean)
  if (versions.length === 0) return '1.0.0'
  versions.sort((a, b) => (a.major - b.major) || (a.minor - b.minor) || (a.patch - b.patch))
  const max = versions[versions.length - 1]
  return `${max.major}.${max.minor + 1}.0`
}

export function validateUpgradeVersion (version, existingVersions = []) {
  const trimmed = String(version ?? '').trim()
  if (!trimmed) return 'version_required'
  if (!SEMVER_PATTERN.test(trimmed)) return 'version_invalid'
  const existing = new Set((Array.isArray(existingVersions) ? existingVersions : [])
    .map((entry) => typeof entry === 'string' ? entry : entry?.version)
    .map((value) => String(value ?? '').trim())
    .filter(Boolean))
  if (existing.has(trimmed)) return 'version_exists'
  return null
}

export function buildUiPreviewCompileRequest ({ composition = null, intent = '', recipeId = null, name = '', handle = '', locale = null, telemetry = {} } = {}) {
  return {
    preview: true,
    intent: String(intent ?? '').trim(),
    ...(String(name ?? '').trim() ? { name: String(name).trim() } : {}),
    ...(String(handle ?? '').trim() ? { handle: String(handle).trim() } : {}),
    ...(recipeId ? { recipeId } : {}),
    ...(nonEmptyObject(composition?.slots) ? { slots: composition.slots } : {}),
    ...(composition ? { composition } : {}),
    ...(locale ? { locale } : {}),
    ...(telemetry ?? {})
  }
}

export function buildInitialCompileRequest ({ capsuleId, name, handle, composition, intent, recipeId = null, locale = null, telemetry = {} } = {}) {
  return {
    capsuleId,
    ...(String(name ?? '').trim() ? { name: String(name).trim() } : {}),
    ...(String(handle ?? '').trim() ? { handle: String(handle).trim() } : {}),
    intent: String(intent ?? '').trim(),
    ...(recipeId ? { recipeId } : {}),
    ...(nonEmptyObject(composition?.slots) ? { slots: composition.slots } : {}),
    composition,
    ...(locale ? { locale } : {}),
    ...(telemetry ?? {})
  }
}

export function buildUpgradeCompileRequest ({ capsuleId, version, name, handle, composition, intent, recipeId = null, locale = null, telemetry = {} } = {}) {
  return {
    capsuleId,
    version: String(version ?? '').trim(),
    ...(String(name ?? '').trim() ? { name: String(name).trim() } : {}),
    ...(String(handle ?? '').trim() ? { handle: String(handle).trim() } : {}),
    intent: String(intent ?? '').trim(),
    ...(recipeId ? { recipeId } : {}),
    ...(nonEmptyObject(composition?.slots) ? { slots: composition.slots } : {}),
    composition,
    ...(locale ? { locale } : {}),
    ...(telemetry ?? {})
  }
}
