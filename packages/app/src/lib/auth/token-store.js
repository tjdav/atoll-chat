/**
 * In-memory session token.
 *
 * The token is persisted in secure storage (encrypted IndexedDB on web,
 * keychain/keystore/keyring on native) and mirrored here for synchronous
 * readers. Nothing writes it to Web Storage.
 */

let sessionToken = null

export const getSessionToken = () => sessionToken

export const setSessionToken = (value) => {
  sessionToken = value ? String(value) : null
  return sessionToken
}

export const clearSessionToken = () => {
  sessionToken = null
}
