import assert from 'node:assert/strict'
import { test } from 'node:test'

import { splitCommandArgs } from '../src/lib/chat/command-args.js'

test('splitCommandArgs keeps quoted phrases together and preserves unquoted words', () => {
  assert.deepEqual(splitCommandArgs('phone-echo:echo hello from phone'), ['phone-echo:echo', 'hello', 'from', 'phone'])
  assert.deepEqual(splitCommandArgs('phone-operator:ask "hello operator, can you help?"'), ['phone-operator:ask', 'hello operator, can you help?'])
  assert.deepEqual(splitCommandArgs("ask 'single quoted' tail"), ['ask', 'single quoted', 'tail'])
  assert.deepEqual(splitCommandArgs('   '), [])
})
