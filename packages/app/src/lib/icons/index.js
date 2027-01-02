import { SOLAR_ICONS, SOLAR_BOLD_ICONS, CANONICAL_ICONS } from './solar-map.js'

/**
 * Resolve a canonical Solar icon name to its raw SVG markup string.
 *
 * @param {string} name — canonical icon name (e.g. 'settings', 'chat-round-line')
 * @param {'bold-duotone' | 'bold' | 'filled'} [state] — icon variant
 * @returns {string} raw SVG markup
 * @throws {Error} if the name is unknown
 */
export function getIconModule(name, state = 'bold-duotone') {
  const svg = (state === 'bold' || state === 'filled' ? SOLAR_BOLD_ICONS[name] : null) ?? SOLAR_ICONS[name]
  if (!svg) throw new Error(`Unknown icon: ${name}`)
  return svg
}

/**
 * Return a frozen array of all registered canonical icon names.
 */
export function listIcons() {
  return [...CANONICAL_ICONS]
}

/**
 * Return true if `name` is a registered canonical icon name.
 */
export function isIconName(name) {
  return CANONICAL_ICONS.includes(name)
}

export { CANONICAL_ICONS }