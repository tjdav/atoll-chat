/**
 * MLS engine backed by Wire CoreCrypto (client spec §3.5).
 *
 * Mirrors the shape of the ts-mls engine (`mls-engine.js`) so callers can be
 * switched over incrementally. CoreCrypto owns its keystore and commits are
 * transport-driven: a commit is merged only after `sendCommitBundle` succeeds.
 */

let loadedModule = null

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const toBase64Url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const fromBase64Url = (value) => {
  let base64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4) base64 += '='
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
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
 *   transport: { sendCommitBundle: (bundle: object) => Promise<void>, prepareForTransport?: (secret: object) => Promise<object> },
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
  const database = options.database ?? await cc.Database.inMemory()
  const core = cc.CoreCrypto.new(database)
  const clientId = new cc.ClientId(new cc.Uuid(userId), new cc.DeviceId(deviceId), domain)
  const suite = cc.CipherSuite.Mls128Dhkemx25519Aes128gcmSha256Ed25519

  const conversations = new Set()
  let lastBundle = null
  let epoch = 0
  let credential = null

  const mlsTransport = {
    async sendCommitBundle(bundle) {
      lastBundle = bundle
      await transport?.sendCommitBundle?.(bundle)
    },
    async prepareForTransport(secret) {
      if (!transport?.prepareForTransport) throw new Error('History sharing is unsupported')
      return transport.prepareForTransport(secret)
    }
  }

  const conversationId = (roomId) => new cc.ConversationId(encoder.encode(String(roomId)))

  credential = await core.transaction(async (ctx) => {
    await ctx.mlsInit(clientId, mlsTransport)
    return ctx.addCredential(cc.Credential.basic(suite, clientId))
  })

  return {
    module: cc,
    core,
    clientId,
    credential,

    hasGroup: (roomId) => conversations.has(roomId),

    generateKeyPackage() {
      return core.transaction((ctx) => ctx.generateKeyPackage(credential))
    },

    async createGroup(roomId) {
      await core.transaction((ctx) => ctx.createConversation(conversationId(roomId), credential))
      conversations.add(roomId)
      return { roomId }
    },

    /** Adds a member and returns the commit bundle delivered through the transport. */
    async addMember(roomId, keyPackage) {
      lastBundle = null
      await core.transaction(async (ctx) => {
        await ctx.addClientsToConversation(conversationId(roomId), [keyPackage])
        await ctx.commitPendingProposals(conversationId(roomId))
      })
      epoch += 1
      return lastBundle
    },

    async joinFromWelcome(roomId, welcome) {
      const joined = await core.transaction((ctx) => ctx.processWelcomeMessage(welcome))
      conversations.add(roomId)
      return joined
    },

    async encryptMessage(roomId, plaintext) {
      const ciphertext = await core.transaction(
        (ctx) => ctx.encryptMessage(conversationId(roomId), encoder.encode(plaintext))
      )
      return { ciphertext: toBase64Url(ciphertext), epoch }
    },

    async decryptMessage(roomId, wireOrMessage) {
      const bytes = typeof wireOrMessage === 'string'
        ? fromBase64Url(wireOrMessage)
        : (wireOrMessage?.ciphertext ? fromBase64Url(wireOrMessage.ciphertext) : wireOrMessage)
      const decrypted = await core.transaction((ctx) => ctx.decryptMessage(conversationId(roomId), bytes))
      const text = decrypted.inner?.plaintext ?? decrypted.plaintext
      return { plaintext: text ? decoder.decode(text) : '' }
    },

    /** CoreCrypto persists its own state in its database. */
    exportGroupState: () => null,

    deleteGroup(roomId) {
      conversations.delete(roomId)
    }
  }
}
