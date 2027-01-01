import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildComposeRequest,
  buildDeployRequest,
  buildInitialCompileRequest,
  buildPreviewRequest,
  buildTelemetryPayload,
  buildUiPreviewCompileRequest,
  buildUpgradeCompileRequest,
  collectSlotValues,
  normalizeMatch,
  slotQuestions,
  summarizeComposition,
  summarizePreview,
  suggestUpgradeVersion,
  validateDeployment,
  validateTelemetrySelection,
  validateUpgradeVersion
} from '../src/lib/bot/builder.js'

const composition = {
  kind: 'composition',
  draftId: 'draft_1',
  recipeId: 'magic-8-ball',
  recipeVersion: '1.0.0',
  recipe: { label: 'Magic 8-Ball', description: 'Answers questions', capabilities: ['read_commands'] },
  slots: { openingLine: 'Hello' },
  capabilities: ['read_commands'],
  ui: { mode: 'generated' },
  operatorPolicy: null,
  provenance: { mode: 'recipe', engineVersion: '0.1.0' }
}

test('builder telemetry validates consent and preview acknowledgement', () => {
  assert.equal(validateTelemetrySelection({ tier: 'ephemeral' }), null)
  assert.equal(validateTelemetrySelection({ tier: 'match_only' }), 'telemetry_consent_required')
  assert.equal(validateTelemetrySelection({ tier: 'match_only', consent: true }), null)
  assert.equal(validateTelemetrySelection({ tier: 'intent_match', consent: true }), 'telemetry_preview_not_acknowledged')
  assert.equal(validateTelemetrySelection({ tier: 'intent_match', consent: true, previewAcknowledged: true }), null)
  assert.equal(validateTelemetrySelection({ tier: 'bogus' }), 'invalid_telemetry_tier')

  assert.deepEqual(buildTelemetryPayload({ tier: 'ephemeral', consent: true }), {})
  assert.deepEqual(buildTelemetryPayload({ tier: 'match_only', consent: true }), {
    telemetryTier: 'match_only',
    telemetryConsent: true
  })
  assert.deepEqual(buildTelemetryPayload({ tier: 'intent_match', consent: true, previewAcknowledged: true }), {
    telemetryTier: 'intent_match',
    telemetryConsent: true,
    telemetryPreviewAcknowledged: true
  })
})

test('builder normalizes match, refusal and ambiguous candidates', () => {
  const matched = normalizeMatch({
    kind: 'match',
    recipeId: 'echo-command',
    confidence: 0.8,
    recipe: { id: 'echo-command', label: 'Echo Command', description: 'Repeats text', capabilities: ['read_commands'] },
    candidates: [{ recipeId: 'echo-command', label: 'Echo Command', score: 4 }]
  })
  assert.equal(matched.kind, 'match')
  assert.equal(matched.recipeId, 'echo-command')
  assert.equal(matched.confidence, 0.8)
  assert.deepEqual(matched.capabilities, ['read_commands'])
  assert.equal(matched.candidates[0].recipeId, 'echo-command')

  const refused = normalizeMatch({
    kind: 'refusal',
    refusal: { code: 'no_match', message: 'Try again' },
    candidates: [{ id: 'magic-8-ball', label: 'Magic 8-Ball' }]
  })
  assert.equal(refused.refusalCode, 'no_match')
  assert.equal(refused.message, 'Try again')
  assert.equal(refused.candidates[0].recipeId, 'magic-8-ball')

  assert.deepEqual(normalizeMatch({ kind: 'ambiguous', candidates: [{}] }).candidates, [])
})

test('builder compose request carries selected recipe, slots and telemetry only when present', () => {
  assert.deepEqual(buildComposeRequest({ intent: '  echo hi ', telemetry: {} }), { intent: 'echo hi' })
  assert.deepEqual(buildComposeRequest({
    intent: 'echo hi',
    locale: 'fr',
    recipeId: 'echo-command',
    slots: { text: 'hi' },
    telemetry: { telemetryTier: 'match_only', telemetryConsent: true }
  }), {
    intent: 'echo hi',
    recipeId: 'echo-command',
    slots: { text: 'hi' },
    locale: 'fr',
    telemetryTier: 'match_only',
    telemetryConsent: true
  })
  assert.deepEqual(buildComposeRequest({ intent: 'echo', slots: {} }), { intent: 'echo' })
})

test('builder slot questions collect typed values and surfacing errors', () => {
  const questions = slotQuestions({
    kind: 'needs_slots',
    slots: [
      { name: 'openingLine', type: 'string', question: 'Opening line', required: true },
      { name: 'count', type: 'number', question: 'Count', required: true },
      { name: 'enabled', type: 'boolean', question: 'Enabled' },
      { name: 'choice', type: 'select', question: 'Choice', required: false, options: ['a', 'b'] }
    ]
  })
  assert.equal(questions.length, 4)
  assert.equal(questions[0].required, true)
  assert.equal(slotQuestions({ kind: 'composition' }).length, 0)

  const missing = collectSlotValues(questions, {})
  assert.equal(missing.valid, false)
  assert.deepEqual(missing.errors, { openingLine: 'required', count: 'required' })

  const badNumber = collectSlotValues(questions, { openingLine: 'Hi', count: 'many' })
  assert.equal(badNumber.errors.count, 'number')

  const valid = collectSlotValues(questions, { openingLine: ' Hi ', count: '3', enabled: true, choice: 'b' })
  assert.equal(valid.valid, true)
  assert.deepEqual(valid.values, { openingLine: 'Hi', count: 3, enabled: true, choice: 'b' })
})

