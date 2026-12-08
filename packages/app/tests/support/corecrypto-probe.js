/**
 * Browser probe for the persistent CoreCrypto keystore (experiment).
 * Bundled to public/assets/corecrypto-probe.js and imported by the spec.
 */
import {
  CipherSuite,
  ClientId,
  ConversationId,
  CoreCrypto,
  Credential,
  Database,
  DatabaseKey,
  DeviceId,
  Uuid,
  initWasmModule
} from '@wireapp/core-crypto/browser'

const encoder = new TextEncoder()
const CONVERSATION = 'probe-room'

let initialized = false

const ensureModule = async () => {
  if (!initialized) {
    await initWasmModule('/assets/corecrypto.wasm')
    initialized = true
  }
}

/**
 * @param {string | null} location null = in-memory
 * @param {number[]} keyBytes 32 bytes
 */
const detail = (error) => ({
  message: String(error?.message ?? error),
  shape: JSON.stringify(error, (key, value) => (typeof value === 'bigint' ? String(value) : value)).slice(0, 300)
})

export async function probe(location, keyBytes) {
  const steps = {}
  const step = async (label, fn) => {
    try {
      steps[label] = await fn()
      return steps[label]
    } catch (error) {
      steps[label] = detail(error)
      throw Object.assign(new Error(`${label}: ${steps[label].message} ${steps[label].shape}`), { steps })
    }
  }
  await step('module', ensureModule)
  const key = new Uint8Array(keyBytes)
  const database = await step('database', () => (location
    ? Database.open(location, new DatabaseKey(key))
    : Database.inMemory()))
  const core = CoreCrypto.new(database)
  const conversationId = new ConversationId(encoder.encode(CONVERSATION))

  const result = { location, existsBefore: null, created: false }
  try {
    await core.transaction(async (ctx) => {
      const clientId = new ClientId(
        new Uuid('00000000-0000-4000-8000-000000000001'),
        new DeviceId(1n),
        'probe'
      )
      await ctx.mlsInit(clientId, {
        sendCommitBundle: async () => {},
        prepareForTransport: async () => ({})
      })
      result.existsBefore = await ctx.conversationExists(conversationId)
      if (result.existsBefore) return
      const credential = await ctx.addCredential(
        Credential.basic(CipherSuite.Mls128Dhkemx25519Aes128gcmSha256Ed25519, clientId)
      )
      await ctx.createConversation(conversationId, credential)
      result.created = true
    })
  } catch (error) {
    throw Object.assign(new Error(`transaction: ${detail(error).message} ${detail(error).shape}`), { steps })
  }
  return result
}
