/**
 * Canonical plugin registration order — defined once in V2-00b.
 * Every plugin task registers at its position in this list; never "after X".
 * V2-00g asserts this list remains exact.
 */
export const PLUGIN_ORDER = Object.freeze([
  // Level 0 — no dependencies
  'lists', 'platform', 'storage', 'i18n', 'icons', 'secureStorage', 'capabilities', 'media',
  // Level 1 — needs level 0
  'auth', 'storeActions', 'router', 'floating', 'lifecycle', 'deepLink', 'turn', 'biometrics', 'pickers',
  // Level 2 — needs level 1
  'sync', 'preferences', 'chat', 'socket', 'command', 'crypto', 'outbox', 'transcription', 'speech', 'voiceEnhance',
  // Level 3 — needs level 2
  'call', 'session', 'p2p', 'push', 'notificationRouter', 'kt', 'bot', 'security', 'blocked', 'settings',
  // Extensions
  'extensions', 'capsule'
])

export const PLUGIN_LEVELS = Object.freeze({
  level0: PLUGIN_ORDER.slice(0, 8),
  level1: PLUGIN_ORDER.slice(8, 17),
  level2: PLUGIN_ORDER.slice(17, 27),
  level3: PLUGIN_ORDER.slice(27, 37),
  extensions: PLUGIN_ORDER.slice(37)
})
