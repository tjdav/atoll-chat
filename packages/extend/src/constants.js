/**
 * Current version of the Extension SDK API.
 */
export const EXTENSION_API_VERSION = '1.0.0'

/**
 * Reserved detail/list/overlay route identifiers that extensions cannot declare.
 */
export const RESERVED_ROUTES = Object.freeze(['index', '404'])

/**
 * Reserved preference/setting keys that extensions cannot declare.
 */
export const RESERVED_PREFERENCE_KEYS = Object.freeze(['room_order'])

/**
 * Reserved preference/setting key prefixes that extensions cannot declare.
 */
export const RESERVED_PREFERENCE_PREFIXES = Object.freeze(['_system:', '_runtime:', 'app:'])

/**
 * Leading character reserved for system/internal keys.
 */
export const RESERVED_KEY_LEADING_CHAR = '_'

/**
 * Reserved slot identifiers that extensions cannot declare.
 */
export const RESERVED_SLOTS = Object.freeze([])

/**
 * Allowlist of valid extension permission names.
 */
export const PERMISSIONS = Object.freeze([
  'network',
  'storage'
])

/**
 * Supported client platform categories.
 */
export const PLATFORMS = Object.freeze(['mobile', 'tablet', 'desktop'])

/**
 * Supported host runtimes.
 */
export const RUNTIMES = Object.freeze(['web', 'capacitor', 'tauri'])

/**
 * Supported view surface modes.
 */
export const SURFACES = Object.freeze(['panel', 'overlay'])

/**
 * Core slash command names that extensions cannot override.
 */
export const CORE_COMMANDS = Object.freeze([
  'help',
  'status',
  'theme',
  'leave',
  'whoami',
  'commands'
])

/**
 * Declarative v2 setting field types (Client Spec §28.3).
 */
export const SETTING_TYPES = Object.freeze([
  'text',
  'secret',
  'number',
  'boolean',
  'select',
  'multiselect',
  'room-select',
  'user-select',
  'time-range',
  'duration',
  'color',
  'file'
])

/**
 * Allowed scopes for declarative settings.
 */
export const SETTING_SCOPES = Object.freeze(['user', 'room'])

/**
 * Allowed positional argument types for extension slash commands.
 */
export const COMMAND_ARG_TYPES = Object.freeze(['string', 'number', 'boolean', 'select'])

/**
 * Default per-extension device-local storage quota in bytes (5 MB, configurable).
 */
export const DEFAULT_STORAGE_QUOTA_BYTES = 5 * 1024 * 1024

/**
 * Default per-value byte cap for synced extension preferences (64 KB, configurable).
 */
export const DEFAULT_MAX_PREFERENCE_BYTES = 64 * 1024

/**
 * Regex pattern for validating preference/setting keys.
 */
export const PREFERENCE_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*$/

/**
 * Regex pattern for validating event names (e.g. "namespace:event-name").
 */
export const EVENT_NAME_PATTERN = /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/

/**
 * Regex pattern for validating route identifiers.
 */
export const ROUTE_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * Regex pattern for validating slash command names.
 */
export const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * Regex pattern for validating extension IDs.
 */
export const ID_PATTERN = /^[a-z0-9]+(\.[a-z0-9-]+)+$/

/**
 * Regex pattern for validating semver API version strings.
 */
export const API_VERSION_PATTERN = /^\d+\.\d+\.\d+(-[a-z0-9.-]+)?$/

/**
 * Regex pattern for validating hostApi version range strings (e.g. "^1.0", "^1.0.0", "1.0.0").
 */
export const HOST_API_PATTERN = /^(\^|~|>=)?\d+(\.\d+){0,2}(-[a-z0-9.-]+)?$/

/**
 * Regex pattern for validating component custom element tag names.
 */
export const COMPONENT_TAG_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/

/**
 * Regex pattern for validating slot targets (e.g. "chat.roomBanner" or "chat.composer.attachMenu").
 */
export const SLOT_TARGET_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-zA-Z0-9]*)+$/

/**
 * Regex pattern for validating event schema field types (e.g. "string", "number?", "foo|bar").
 */
export const SCHEMA_TYPE_PATTERN = /^(string|number|boolean)(\?)?$|^[a-z][a-z0-9-]*(\|[a-z][a-z0-9-]*)+$/

/**
 * Regex pattern for validating static external domain declarations (e.g. "api.example.com", "*.example.com").
 */
export const DOMAIN_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i
