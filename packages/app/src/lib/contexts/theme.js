import { createContext } from 'coralite'

/**
 * Tree-scoped theme context (client spec §2.2, V2-09).
 *
 * The app shell provides it so subtrees (modals, floating surfaces, native
 * wrappers) can read the active theme without touching the settings plugin.
 *
 * @typedef {object} ThemeContextValue
 * @property {'light' | 'dark'} mode
 * @property {Record<string, string>} colors
 * @property {Record<string, string>} spacing
 */
export const themeContext = createContext('atoll:theme')
