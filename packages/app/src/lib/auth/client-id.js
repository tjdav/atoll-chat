const KEY = 'atoll_client_id'

/**
 * Stable identifier for this installation's device.
 *
 * It is not a secret: it identifies the device in the server's device list and
 * must stay the same across logins so a user does not accumulate devices.
 *
 * @param {() => string} [generator]
 * @returns {string}
 */
export function getClientId(generator = () => globalThis.crypto.randomUUID()) {
  let id = null
  try {
    id = globalThis.localStorage?.getItem?.(KEY) ?? null
  } catch {}
  if (!id) {
    id = generator()
    try {
      globalThis.localStorage?.setItem?.(KEY, id)
    } catch {}
  }
  return id
}

/** Platform string sent alongside the client id. */
export function getClientPlatform() {
  const ua = globalThis.navigator?.userAgent ?? ''
  if (/android/i.test(ua)) return 'android'
  if (/iphone|ipad/i.test(ua)) return 'ios'
  return 'web'
}
