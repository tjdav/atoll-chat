/**
 * Settings sections (V2-94).
 *
 * One source of truth for the section list: the nav renders it, and the
 * detail view uses the same ids. Section bodies are still bespoke markup,
 * migrated one at a time.
 *
 * `label` is an i18n key; `spec` marks the sections the client spec lists
 * (the instance switcher is an app extra).
 */
export const SETTINGS_SECTIONS = Object.freeze([
  { id: 'account', label: 'settings.account', spec: true },
  { id: 'privacy', label: 'settings.privacy', spec: true },
  { id: 'notifications', label: 'settings.notifications', spec: true },
  { id: 'chats', label: 'settings.chats', spec: true },
  { id: 'calls', label: 'settings.calls', spec: true },
  { id: 'read-aloud', label: 'settings.readAloud', spec: true },
  { id: 'media', label: 'settings.media', spec: true },
  { id: 'transcription', label: 'settings.transcription', spec: true },
  { id: 'appearance', label: 'settings.appearance', spec: true },
  { id: 'instance', label: 'settings.instance', spec: false },
  { id: 'extensions', label: 'settings.extensions', spec: true },
  { id: 'about', label: 'settings.about', spec: false },
  { id: 'sign-out', label: 'settings.signOut', spec: true },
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
