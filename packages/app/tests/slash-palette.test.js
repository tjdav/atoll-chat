import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GROUP_TITLES,
  buildPaletteRows,
  firstSelectable,
  groupForSource,
  matchRank,
  moveSelection,
  selectableIndices
} from '../src/lib/chat/slash-palette.js'

const commands = [
  { name: 'help', source: 'core', description: 'List commands' },
  { name: 'theme', source: 'core', description: 'Switch the color theme' },
  { name: 'roll', source: 'core', description: 'Roll dice' },
  { name: 'hangout', source: 'ext', description: 'Start a hangout' },
  { name: 'zz-session', source: 'session', description: 'Open a session' }
]

test('commands group by source with a fixed order', () => {
  assert.equal(groupForSource('core'), 'core')
  assert.equal(groupForSource('ext'), 'extension')
  assert.equal(groupForSource('session'), 'session')
  assert.equal(groupForSource(undefined), 'core')
  assert.equal(groupForSource('bot'), 'bot')

  const rows = buildPaletteRows(commands, '')
  assert.deepEqual(
    rows.filter((row) => row.type === 'header').map((row) => row.label),
    [GROUP_TITLES.core, GROUP_TITLES.extension, GROUP_TITLES.session]
  )
  // Alphabetical inside a group.
  assert.deepEqual(
    rows.filter((row) => row.type === 'command' && row.group === 'core').map((row) => row.command.name),
    ['help', 'roll', 'theme']
  )
})

test('filtering prefers prefix, then name substring, then description', () => {
  assert.equal(matchRank({ name: 'help' }, ''), 0)
  assert.equal(matchRank({ name: 'help' }, 'he'), 0)
  assert.equal(matchRank({ name: 'help' }, 'el'), 1)
  assert.equal(matchRank({ name: 'help', description: 'shows help' }, 'shows'), 2)
  assert.equal(matchRank({ name: 'help' }, 'xyz'), -1)

  const rows = buildPaletteRows(commands, 'the')
  assert.deepEqual(rows.filter((row) => row.type === 'command').map((row) => row.command.name), ['theme'])
  assert.deepEqual(buildPaletteRows(commands, 'xyz'), [])
})

test('rows have stable ids and navigation skips headers and wraps', () => {
  const rows = buildPaletteRows(commands, '')
  assert.deepEqual(selectableIndices(rows).map((index) => rows[index].rowId), [
    'cmd-help', 'cmd-roll', 'cmd-theme', 'cmd-hangout', 'cmd-zz-session'
  ])

  assert.equal(firstSelectable(rows), 1)
  assert.equal(firstSelectable(rows, 5), 5)
  assert.equal(firstSelectable([]), -1)

  assert.equal(moveSelection(rows, 1, 1), 2)
  assert.equal(moveSelection(rows, 3, 1), 5, 'skips the extension header')
  assert.equal(moveSelection(rows, 5, 1), 7, 'skips the session header')
  assert.equal(moveSelection(rows, 7, 1), 1, 'wraps to the first command')
  assert.equal(moveSelection(rows, 1, -1), 7, 'wraps backwards')
  assert.equal(moveSelection(rows, -1, 1), 1)
  assert.equal(moveSelection([], 0, 1), -1)
})


test('bot commands group by handle with namespaced rows', () => {
  const botCommands = [
    { name: 'alpha:shake', source: 'bot', botHandle: 'alpha', description: 'Shake' },
    { name: 'beta:roll', source: 'bot', botHandle: 'beta', description: 'Roll' },
    { name: 'alpha:ask', source: 'bot', botHandle: 'alpha', description: 'Ask' },
    { name: 'help', source: 'core', description: 'Help' }
  ]
  const rows = buildPaletteRows(botCommands, '')
  assert.deepEqual(
    rows.filter((row) => row.type === 'header').map((row) => row.label),
    ['CORE', 'APPS · @alpha', 'APPS · @beta']
  )
  assert.deepEqual(
    rows.filter((row) => row.type === 'command').map((row) => row.rowId),
    ['cmd-help', 'cmd-alpha:ask', 'cmd-alpha:shake', 'cmd-beta:roll']
  )
})
