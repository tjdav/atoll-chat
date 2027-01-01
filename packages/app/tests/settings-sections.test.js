import assert from 'node:assert/strict'
import { test } from 'node:test'

import { findSettingsSection, SETTINGS_GROUPS, SETTINGS_SECTION_IDS, SETTINGS_SECTIONS } from '../src/lib/settings/sections.js'
import en from '../src/locales/en.js'
import fr from '../src/locales/fr.js'

test('settings sections are unique, ordered and translated', () => {
  const ids = SETTINGS_SECTIONS.map((section) => section.id)
  assert.equal(new Set(ids).size, ids.length, 'no duplicate section ids')
  assert.deepEqual(SETTINGS_SECTION_IDS, ids)
  assert.equal(ids[0], 'account')
  // Hidden nested views live after the navigable sections.
  assert.equal(SETTINGS_SECTIONS.filter((section) => !section.hidden).at(-1).id, 'sign-out')
  assert.deepEqual(
    SETTINGS_SECTIONS.filter((section) => section.hidden).map((section) => section.id),
    ['profile', 'devices', 'blocked', 'wipe']
  )
  // Every nav label resolves in both shipped catalogs.
  for (const section of SETTINGS_SECTIONS) {
    assert.equal(typeof en[section.label], 'string', `en ${section.label}`)
    assert.equal(typeof fr[section.label], 'string', `fr ${section.label}`)
  }
  for (const group of SETTINGS_GROUPS) {
    assert.equal(typeof en[group.label], 'string', `en ${group.label}`)
    assert.equal(typeof fr[group.label], 'string', `fr ${group.label}`)
  }
})

test('visible settings sections are grouped in nav order with sign-out standalone', () => {
  const visible = SETTINGS_SECTIONS.filter((section) => !section.hidden)
  const grouped = (groupId) => visible.filter((section) => section.group === groupId).map((section) => section.id)
  assert.deepEqual(SETTINGS_GROUPS.map((group) => group.id), ['account', 'preferences', 'system'])
  assert.deepEqual(grouped('account'), ['account', 'instance'])
  assert.deepEqual(grouped('preferences'), [
    'appearance',
    'chats',
    'calls',
    'voice',
    'notifications',
    'privacy',
    'media',
    'read-aloud',
    'transcription'
  ])
  assert.deepEqual(grouped('system'), ['extensions', 'about'])
  assert.equal(visible.at(-1).id, 'sign-out')
  assert.equal(visible.at(-1).group, null)
  for (const section of SETTINGS_SECTIONS.filter((entry) => entry.hidden)) {
    assert.equal(section.group, undefined)
  }
})

test('findSettingsSection only matches declared ids', () => {
  assert.equal(findSettingsSection('privacy')?.label, 'settings.privacy')
  assert.equal(findSettingsSection('ext:vendor.rss'), null)
  assert.equal(findSettingsSection(null), null)
})
