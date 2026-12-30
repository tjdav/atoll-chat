import assert from 'node:assert/strict'
import { test } from 'node:test'

import { extractPendingCommandId, formatBotCommandResult } from '../src/lib/bot/command-result.js'

test('extracts pending bot command IDs from slash result cards', () => {
  assert.equal(extractPendingCommandId({
    cardData: {
      kind: 'bot_command_pending',
      rows: [
        { label: 'Bot', value: 'helper' },
        { label: 'Command ID', value: 'cmd_42' }
      ]
    }
  }), 'cmd_42')
  assert.equal(extractPendingCommandId({
    cardData: JSON.stringify({ kind: 'bot_command_pending', rows: [{ label: 'Command ID', value: 'cmd_json' }] })
  }), 'cmd_json')
  assert.equal(extractPendingCommandId({ cardData: { kind: 'other' } }), null)
  assert.equal(extractPendingCommandId({ type: 'local_message' }), null)
  assert.equal(extractPendingCommandId({ cardData: { kind: 'bot_command_pending', rows: [{ label: 'Command ID', value: '' }] } }), null)
})

test('formats durable command results as local message text', () => {
  assert.equal(formatBotCommandResult({ body: 'It is certain.' }), 'It is certain.')
  assert.equal(formatBotCommandResult({ text: 'Hello' }), 'Hello')
  assert.equal(formatBotCommandResult('plain'), 'plain')
  assert.equal(formatBotCommandResult({ result: { answer: 42 } }), '{"answer":42}')
  assert.equal(formatBotCommandResult({ answer: 42 }), '{"answer":42}')
  assert.equal(formatBotCommandResult({ error: 'failed' }), 'failed')
  assert.equal(formatBotCommandResult(null), '')
})
