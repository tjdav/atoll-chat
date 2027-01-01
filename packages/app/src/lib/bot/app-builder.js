/**
 * Pure helpers for the chat-style App builder. Keeps the conversational
 * step decisions and friendly copy mapping testable outside the component.
 */

export const STARTER_TEMPLATES = Object.freeze([
  Object.freeze({ key: 'bots.templateMagic8', descKey: 'bots.templateMagic8Desc', intent: 'magic 8 ball' }),
  Object.freeze({ key: 'bots.templateEcho', descKey: 'bots.templateEchoDesc', intent: 'echo a message' }),
  Object.freeze({ key: 'bots.templateHelper', descKey: 'bots.templateHelperDesc', intent: 'ask a person for help' })
])


export function starterTemplatesFromRecipes (recipes = []) {
  if (!Array.isArray(recipes)) return []
  return recipes
    .map((recipe) => {
      const id = String(recipe?.id ?? '').trim()
      const intents = Array.isArray(recipe?.intents)
        ? recipe.intents.map((intent) => String(intent ?? '').trim()).filter(Boolean)
        : []
      const intent = intents[0] ?? id.replace(/-/g, ' ').trim()
      const label = String(recipe?.label ?? id).trim()
      const description = String(recipe?.description ?? '').trim()
      return { id, intent, label, description }
    })
    .filter((entry) => entry.id && entry.intent && entry.label)
}

export function catalogRecipeFacets (recipes = []) {
  const categories = new Set()
  const tags = new Set()
  for (const recipe of Array.isArray(recipes) ? recipes : []) {
    if (!recipe || typeof recipe !== 'object') continue
    const category = String(recipe.category ?? '').trim()
    if (category) categories.add(category)
    if (Array.isArray(recipe.tags)) {
      for (const tag of recipe.tags) {
        const normalized = String(tag ?? '').trim()
        if (normalized) tags.add(normalized)
      }
    }
  }
  return {
    categories: [...categories].sort((a, b) => a.localeCompare(b)),
    tags: [...tags].sort((a, b) => a.localeCompare(b))
  }
}

export function filterCatalogRecipes (recipes = [], { category = '', tag = '' } = {}) {
  if (!Array.isArray(recipes)) return []
  return recipes.filter((recipe) => {
    if (!recipe || typeof recipe !== 'object') return false
    if (category && String(recipe.category ?? '').trim() !== category) return false
    if (tag) {
      const tags = Array.isArray(recipe.tags)
        ? recipe.tags.map((entry) => String(entry ?? '').trim()).filter(Boolean)
        : []
      if (!tags.includes(tag)) return false
    }
    return true
  })
}

export function categoryLabelKey (category) {
  const normalized = String(category ?? '').trim().toLowerCase()
  if (!normalized) return null
  if (!/^[a-z0-9-]+$/.test(normalized)) return null
  return `bots.category.${normalized}`
}

export const CAPABILITY_KEYS = Object.freeze({
  read_commands: 'bots.capability.read_commands',
  read_metadata: 'bots.capability.read_metadata',
  read_content: 'bots.capability.read_content',
  read_history: 'bots.capability.read_history',
  post_message: 'bots.capability.post_message',
  post_attachment: 'bots.capability.post_attachment',
  post_reaction: 'bots.capability.post_reaction',
  edit_message: 'bots.capability.edit_message',
  delete_message: 'bots.capability.delete_message',
  manage_state: 'bots.capability.manage_state',
  manage_schedules: 'bots.capability.manage_schedules',
  network_http: 'bots.capability.network_http',
  receive_webhooks: 'bots.capability.receive_webhooks',
  manage_surfaces: 'bots.capability.manage_surfaces',
  manage_sessions: 'bots.capability.manage_sessions',
  send_direct_messages: 'bots.capability.send_direct_messages',
  use_llm: 'bots.capability.use_llm',
  use_operator_queue: 'bots.capability.use_operator_queue'
})

export function capabilityDescriptionKey (code) {
  return CAPABILITY_KEYS[code] ?? null
}

export function permissionItems (capabilities = []) {
  const unique = [...new Set((Array.isArray(capabilities) ? capabilities : []).filter(Boolean))]
  return unique.map((code) => ({ code, key: capabilityDescriptionKey(code) }))
}

export function resolveMatchAction (match = null) {
  if (!match || typeof match !== 'object') return 'refusal'
  if (match.kind === 'match' && match.recipeId) return 'match'
  const candidates = Array.isArray(match.candidates) ? match.candidates : []
  if (match.kind === 'ambiguous' || candidates.length > 0) return 'choose'
  return 'refusal'
}

export function suggestAppName ({ summary = null, match = null } = {}) {
  const label = summary?.label ?? match?.label ?? ''
  return String(label).trim()
}

export function validateAppName (name) {
  return String(name ?? '').trim() ? null : 'name_required'
}

export function formatSlotAnswerSummary (questions = [], values = {}) {
  const parts = []
  for (const question of Array.isArray(questions) ? questions : []) {
    if (!question?.name) continue
    const raw = values?.[question.name]
    if (raw === undefined || raw === null || raw === '') continue
    const display = typeof raw === 'boolean' ? String(raw) : String(raw)
    parts.push(`${question.question || question.name}: ${display}`)
  }
  return parts.join(' · ')
}

export function nextStageAfterCompose (composeResult = {}) {
  if (composeResult?.kind === 'needs_slots') return 'options'
  if (composeResult?.kind === 'composition') return 'draft'
  return 'error'
}

export function formatTranscriptionProgress (event, t) {
  if (!event || typeof event !== 'object') return null
  if (event.stage === 'downloading') {
    const total = Number(event.totalBytes) || 0
    const loaded = Number(event.loadedBytes) || 0
    const base = t('bots.appBuilderPreparingSpeech')
    if (total > 0) {
      const percent = Math.max(0, Math.min(100, Math.round((loaded / total) * 100)))
      return `${base} ${percent}%`
    }
    return base
  }
  if (event.stage === 'loading') return t('bots.appBuilderPreparingSpeech')
  if (event.stage === 'transcribing') {
    const progress = Number(event.progress)
    const base = t('bots.appBuilderTranscribing')
    if (Number.isFinite(progress) && progress > 0) {
      const percent = Math.max(0, Math.min(100, Math.round(progress * 100)))
      return `${base} ${percent}%`
    }
    return base
  }
  return null
}
