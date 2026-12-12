import { createContext } from 'coralite'

/**
 * Tree-scoped room context (client spec §2.2, V2-09).
 *
 * The room thread provides it; descendants (message bubbles, composer, member
 * widgets) consume the value instead of re-deriving it from the router.
 *
 * @typedef {object} RoomContextValue
 * @property {string} id
 * @property {object | null} metadata decrypted room metadata
 * @property {Array} members
 * @property {object | null} publisherKey v2; null in v1
 */
export const roomContext = createContext('atoll:room')
