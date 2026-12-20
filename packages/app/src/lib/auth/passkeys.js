/**
 * WebAuthn passkey helpers (account passkeys, not the local biometric unlock).
 *
 * The server owns the ceremony: it returns the creation options, keeps the
 * WebAuthn state and verifies the attestation. This module only converts the
 * base64url fields to the buffers the browser API expects and posts the
 * credential back.
 */

const API = '/api/v1/users/me/passkeys'

/** @param {Uint8Array} bytes */
export function toBase64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** @param {string} value */
export function fromBase64Url(value) {
  let base64 = String(value ?? '').replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4) base64 += '='
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

/** True when the browser can create passkeys at all. */
export function passkeysSupported() {
  return typeof globalThis.PublicKeyCredential === 'function' &&
    typeof globalThis.navigator?.credentials?.create === 'function'
}

/**
 * Converts the server's JSON creation options into the browser's
 * PublicKeyCredentialCreationOptions (base64url -> ArrayBuffer).
 *
 * @param {object} options
 */
export function parseCreationOptions(options = {}) {
  const publicKey = options.publicKey ?? options
  return {
    ...publicKey,
    challenge: fromBase64Url(publicKey.challenge),
    user: { ...publicKey.user, id: fromBase64Url(publicKey.user?.id) },
    excludeCredentials: (publicKey.excludeCredentials ?? []).map((credential) => ({
      ...credential,
      id: fromBase64Url(credential.id)
    }))
  }
}

/**
 * Serializes a created credential for the server (ArrayBuffer -> base64url).
 *
 * @param {PublicKeyCredential} credential
 */
export function serializeRegistrationCredential(credential) {
  return {
    id: credential.id,
    rawId: toBase64Url(new Uint8Array(credential.rawId)),
    type: credential.type,
    response: {
      clientDataJSON: toBase64Url(new Uint8Array(credential.response.clientDataJSON)),
      attestationObject: toBase64Url(new Uint8Array(credential.response.attestationObject)),
      transports: credential.response.getTransports?.() ?? []
    },
    clientExtensionResults: credential.getClientExtensionResults?.() ?? {}
  }
}

const request = async (fetchImpl, path, { token, method = 'GET', body } = {}) => {
  const response = await fetchImpl(`${API}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    const error = new Error(payload.error || `passkey_request_failed_${response.status}`)
    error.status = response.status
    throw error
  }
  return response.status === 204 ? null : response.json()
}

/**
 * Lists the passkeys registered on the account.
 *
 * @param {{ token?: string, fetchImpl?: typeof fetch }} options
 */
export function listPasskeys({ token, fetchImpl = fetch } = {}) {
  return request(fetchImpl, '', { token })
}

/**
 * Starts the server ceremony and returns its id plus the browser options.
 *
 * @param {{ token?: string, name?: string, fetchImpl?: typeof fetch }} options
 */
export function startPasskeyRegistration({ token, name, fetchImpl = fetch } = {}) {
  return request(fetchImpl, '/register/start', { token, method: 'POST', body: { name } })
}

/**
 * Sends the authenticator response back for verification and storage.
 *
 * @param {{ token?: string, ceremonyId: string, credential: object, name?: string, fetchImpl?: typeof fetch }} options
 */
export function finishPasskeyRegistration({ token, ceremonyId, credential, name, fetchImpl = fetch } = {}) {
  return request(fetchImpl, '/register/finish', {
    token,
    method: 'POST',
    body: { ceremony_id: ceremonyId, credential, name }
  })
}

/**
 * Removes a passkey from the account.
 *
 * @param {{ token?: string, id: string, fetchImpl?: typeof fetch }} options
 */
export function deletePasskey({ token, id, fetchImpl = fetch } = {}) {
  return request(fetchImpl, `/${encodeURIComponent(id)}`, { token, method: 'DELETE' })
}

/**
 * Runs the whole registration: server options -> browser prompt -> verify.
 *
 * @param {{ token?: string, name?: string, credentials?: CredentialsContainer, fetchImpl?: typeof fetch }} options
 */
export async function createPasskey({
  token,
  name,
  credentials = globalThis.navigator?.credentials,
  fetchImpl = fetch
} = {}) {
  const started = await startPasskeyRegistration({ token, name, fetchImpl })
  const credential = await credentials.create({
    publicKey: parseCreationOptions(started.options)
  })
  if (!credential) throw new Error('passkey_creation_cancelled')
  return finishPasskeyRegistration({
    token,
    ceremonyId: started.ceremony_id,
    credential: serializeRegistrationCredential(credential),
    name,
    fetchImpl
  })
}
