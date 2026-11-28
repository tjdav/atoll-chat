import { definePlugin } from 'coralite'

/** Level 3, position 30 — key transparency leaf/internal hashing and snapshot verification. */
export default definePlugin({
  name: 'kt',
  server: {
    context: (pluginContext) => (instanceContext) => ({
      verifySnapshot: async () => false
    })
  },
  client: {
    context: (pluginContext) => {
      const digest = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const toHex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

      const leafHash = async (leaf) => {
        const prefixed = new Uint8Array(leaf.length + 1)
        prefixed[0] = 0x00
        prefixed.set(leaf, 1)
        return digest(prefixed)
      }

      const internalHash = async (left, right) => {
        const node = new Uint8Array(1 + left.length + right.length)
        node[0] = 0x01
        node.set(left, 1)
        node.set(right, 1 + left.length)
        return digest(node)
      }

      return (instanceContext) => ({
        leafHash,
        internalHash,
        verifyLeaf: async (leaf, serverLeafHash) => {
          const expected = await leafHash(leaf)
          return toHex(expected) === String(serverLeafHash).toLowerCase()
        },
        verifySnapshot: async (signature, payload, publicKeyBytes) => {
          const key = await crypto.subtle.importKey('raw', publicKeyBytes, { name: 'Ed25519' }, false, ['verify'])
          return crypto.subtle.verify('Ed25519', key, signature, payload)
        }
      })
    }
  }
})
