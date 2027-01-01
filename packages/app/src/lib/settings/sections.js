/**
 * Settings sections (V2-94).
 *
 * One source of truth for the section list: the nav renders it, and the
 * detail view uses the same ids. Section bodies are still bespoke markup,
 * migrated one at a time.
 *
 * `label` is an i18n key; `group` points at SETTINGS_GROUPS for the nav
 * headings; `spec` marks the sections the client spec lists (the instance
 * switcher is an app extra).
 */
export const SETTINGS_GROUPS = Object.freeze([
  { id: 'account', label: 'settings.group.account' },
  { id: 'preferences', label: 'settings.group.preferences' },
  { id: 'system', label: 'settings.group.system' }
])

export const SETTINGS_SECTIONS = Object.freeze([
  { id: 'account', label: 'settings.account', group: 'account', spec: true },
  { id: 'instance', label: 'settings.instance', group: 'account', spec: false },
  { id: 'appearance', label: 'settings.appearance', group: 'preferences', spec: true },
  { id: 'chats', label: 'settings.chats', group: 'preferences', spec: true },
  { id: 'calls', label: 'settings.calls', group: 'preferences', spec: true },
  { id: 'voice', label: 'settings.voiceAudio', group: 'preferences', spec: true },
  { id: 'notifications', label: 'settings.notifications', group: 'preferences', spec: true },
  { id: 'privacy', label: 'settings.privacy', group: 'preferences', spec: true },
  { id: 'media', label: 'settings.media', group: 'preferences', spec: true },
  { id: 'read-aloud', label: 'settings.readAloud', group: 'preferences', spec: true },
  { id: 'transcription', label: 'settings.transcription', group: 'preferences', spec: true },
  { id: 'extensions', label: 'settings.extensions', group: 'system', spec: true },
  { id: 'about', label: 'settings.about', group: 'system', spec: false },
  // Standalone bottom action, separated from the grouped sections.
  { id: 'sign-out', label: 'settings.signOut', group: null, spec: true },
  // Nested views reachable from other sections, not the nav (DESIGN.md §6).
  { id: 'profile', label: 'settings.profile', spec: true, hidden: true },
  { id: 'devices', label: 'settings.linkedDevices', spec: true, hidden: true },
  { id: 'blocked', label: 'settings.blockedUsers', spec: true, hidden: true },
  { id: 'wipe', label: 'settings.emergencyWipe', spec: true, hidden: true }
])

/** Section ids, in display order. */
export const SETTINGS_SECTION_IDS = Object.freeze(SETTINGS_SECTIONS.map((section) => section.id))

/**
 * Looks a section up by id (extension sections resolve to null).
 *
 * @param {string | null | undefined} id
 */
export const findSettingsSection = (id) => SETTINGS_SECTIONS.find((section) => section.id === id) ?? null
