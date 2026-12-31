import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  argsFromSchema,
  botCommandAllowedForRole,
  buildBotSlashCommands,
  createBotSlashHandler
} from '../src/lib/bot/slash-commands.js'

test('argsFromSchema maps JSON schema properties and role filters are enforced', () => {
  const args = argsFromSchema({
    type: 'object',
    required: ['count'],
    properties: {
      count: { type: 'integer', description: 'Number of dice' },
      mode: { type: 'string', enum: ['fast', 'slow'] },
      loud: { type: 'boolean' }
    }
  })
  assert.deepEqual(args, [
    { name: 'count', type: 'number', required: true, description: 'Number of dice' },
    { name: 'mode', type: 'select', required: false, options: ['fast', 'slow'] },
    { name: 'loud', type: 'boolean', required: false }
  ])

  assert.equal(botCommandAllowedForRole({ requiredRole: 'member' }, 'member'), true)
  assert.equal(botCommandAllowedForRole({ requiredRole: 'member' }, 'owner'), true)
  assert.equal(botCommandAllowedForRole({ requiredRole: 'moderator' }, 'member'), false)
  assert.equal(botCommandAllowedForRole({ invocableBy: ['owner', 'admin'] }, 'admin'), true)
  assert.equal(botCommandAllowedForRole({ invocableBy: ['owner'] }, 'member'), false)
})

test('buildBotSlashCommands namespaces commands per handle and filters by role', () => {
  const bots = [
    {
      botId: 'bot_1',
      handle: 'magic-8-ball',
      commands: [
        { name: 'shake', description: 'Shake the ball', argsSchema: { type: 'object', properties: { question: { type: 'string' } } } },
        { name: 'admin-reset', requiredRole: 'owner', description: 'Reset' }
      ]
    },
    { botId: 'bot_2', handle: '', commands: [{ name: 'ignored' }] }
  ]
  const memberCommands = buildBotSlashCommands({ bots, role: 'member' })
  assert.equal(memberCommands.length, 1)
  assert.equal(memberCommands[0].name, 'magic-8-ball:shake')
  assert.equal(memberCommands[0].source, 'bot')
  assert.equal(memberCommands[0].botHandle, 'magic-8-ball')
  assert.equal(memberCommands[0].action, 'shake')
  assert.deepEqual(memberCommands[0].args, [{ name: 'question', type: 'text', required: false }])
  assert.equal(buildBotSlashCommands({ bots, role: 'owner' }).length, 2)
})

test('createBotSlashHandler encrypts/sends namespaced command and returns pending card', async () => {
  let sent = null
  const api = {
    sendCommand: async (payload) => {
      sent = payload
      return { command_id: 'cmd_123' }
    }
  }
  const handler = createBotSlashHandler({
    api,
    roomId: 'room_1',
    botId: 'bot_1',
    action: 'shake',
    args: [{ name: 'question' }],
    waitingLabel: (bot) => `Waiting for ${bot}…`
  })
  const result = await handler(['will it rain?'], { roomId: 'room_1' }, {
    bot: { getBot: async () => ({ handle: 'magic-8-ball', keyBundle: { botCommandPubkey: 'pubkey' } }) }
  })
  assert.equal(result.cardData.kind, 'bot_command_pending')
  assert.equal(result.cardData.rows[2].value, 'cmd_123')
  assert.equal(sent.botId, 'bot_1')
  assert.equal(sent.action, 'shake')
  assert.deepEqual(sent.args, { question: 'will it rain?' })
  assert.equal(sent.botCommandPubkey, 'pubkey')

  const multi = await handler(['hello', 'operator,', 'can', 'you', 'help?'], { roomId: 'room_1' }, {
    bot: { getBot: async () => ({ displayName: 'Phone Operator', handle: 'phone-operator', keyBundle: { botCommandPubkey: 'pubkey' } }) }
  })
  assert.equal(multi.cardData.kind, 'bot_command_pending')
  assert.equal(multi.cardData.commandId, 'cmd_123')
  assert.equal(multi.cardData.rows[3].value, 'Waiting for Phone Operator…')
  assert.deepEqual(sent.args, { question: 'hello operator, can you help?' })

  const missingKey = await handler(['x'], {}, { bot: { getBot: async () => ({}) } })
  assert.equal(missingKey.isError, true)
})
