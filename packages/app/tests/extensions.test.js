import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defineCommand, defineSetting, defineTrigger } from '../src/lib/extension-helpers.js'

test('defineCommand validates name and handler', () => {
  const command = defineCommand({ name: 'roll', handler: () => 4 })
  assert.equal(command.name, 'roll')
  assert.equal(command.handler(), 4)
  assert.throws(() => defineCommand({ name: 'roll' }), /handler/)
  assert.throws(() => defineCommand({ handler: () => {} }), /name/)
})

test('defineSetting validates key shape and type', () => {
  const setting = defineSetting({ key: 'fontSize', type: 'string' })
  assert.equal(setting.key, 'fontSize')
  assert.throws(() => defineSetting({ key: '_system:font', type: 'string' }), /camelCase/)
  assert.throws(() => defineSetting({ key: 'fontSize' }), /type/)
})

test('defineTrigger validates id and event', () => {
  const trigger = defineTrigger({ id: 'onMessage', event: 'chat.message' })
  assert.equal(trigger.event, 'chat.message')
  assert.throws(() => defineTrigger({ id: 'onMessage' }), /event/)
})
