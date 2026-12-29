/**
 * MLS engine backed by Wire CoreCrypto (client spec §3.5).
 *
 * Mirrors the shape of the ts-mls engine (`mls-engine.js`) so callers can be
 * switched over. CoreCrypto owns its keystore, and commits are transport-driven:
 * a commit is merged only after `sendCommitBundle` succeeds, so the transport
 * is where the welcome and commit are delivered to the server.
 */

let loadedModule = null

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// The message API decodes standard base64 (with padding and +/).
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes))

const fromBase64Url = (value) => {
  let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4) base64 += '='
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

/**
 * CoreCrypto requires a UUID client identity. Real UUIDs pass through;
 * anything else (server user ids are base64url) is mapped deterministically
 * with SHA-256 and UUID v4 version bits.
 */
export const asUuid = async (value) => {
  const text = String(value ?? '')
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return text
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  digest[6] = (digest[6] & 0x0f) | 0x40
  digest[8] = (digest[8] & 0x3f) | 0x80
  const hex = [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Deterministic CoreCrypto device id derived from a server client id. */
export const deviceIdForClientId = (clientId) => {
  let deviceId = 0n
  for (const char of String(clientId ?? '')) {
    deviceId = BigInt.asUintN(64, deviceId * 0x100000001b3n ^ BigInt(char.charCodeAt(0)))
  }
  return deviceId
}

const loadModule = async ({ wasmUrl, moduleImport }) => {
  if (!loadedModule) {
    const cc = await (moduleImport ? moduleImport() : import('@wireapp/core-crypto/browser'))
    await cc.initWasmModule(wasmUrl)
    loadedModule = cc
  }
  return loadedModule
}

/**
 * @param {{
 *   wasmUrl?: string,
 *   userId: string,
 *   deviceId?: bigint,
 *   domain?: string,
 *   database?: object,
 *   transport: {
 *     sendCommitBundle: (bundle: object, meta: { roomId: string, targetUserId?: string|null, epoch?: number }) => Promise<void>,
 *     prepareForTransport?: (secret: object) => Promise<object>
 *   },
 *   moduleImport?: () => Promise<object>
 * }} options
 */
export async function createCoreCryptoEngine(options) {
  const {
    wasmUrl = '/assets/corecrypto.wasm',
    userId,
    deviceId = 0n,
    domain = 'atoll.chat',
    transport,
    moduleImport
  } = options

  const cc = await loadModule({ wasmUrl, moduleImport })
  let database = options.database
  if (!database && options.databaseKey) {
    database = await cc.Database.open(
      options.databaseName ?? 'atoll-corecrypto',
      new cc.DatabaseKey(options.databaseKey)
    )
  }
  database = database ?? await cc.Database.inMemory()
  const core = cc.CoreCrypto.new(database)
  const clientId = new cc.ClientId(new cc.Uuid(await asUuid(userId)), new cc.DeviceId(deviceId), domain)
  const suite = cc.CipherSuite.Mls128Dhkemx25519Aes128gcmSha256Ed25519

  const conversations = new Set()
  let lastBundle = null
  let pendingMeta = {}
  let epoch = 0
  let credential = null

  const mlsTransport = {
    async sendCommitBundle(bundle) {
      lastBundle = bundle
      await transport?.sendCommitBundle?.(bundle, pendingMeta)
    },
    async prepareForTransport(secret) {
      if (!transport?.prepareForTransport) throw new Error('History sharing is unsupported')
      return transport.prepareForTransport(secret)
    }
  }

  const conversationId = (roomId) => new cc.ConversationId(encoder.encode(String(roomId)))

  // CoreCrypto allows only one transaction at a time: every public operation
  // goes through this queue.
  let queue = Promise.resolve()
  const serialize = (fn) => {
    const result = queue.then(fn)
    queue = result.then(() => {}, () => {})
    return result
  }

  // Re-attaches a group that already exists in the CoreCrypto database.
  const ensureGroup = async (roomId) => {
    if (conversations.has(roomId)) return true
    const exists = await core.transaction((ctx) => ctx.conversationExists(conversationId(roomId)))
    if (exists) conversations.add(roomId)
    return exists
  }

  credential = await core.transaction(async (ctx) => {
    await ctx.mlsInit(clientId, mlsTransport)
    return ctx.addCredential(cc.Credential.basic(suite, clientId))
  })

  const addMemberInternal = async (roomId, keyPackage, meta = {}) => {
    lastBundle = null
    pendingMeta = {
      roomId,
      targetUserId: meta.targetUserId ?? null,
      targetClientId: meta.targetClientId ?? null,
      pendingAddId: meta.pendingAddId ?? null
    }
    try {
      epoch = Number(await core.transaction((ctx) => ctx.conversationEpoch(conversationId(roomId))))
      pendingMeta.epoch = epoch
      await core.transaction(async (ctx) => {
        await ctx.addClientsToConversation(conversationId(roomId), [keyPackage])
        await ctx.commitPendingProposals(conversationId(roomId))
      })
      epoch = Number(await core.transaction((ctx) => ctx.conversationEpoch(conversationId(roomId))))
    } finally {
      pendingMeta = {}
    }
    return lastBundle
  }

  const removeMatchingIdsInternal = async (roomId, matches) => {
    if (!(await ensureGroup(roomId))) return null
    lastBundle = null
    pendingMeta = { roomId }
    try {
      epoch = Number(await core.transaction((ctx) => ctx.conversationEpoch(conversationId(roomId))))
      pendingMeta.epoch = epoch
      const ids = await core.transaction((ctx) => ctx.getClientIds(conversationId(roomId)))
      const targets = ids.filter((id) => matches(id.deserialize()))
      if (targets.length === 0) return null
      await core.transaction(async (ctx) => {
        await ctx.removeClientsFromConversation(conversationId(roomId), targets)
        await ctx.commitPendingProposals(conversationId(roomId))
      })
      epoch = Number(await core.transaction((ctx) => ctx.conversationEpoch(conversationId(roomId))))
    } finally {
      pendingMeta = {}
    }
    return lastBundle
  }

  const removeMembersInternal = async (roomId, targetUserIds = []) => {
    const uuids = new Set()
    for (const target of targetUserIds ?? []) uuids.add(await asUuid(target))
    return removeMatchingIdsInternal(roomId, (parsed) =>
      uuids.has(parsed.userId.toString())
    )
  }

  const removeClientInternal = async (roomId, userId, clientId) => {
    if (!clientId) return removeMembersInternal(roomId, [userId])
    const uuid = await asUuid(userId)
    const deviceId = deviceIdForClientId(clientId)
    return removeMatchingIdsInternal(roomId, (parsed) =>
      parsed.userId.toString() === uuid && parsed.deviceId.toU64() === deviceId
    )
  }

  const encryptInternal = async (roomId, plaintext) => {
    await ensureGroup(roomId)
    // A group created here or joined from a Welcome starts at an epoch the
    // cached counter has not seen; the server compares the submitted epoch
    // with the room's current epoch, so always read it from the conversation.
    epoch = Number(await core.transaction((ctx) => ctx.conversationEpoch(conversationId(roomId))))
    const ciphertext = await core.transaction(
      (ctx) => ctx.encryptMessage(conversationId(roomId), encoder.encode(plaintext))
    )
    return { ciphertext: toBase64(ciphertext), epoch }
  }

  const decryptInternal = async (roomId, wireOrMessage) => {
    await ensureGroup(roomId)
    const bytes = typeof wireOrMessage === 'string'
      ? fromBase64Url(wireOrMessage)
      : (wireOrMessage?.ciphertext ? fromBase64Url(wireOrMessage.ciphertext) : wireOrMessage)
    const decrypted = await core.transaction((ctx) => ctx.decryptMessage(conversationId(roomId), bytes))
    const text = decrypted.inner?.plaintext ?? decrypted.plaintext
    const tag = decrypted.tag ?? decrypted.kind ?? null
    return {
      kind: tag === 'Text' ? 'applicationMessage' : (tag ?? null),
      plaintext: text ? decoder.decode(text) : null
    }
  }

  return {
    engineKind: 'corecrypto',
    module: cc,
    core,
    clientId,
    credential,
    userId,

    hasGroup: (roomId) => conversations.has(roomId),

    hasUser: (roomId, userId) => serialize(async () => {
      try {
        if (!(await ensureGroup(roomId))) return false
        const uuid = await asUuid(userId)
        const ids = await core.transaction((ctx) => ctx.getClientIds(conversationId(roomId)))
        return ids.some((id) => id.deserialize().userId.toString() === uuid)
      } catch {
        return false
      }
    }),

    hasClient: (roomId, userId, clientId) => serialize(async () => {
      if (!clientId) return false
      try {
        if (!(await ensureGroup(roomId))) return false
        const uuid = await asUuid(userId)
        const expected = deviceIdForClientId(clientId)
        const ids = await core.transaction((ctx) => ctx.getClientIds(conversationId(roomId)))
        return ids.some((id) => {
          const parsed = id.deserialize()
          return parsed.userId.toString() === uuid && parsed.deviceId.toU64() === expected
        })
      } catch {
        return false
      }
    }),

    ensureGroup: (roomId) => serialize(() => ensureGroup(roomId)),

    generateKeyPackage() {
      return core.transaction((ctx) => ctx.generateKeyPackage(credential))
    },

    createGroup(roomId) {
      return serialize(async () => {
        if (!(await ensureGroup(roomId))) {
          await core.transaction((ctx) => ctx.createConversation(conversationId(roomId), credential))
          conversations.add(roomId)
        }
        return { roomId }
      })
    },

    /** Adds a member. The transport delivers the welcome and commit before CoreCrypto merges. */
    addMember: (roomId, keyPackage, meta) => serialize(() => addMemberInternal(roomId, keyPackage, meta)),

    /** Removes every client of the target users. The transport delivers the commit. */
    removeMembers: (roomId, targetUserIds) => serialize(() => removeMembersInternal(roomId, targetUserIds)),

    /** Removes one exact client leaf. The transport delivers the commit. */
    removeClient: (roomId, userId, clientId) =>
      serialize(() => removeClientInternal(roomId, userId, clientId)),

    joinFromWelcome(roomId, welcome) {
      return serialize(async () => {
        const joined = await core.transaction((ctx) => ctx.processWelcomeMessage(welcome))
        conversations.add(roomId)
        return joined
      })
    },

    encryptMessage: (roomId, plaintext) => serialize(() => encryptInternal(roomId, plaintext)),

    decryptMessage: (roomId, wireOrMessage) => serialize(() => decryptInternal(roomId, wireOrMessage)),

    /** Current group epoch, or null when the group is not in the keystore. */
    getEpoch: (roomId) => serialize(async () => {
      if (!(await ensureGroup(roomId))) return null
      return Number(await core.transaction((ctx) => ctx.conversationEpoch(conversationId(roomId))))
    }),

    /** CoreCrypto persists its own state in its database. */
    exportGroupState: () => null,

    deleteGroup(roomId) {
      conversations.delete(roomId)
    }
  }
}

export { fromBase64Url as decodeBase64Url, toBase64Url as encodeBase64Url }