test('builder summarizes composition/preview and gates deploy', () => {
  const summary = summarizeComposition(composition)
  assert.equal(summary.label, 'Magic 8-Ball')
  assert.equal(summary.draftId, 'draft_1')
  assert.deepEqual(summary.capabilities, ['read_commands'])
  assert.equal(summarizeComposition({ kind: 'needs_slots' }), null)

  const preview = summarizePreview({
    kind: 'preview',
    synthetic: true,
    sideEffects: false,
    trigger: 'shake',
    result: { type: 'text' },
    effects: [{ type: 'reply-local' }],
    stateDiffs: [{ key: 'x' }]
  })
  assert.equal(preview.trigger, 'shake')
  assert.equal(preview.effects.length, 1)
  assert.equal(preview.stateDiffs.length, 1)

  assert.deepEqual(buildPreviewRequest({ draftId: 'draft_1', telemetry: {} }), { draftId: 'draft_1' })

  assert.deepEqual(validateDeployment({ composition, preview: { kind: 'preview' }, approved: true, name: 'Ball' }), { valid: true, errors: [] })
  assert.deepEqual(validateDeployment({ name: '' }).errors, [
    'composition_required',
    'approval_required',
    'preview_required',
    'name_required'
  ])
  assert.throws(() => buildDeployRequest({ composition, preview: { kind: 'preview' }, approved: false, name: 'Ball' }), (err) => {
    return err.code === 'invalid_deployment' && err.errors.includes('approval_required')
  })
  assert.deepEqual(buildDeployRequest({
    composition,
    preview: { kind: 'preview' },
    approved: true,
    name: ' Magic Ball ',
    handle: ' magic-ball '
  }), {
    name: 'Magic Ball',
    handle: 'magic-ball',
    draft_id: 'draft_1',
    approved_composition: composition
  })
})

test('builder upgrade helpers suggest versions and validate uniqueness', () => {
  assert.equal(suggestUpgradeVersion([]), '1.0.0')
  assert.equal(suggestUpgradeVersion(['1.0.0']), '1.1.0')
  assert.equal(suggestUpgradeVersion([{ version: '1.2.3' }, { version: '2.0.0' }, { version: 'bad' }]), '2.1.0')
  assert.equal(validateUpgradeVersion('', []), 'version_required')
  assert.equal(validateUpgradeVersion('1.1', []), 'version_invalid')
  assert.equal(validateUpgradeVersion('1.1.0', ['1.0.0', '1.1.0']), 'version_exists')
  assert.equal(validateUpgradeVersion('1.1.0', ['1.0.0']), null)

  assert.deepEqual(buildUiPreviewCompileRequest({
    composition,
    intent: ' magic 8 ball ',
    recipeId: 'magic-8-ball',
    telemetry: { telemetryTier: 'match_only', telemetryConsent: true }
  }), {
    preview: true,
    intent: 'magic 8 ball',
    recipeId: 'magic-8-ball',
    slots: { openingLine: 'Hello' },
    composition,
    telemetryTier: 'match_only',
    telemetryConsent: true
  })
  assert.deepEqual(buildUiPreviewCompileRequest({
    composition,
    intent: 'magic 8 ball',
    recipeId: 'magic-8-ball',
    name: ' Magic 8-Ball ',
    handle: ' magic-8-ball '
  }), {
    preview: true,
    intent: 'magic 8 ball',
    name: 'Magic 8-Ball',
    handle: 'magic-8-ball',
    recipeId: 'magic-8-ball',
    slots: { openingLine: 'Hello' },
    composition
  })

  assert.deepEqual(buildUpgradeCompileRequest({
    capsuleId: 'cap_1',
    version: ' 1.1.0 ',
    name: ' Magic Ball ',
    handle: 'magic-ball',
    composition,
    intent: ' magic 8 ball ',
    recipeId: 'magic-8-ball',
    telemetry: { telemetryTier: 'match_only', telemetryConsent: true }
  }), {
    capsuleId: 'cap_1',
    version: '1.1.0',
    name: 'Magic Ball',
    handle: 'magic-ball',
    intent: 'magic 8 ball',
    recipeId: 'magic-8-ball',
    slots: { openingLine: 'Hello' },
    composition,
    telemetryTier: 'match_only',
    telemetryConsent: true
  })

  assert.deepEqual(buildInitialCompileRequest({
    capsuleId: 'cap_1',
    name: ' Magic Ball ',
    handle: 'magic-ball',
    composition,
    intent: ' magic 8 ball ',
    recipeId: 'magic-8-ball',
    telemetry: { telemetryTier: 'match_only', telemetryConsent: true }
  }), {
    capsuleId: 'cap_1',
    name: 'Magic Ball',
    handle: 'magic-ball',
    intent: 'magic 8 ball',
    recipeId: 'magic-8-ball',
    slots: { openingLine: 'Hello' },
    composition,
    telemetryTier: 'match_only',
    telemetryConsent: true
  })
})
