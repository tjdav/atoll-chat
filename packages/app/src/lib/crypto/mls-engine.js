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
  nodeTypes,
  processMessage,
  unsafeTestingAuthenticationService
} from 'ts-mls'

export const ATOLL_MLS_CIPHERSUITE = 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519'
export const ATOLL_MLS_CIPHERSUITE_ID = 1

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const toBase64 = (bytes) => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

export const fromBase64 = (str) => {
  let b64 = String(str).replace(/-/g, '+').replace(/_/g, '/')
  while (b64.length % 4 !== 0) b64 += '='
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

const toBase64Url = (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/**
 * JSON-safe serializer preserving Uint8Array, BigInt, and undefined array entries
 * (ts-mls ratchetTree uses undefined for blank nodes, whereas JSON turns them into null).
 */
export function serializeMlsValue(value) {
  const wrap = (val) => {
    if (val === undefined) return { __undef: 1 }
    if (val instanceof Uint8Array) return { __u8: toBase64(val) }
    if (typeof val === 'bigint') return { __bi: val.toString() }
    if (val instanceof Map) {
      return { __map: [...val.entries()].map(([key, entry]) => [wrap(key), wrap(entry)]) }
    }
    if (val instanceof Set) return { __set: [...val].map(wrap) }
    if (Array.isArray(val)) return val.map(wrap)
    if (val && typeof val === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) out[k] = wrap(v)
      }
      return out
    }
    return val
  }
  return JSON.stringify(wrap(value))
}

/**
 * Restores Uint8Array, BigInt, and undefined array entries from serializeMlsValue output.
 */
