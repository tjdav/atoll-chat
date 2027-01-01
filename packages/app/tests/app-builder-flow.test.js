import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  STARTER_TEMPLATES,
  capabilityDescriptionKey,
  catalogRecipeFacets,
  categoryLabelKey,
  filterCatalogRecipes,
  formatSlotAnswerSummary,
  formatTranscriptionProgress,
  nextStageAfterCompose,
  permissionItems,
  resolveMatchAction,
  starterTemplatesFromRecipes,
  suggestAppName,
  validateAppName
} from '../src/lib/bot/app-builder.js'
import { friendlyBotError } from '../src/lib/bot/error-copy.js'

test('app builder starter templates and capability descriptions are stable', () => {
  assert.deepEqual(STARTER_TEMPLATES.map((item) => item.intent), [
    'magic 8 ball',
    'echo a message',
    'ask a person for help'
  ])
  assert.equal(capabilityDescriptionKey('read_commands'), 'bots.capability.read_commands')
  assert.equal(capabilityDescriptionKey('unknown_capability'), null)
  assert.deepEqual(permissionItems(['read_commands', 'read_commands', 'post_message']), [
    { code: 'read_commands', key: 'bots.capability.read_commands' },
    { code: 'post_message', key: 'bots.capability.post_message' }
  ])
})

test('app builder routes matches, ambiguous candidates and refusals', () => {
  assert.equal(resolveMatchAction({ kind: 'match', recipeId: 'magic-8-ball' }), 'match')
  assert.equal(resolveMatchAction({ kind: 'ambiguous', candidates: [{ recipeId: 'a' }] }), 'choose')
  assert.equal(resolveMatchAction({ kind: 'match', candidates: [{ recipeId: 'a' }] }), 'choose')
  assert.equal(resolveMatchAction({ kind: 'refusal', candidates: [] }), 'refusal')
  assert.equal(resolveMatchAction(null), 'refusal')
})

test('app builder suggests names, validates input and summarizes option answers', () => {
  assert.equal(suggestAppName({ summary: { label: 'Magic 8-Ball' } }), 'Magic 8-Ball')
  assert.equal(suggestAppName({ match: { label: 'Echo' } }), 'Echo')
  assert.equal(suggestAppName({}), '')
  assert.equal(validateAppName('  '), 'name_required')
  assert.equal(validateAppName('My app'), null)
  assert.equal(formatSlotAnswerSummary(
    [
      { name: 'opening', question: 'Opening line' },
      { name: 'count', question: 'Count' },
      { name: 'enabled', question: 'Enabled' }
    ],
    { opening: 'Hi', count: 3, enabled: true, skipped: 'x' }
  ), 'Opening line: Hi · Count: 3 · Enabled: true')
})

test('app builder advances from compose results', () => {
  assert.equal(nextStageAfterCompose({ kind: 'needs_slots' }), 'options')
  assert.equal(nextStageAfterCompose({ kind: 'composition' }), 'draft')
  assert.equal(nextStageAfterCompose({ kind: 'refusal' }), 'error')
})

test('app builder formats local transcription progress and friendly errors', () => {
  const t = (key) => ({
    'bots.appBuilderPreparingSpeech': 'Preparing speech model…',
    'bots.appBuilderTranscribing': 'Transcribing on this device…'
  }[key] ?? key)
  assert.equal(formatTranscriptionProgress({ stage: 'downloading', loadedBytes: 50, totalBytes: 100 }, t), 'Preparing speech model… 50%')
  assert.equal(formatTranscriptionProgress({ stage: 'downloading' }, t), 'Preparing speech model…')
  assert.equal(formatTranscriptionProgress({ stage: 'loading' }, t), 'Preparing speech model…')
  assert.equal(formatTranscriptionProgress({ stage: 'transcribing', progress: 0.4 }, t), 'Transcribing on this device… 40%')
  assert.equal(formatTranscriptionProgress({ stage: 'transcribing' }, t), 'Transcribing on this device…')
  assert.equal(formatTranscriptionProgress(null, t), null)

  const i18n = {
    t: (key) => ({
      'bots.handleTaken': 'That handle is already in use.',
      'bots.appBuilderErrorGeneric': 'Something went wrong. Try again.'
    }[key] ?? key)
  }
  assert.equal(friendlyBotError(i18n, { code: 'handle_taken' }), 'That handle is already in use.')
  assert.equal(friendlyBotError(i18n, new Error('boom'), 'bots.appBuilderErrorGeneric'), 'Something went wrong. Try again.')
})


test('app builder maps catalog recipes into starter cards', () => {
  assert.deepEqual(starterTemplatesFromRecipes([
    {
      id: 'magic-8-ball',
      label: 'Boule magique',
      description: 'Répond aux questions par oui ou non.',
      intents: ['boule magique', 'boule magique 8']
    },
    { id: 'echo-command', label: 'Echo' },
    { id: 'empty', label: 'No intents' }
  ]), [
    {
      id: 'magic-8-ball',
      intent: 'boule magique',
      label: 'Boule magique',
      description: 'Répond aux questions par oui ou non.'
    },
    {
      id: 'echo-command',
      intent: 'echo command',
      label: 'Echo',
      description: ''
    },
    {
      id: 'empty',
      intent: 'empty',
      label: 'No intents',
      description: ''
    }
  ])
  assert.deepEqual(starterTemplatesFromRecipes(null), [])
})

test('catalog facets and filters support category and tag browsing', () => {
  const recipes = [
    { id: 'magic-8-ball', label: 'Magic 8-Ball', category: 'fun', tags: ['fortune', 'decision'] },
    { id: 'joke', label: 'Joke', category: 'fun', tags: ['joke', 'humor'] },
    { id: 'notes', label: 'Notes', category: 'utility', tags: ['notes', 'memory'] }
  ]
  assert.deepEqual(catalogRecipeFacets(recipes), {
    categories: ['fun', 'utility'],
    tags: ['decision', 'fortune', 'humor', 'joke', 'memory', 'notes']
  })
  assert.deepEqual(filterCatalogRecipes(recipes, { category: 'fun' }).map((r) => r.id), ['magic-8-ball', 'joke'])
  assert.deepEqual(filterCatalogRecipes(recipes, { tag: 'memory' }).map((r) => r.id), ['notes'])
  assert.deepEqual(
    filterCatalogRecipes(recipes, { category: 'fun', tag: 'joke' }).map((r) => r.id),
    ['joke']
  )
  assert.deepEqual(filterCatalogRecipes(recipes, { category: 'fun', tag: 'memory' }), [])
  assert.deepEqual(filterCatalogRecipes(null), [])
  assert.deepEqual(catalogRecipeFacets(null), { categories: [], tags: [] })
  assert.equal(categoryLabelKey('fun'), 'bots.category.fun')
  assert.equal(categoryLabelKey('bad key'), null)
})
