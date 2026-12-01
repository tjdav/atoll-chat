import {
  createApplicationMessage,
  createCommit,
  createGroup,
  decode,
  defaultCredentialTypes,
  defaultCryptoProvider,
  defaultProposalTypes,
  encode,
  generateKeyPackage,
  getCiphersuiteImpl,
  joinGroup,
  keyPackageDecoder,
  keyPackageEncoder,
  mlsMessageDecoder,
  mlsMessageEncoder,
  processMessage,
  unsafeTestingAuthenticationService
} from 'ts-mls'

export const ATOLL_MLS_CIPHERSUITE = 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toBase64Url = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const fromBase64Url = (str) => {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/')
  while (b64.length % 4 !== 0) b64 += '='
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/**
 * Creates an RFC 9420 WebCrypto MLS engine backed by ts-mls 2.0.0.
 */
export function createMlsEngine() {
  const groups = new Map() // roomId -> ts-mls ClientState
  let contextPromise = null

  const getContext = () => {
    if (!contextPromise) {
      contextPromise = getCiphersuiteImpl(ATOLL_MLS_CIPHERSUITE, defaultCryptoProvider).then((cipherSuite) => ({
        cipherSuite,
        authService: unsafeTestingAuthenticationService
      }))
    }
    return contextPromise
  }

  return {
    async generateKeyPackage(identity) {
      const ctx = await getContext()
      const credential = {
        credentialType: defaultCredentialTypes.basic,
        identity: typeof identity === 'string' ? encoder.encode(identity) : new Uint8Array(identity)
      }
      const { publicPackage, privatePackage } = await generateKeyPackage({
        credential,
        cipherSuite: ctx.cipherSuite
      })
      const encoded = toBase64Url(encode(keyPackageEncoder, publicPackage))
      return {
        keyPackage: publicPackage,
        privateKeyPackage: privatePackage,
        encodedKeyPackage: encoded
      }
    },

    decodeKeyPackage(encoded) {
      return decode(keyPackageDecoder, fromBase64Url(encoded))
    },

    async createGroup(roomId, { keyPackage, privateKeyPackage }) {
      const ctx = await getContext()
      const state = await createGroup({
        context: ctx,
        groupId: encoder.encode(roomId),
        keyPackage,
        privateKeyPackage
      })
      groups.set(roomId, state)
      return { roomId, epoch: Number(state.groupContext.epoch) }
    },

    async addMember(roomId, memberKeyPackage) {
      const state = groups.get(roomId)
      if (!state) throw new Error(`No MLS group state for room '${roomId}'`)
      const ctx = await getContext()
      const kp = typeof memberKeyPackage === 'string'
        ? decode(keyPackageDecoder, fromBase64Url(memberKeyPackage))
        : memberKeyPackage

      const result = await createCommit({
        context: ctx,
        state,
        extraProposals: [{ proposalType: defaultProposalTypes.add, add: { keyPackage: kp } }]
      })
      groups.set(roomId, result.newState)
      return {
        roomId,
        epoch: Number(result.newState.groupContext.epoch),
        commit: result.commit,
        welcome: result.welcome?.welcome ?? null,
        ratchetTree: result.newState.ratchetTree
      }
    },

    async joinFromWelcome(roomId, { welcome, keyPackage, privateKeyPackage, ratchetTree }) {
      const ctx = await getContext()
      const state = await joinGroup({
        context: ctx,
        welcome,
        keyPackage,
        privateKeys: privateKeyPackage,
        ratchetTree
      })
      groups.set(roomId, state)
      return { roomId, epoch: Number(state.groupContext.epoch) }
    },

    async encryptMessage(roomId, plaintext) {
      const state = groups.get(roomId)
      if (!state) throw new Error(`No MLS group state for room '${roomId}'`)
      const ctx = await getContext()
      const bytes = typeof plaintext === 'string' ? encoder.encode(plaintext) : new Uint8Array(plaintext)
      const { newState, message } = await createApplicationMessage({
        context: ctx,
        state,
        message: bytes
      })
      groups.set(roomId, newState)
      return {
        epoch: Number(newState.groupContext.epoch),
        ciphertext: toBase64Url(encode(mlsMessageEncoder, message)),
        message
      }
    },

    async decryptMessage(roomId, wireOrMessage) {
      const state = groups.get(roomId)
      if (!state) throw new Error(`No MLS group state for room '${roomId}'`)
      const ctx = await getContext()
      const mlsMsg = typeof wireOrMessage === 'string'
        ? decode(mlsMessageDecoder, fromBase64Url(wireOrMessage))
        : wireOrMessage
      const res = await processMessage({
        context: ctx,
        state,
        message: mlsMsg
      })
      groups.set(roomId, res.newState)
      const plaintext = res.kind === 'applicationMessage' ? decoder.decode(res.message) : null
      return {
        kind: res.kind,
        plaintext,
        epoch: Number(res.newState.groupContext.epoch)
      }
    },

    hasGroup: (roomId) => groups.has(roomId),
    getEpoch: (roomId) => {
      const state = groups.get(roomId)
      return state ? Number(state.groupContext.epoch) : null
    },
    deleteGroup: (roomId) => groups.delete(roomId)
  }
}

/**
 * Derives an AES-256-GCM key via HKDF-SHA256 from raw export key material.
 *
 * @param {Uint8Array} rawKey
 * @param {string} [info]
 */
export async function deriveAesGcmKey(rawKey, info = 'atoll-preferences-v1') {
  const baseKey = await crypto.subtle.importKey('raw', rawKey, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode(info) },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encrypts a preference value with AES-256-GCM for cross-device sync.
 */
export async function encryptPreferenceValue(value, cryptoKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, encoder.encode(JSON.stringify(value)))
  )
  return { iv: toBase64Url(iv), ciphertext: toBase64Url(ciphertext) }
}

/**
 * Decrypts a synced preference envelope with AES-256-GCM.
 */
export async function decryptPreferenceValue(envelope, cryptoKey) {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64Url(envelope.iv) },
    cryptoKey,
    fromBase64Url(envelope.ciphertext)
  )
  return JSON.parse(decoder.decode(plaintext))
}