export function deserializeMlsValue(serialized) {
  const unwrap = (val) => {
    if (Array.isArray(val)) return val.map(unwrap)
    if (val && typeof val === 'object') {
      const keys = Object.keys(val)
      if (keys.length === 1) {
        if (val.__undef === 1) return undefined
        if (typeof val.__u8 === 'string') return fromBase64(val.__u8)
        if (typeof val.__bi === 'string') return BigInt(val.__bi)
        if (Array.isArray(val.__map)) {
          return new Map(val.__map.map(([key, entry]) => [unwrap(key), unwrap(entry)]))
        }
        if (Array.isArray(val.__set)) return new Set(val.__set.map(unwrap))
      }
      const out = {}
      for (const [k, v] of Object.entries(val)) {
        out[k] = unwrap(v)
      }
      return out
    }
    return val
  }
  return unwrap(JSON.parse(serialized))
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
      const encoded = toBase64(encode(keyPackageEncoder, publicPackage))
      return {
        keyPackage: publicPackage,
        privateKeyPackage: privatePackage,
        encodedKeyPackage: encoded
      }
    },

    decodeKeyPackage(encoded) {
      return decode(keyPackageDecoder, fromBase64(encoded))
    },

    encodeCommit(commit) {
      return toBase64(encode(mlsMessageEncoder, commit))
    },

    encodeWelcomeEnvelope({ welcome, ratchetTree }) {
      return toBase64(encoder.encode(serializeMlsValue({ welcome, ratchetTree })))
    },

    decodeWelcomeEnvelope(encoded) {
      return deserializeMlsValue(decoder.decode(fromBase64(encoded)))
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
        ? decode(keyPackageDecoder, fromBase64(memberKeyPackage))
        : memberKeyPackage

      const previousEpoch = Number(state.groupContext.epoch)
      const result = await createCommit({
        context: ctx,
        state,
        extraProposals: [{ proposalType: defaultProposalTypes.add, add: { keyPackage: kp } }]
      })
      groups.set(roomId, result.newState)
      return {
        roomId,
        previousEpoch,
        epoch: Number(result.newState.groupContext.epoch),
        transcriptHash: toBase64(result.newState.groupContext.confirmedTranscriptHash),
        commit: result.commit,
        encodedCommit: toBase64(encode(mlsMessageEncoder, result.commit)),
        welcome: result.welcome?.welcome ?? null,
        ratchetTree: result.newState.ratchetTree,
        encodedWelcome: result.welcome?.welcome
          ? toBase64(encoder.encode(serializeMlsValue({
              welcome: result.welcome.welcome,
              ratchetTree: result.newState.ratchetTree
            })))
          : null
      }
    },

    async removeLeavesByMatch(roomId, matchIdentity) {
      const state = groups.get(roomId)
      if (!state) throw new Error(`No MLS group state for room '${roomId}'`)
      const proposals = []
      state.ratchetTree.forEach((node, index) => {
        // Leaves sit at even node indexes; the leaf index is index / 2.
        if (index % 2 !== 0 || !node || node.nodeType !== nodeTypes.leaf) return
        const identity = node.leaf?.credential?.identity
        if (!identity) return
        const text = typeof identity === 'string' ? identity : decoder.decode(identity)
        if (!matchIdentity(text)) return
        proposals.push({ proposalType: defaultProposalTypes.remove, remove: { removed: index / 2 } })
      })
      if (proposals.length === 0) return null

      const ctx = await getContext()
      const previousEpoch = Number(state.groupContext.epoch)
      const result = await createCommit({ context: ctx, state, extraProposals: proposals })
      groups.set(roomId, result.newState)
      return {
        roomId,
        previousEpoch,
        epoch: Number(result.newState.groupContext.epoch),
        transcriptHash: toBase64(result.newState.groupContext.confirmedTranscriptHash),
        removed: proposals.length,
        encodedCommit: toBase64(encode(mlsMessageEncoder, result.commit))
      }
    },

    /**
     * Removes every leaf whose credential identity is one of `targetUserIds`.
     * Returns null when none of the targets are in the group.
     */
    async removeMembers(roomId, targetUserIds = []) {
      const targets = new Set((targetUserIds ?? []).map(String))
      return this.removeLeavesByMatch(roomId, (identity) => targets.has(identity.split(':')[0]))
    },

    /** Removes one exact `<user id>:<client id>` leaf; null when absent. */
    async removeClient(roomId, userId, clientId) {
      if (!clientId) return this.removeMembers(roomId, [userId])
      const target = `${userId}:${clientId}`
      return this.removeLeavesByMatch(roomId, (identity) => identity === target)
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
        ciphertext: toBase64(encode(mlsMessageEncoder, message)),
        message
      }
    },

    async decryptMessage(roomId, wireOrMessage) {
      const state = groups.get(roomId)
      if (!state) throw new Error(`No MLS group state for room '${roomId}'`)
      const ctx = await getContext()
      const mlsMsg = typeof wireOrMessage === 'string'
        ? decode(mlsMessageDecoder, fromBase64(wireOrMessage))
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

    exportGroupState(roomId) {
      const state = groups.get(roomId)
      return state ? serializeMlsValue(state) : null
    },

    importGroupState(roomId, snapshot) {
      if (!snapshot) return false
      const restored = typeof snapshot === 'string' ? deserializeMlsValue(snapshot) : snapshot
      groups.set(roomId, restored)
      return true
    },

    async hasUser(roomId, userId) {
      const state = groups.get(roomId)
      if (!state) return false
      const target = String(userId)
      for (const node of state.ratchetTree ?? []) {
        if (!node || node.nodeType !== nodeTypes.leaf) continue
        const identity = node.leaf?.credential?.identity
        if (!identity) continue
        const text = typeof identity === 'string' ? identity : decoder.decode(identity)
        if (text.split(':')[0] === target) return true
      }
      return false
    },

    async hasClient(roomId, userId, clientId) {
      const state = groups.get(roomId)
      if (!state || !clientId) return false
      const target = `${userId}:${clientId}`
      for (const node of state.ratchetTree ?? []) {
        if (!node || node.nodeType !== nodeTypes.leaf) continue
        const identity = node.leaf?.credential?.identity
        if (!identity) continue
        const text = typeof identity === 'string' ? identity : decoder.decode(identity)
        if (text === target) return true
      }
      return false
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
    { name: 'AES-GCM', iv: fromBase64(envelope.iv) },
    cryptoKey,
    fromBase64(envelope.ciphertext)
  )
  return JSON.parse(decoder.decode(plaintext))
}
