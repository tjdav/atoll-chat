/**
 * Canonical plugin registration order — defined once in V2-00b.
 * Every plugin task registers at its position in this list; never "after X".
 * V2-00g asserts this list remains exact.
 */
export const PLUGIN_ORDER = Object.freeze([
  // Level 0 — no dependencies
  'platform', 'storage', 'i18n', 'icons', 'secureStorage', 'capabilities',
  // Level 1 — needs level 0
  'auth', 'storeActions', 'router', 'floating', 'lifecycle', 'deepLink', 'turn', 'biometrics', 'pickers',
  // Level 2 — needs level 1
  'sync', 'preferences', 'chat', 'socket', 'command', 'crypto', 'outbox', 'transcription', 'speech',
  // Level 3 — needs level 2
  'call', 'session', 'p2p', 'push', 'notificationRouter', 'kt', 'security', 'blocked', 'settings',
  // Extensions
  'extensions'
])

export const PLUGIN_LEVELS = Object.freeze({
  level0: PLUGIN_ORDER.slice(0, 6),
  level1: PLUGIN_ORDER.slice(6, 15),
  level2: PLUGIN_ORDER.slice(15, 24),
  level3: PLUGIN_ORDER.slice(24, 33),
  extensions: PLUGIN_ORDER.slice(33)
})
