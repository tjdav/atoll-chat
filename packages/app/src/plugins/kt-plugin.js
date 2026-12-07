import { definePlugin } from 'coralite'

/** Level 3, position 30 - key transparency hashing, inclusion proofs and snapshot verification. */
export default definePlugin({
  name: 'kt',
  server: {
    context: (_pluginContext) => (_instanceContext) => ({
      verifySnapshot: async () => false
    })
  },
  client: {
    context: (_pluginContext) => {
      const digest = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const toHex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

      const fromBase64Url = (value) => {
        const padded = String(value).replace(/-/g, '+').replace(/_/g, '/') +
          '='.repeat((4 - (String(value).length % 4)) % 4)
        const binary = atob(padded)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
        return bytes
      }

      const bytesEqual = (a, b) => {
        if (a.length !== b.length) return false
        let diff = 0
        for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i]
        return diff === 0
      }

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

      /** Largest power of two strictly less than n (RFC 6962 split). */
      const largestPowerOfTwoLessThan = (n) => {
        let k = 1
        while (k * 2 < n) k *= 2
        return k
      }

      const evaluateProof = async (current, index, size, proof, offset) => {
        if (size === 1) {
          if (offset !== proof.length) throw new Error('invalid proof length')
          return current
        }
        if (offset >= proof.length) throw new Error('invalid proof length')
        const k = largestPowerOfTwoLessThan(size)
        const sibling = proof[proof.length - 1 - offset]
        if (index < k) {
          const leftRoot = await evaluateProof(current, index, k, proof, offset + 1)
          return internalHash(leftRoot, sibling)
        }
        const rightRoot = await evaluateProof(current, index - k, size - k, proof, offset + 1)
        return internalHash(sibling, rightRoot)
      }

      return (_instanceContext) => {
        const verified = new Map()

        return {
          leafHash,
          internalHash,
          verifyLeaf: async (leaf, serverLeafHash) => {
            const expected = await leafHash(leaf)
            return toHex(expected) === String(serverLeafHash).toLowerCase()
          },
          verifySnapshot: async (signature, payload, publicKeyBytes) => {
            const key = await crypto.subtle.importKey('raw', publicKeyBytes, { name: 'Ed25519' }, false, ['verify'])
            return crypto.subtle.verify('Ed25519', key, signature, payload)
          },

          /** Signing input for a tree head: I2OSP(tree_size, 8) || root_hash. */
          treeHeadSigningInput: (treeSize, rootHash) => {
            const input = new Uint8Array(8 + rootHash.length)
            new DataView(input.buffer).setBigUint64(0, BigInt(treeSize), false)
            input.set(rootHash, 8)
            return input
          },

          /**
           * Verifies an RFC 6962 inclusion proof against the tree head root.
           *
           * @param {{ leafHash: Uint8Array, leafIndex: number, treeSize: number, proof: Uint8Array[], rootHash: Uint8Array }} params
           */
          verifyInclusion: async ({ leafHash: targetLeaf, leafIndex, treeSize, proof, rootHash }) => {
            if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= treeSize) return false
            try {
              const calculated = await evaluateProof(targetLeaf, leafIndex, treeSize, proof, 0)
              return bytesEqual(calculated, rootHash)
            } catch {
              return false
            }
          },

          /**
           * Verifies a `GET /kt/user/:id` response: inclusion against the
           * signed tree head, and (when the server KT key is known) the tree
           * head signature. Successful results are cached per user.
           *
           * @param {object} response
           * @param {{ serverPublicKey?: Uint8Array | null }} [options]
           */
          verifyUser: async (response, options = {}) => {
            const userId = response?.user_id
            const treeHead = response?.tree_head ?? {}
            const rootHash = fromBase64Url(treeHead.root_hash ?? '')
            const proof = (response?.inclusion_proof ?? []).map(fromBase64Url)
            const leaf = fromBase64Url(response?.leaf_hash ?? '')

            const included = await (async () => {
              if (!leaf.length || !rootHash.length) return false
              if (!Number.isInteger(response?.leaf_index)) return false
              return (await evaluateProof(leaf, response.leaf_index, Number(treeHead.tree_size), proof, 0)
                .then((calculated) => bytesEqual(calculated, rootHash))
                .catch(() => false))
            })()

            let serverSigned = null
            if (included && options.serverPublicKey && treeHead.signature) {
              try {
                serverSigned = await crypto.subtle.verify(
                  'Ed25519',
                  await crypto.subtle.importKey('raw', options.serverPublicKey, { name: 'Ed25519' }, false, ['verify']),
                  fromBase64Url(treeHead.signature),
                  (() => {
                    const input = new Uint8Array(8 + rootHash.length)
                    new DataView(input.buffer).setBigUint64(0, BigInt(treeHead.tree_size), false)
                    input.set(rootHash, 8)
                    return input
                  })()
                )
              } catch {
                serverSigned = false
              }
            }

            const result = {
              userId,
              identityPublicKey: response?.identity_pubkey ?? null,
              included,
              serverSigned,
              auditors: (response?.auditor_signatures ?? []).length,
              verifiedAt: Date.now()
            }
            if (included && serverSigned !== false) verified.set(userId, result)
            return result
          },

          verifiedUser: (userId) => verified.get(userId) ?? null,
          verifiedUsers: () => [...verified.values()],
          invalidate: (userId) => verified.delete(userId),
          clear: () => verified.clear()
        }
      }
    }
  }
})
