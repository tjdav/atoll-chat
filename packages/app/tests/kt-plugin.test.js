import { testContext } from './helpers/context.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import ktPlugin from '../src/plugins/kt-plugin.js'

const encoder = new TextEncoder()
const b64url = (bytes) => Buffer.from(bytes).toString('base64url')

const createKt = async () => (await ktPlugin.client.context(testContext({})))(testContext({}))

const largestPowerOfTwoLessThan = (n) => {
  let k = 1
  while (k * 2 < n) k *= 2
  return k
}

// Mirrors the server's RFC 6962 root computation.
const computeRoot = async (kt, hashes) => {
  if (hashes.length === 1) return hashes[0]
  const k = largestPowerOfTwoLessThan(hashes.length)
  return kt.internalHash(await computeRoot(kt, hashes.slice(0, k)), await computeRoot(kt, hashes.slice(k)))
}

// Mirrors the server's proof generation (leaf level first).
const generateProof = async (kt, hashes, index) => {
  if (hashes.length === 1) return []
  const k = largestPowerOfTwoLessThan(hashes.length)
  if (index < k) {
    const proof = await generateProof(kt, hashes.slice(0, k), index)
    proof.push(await computeRoot(kt, hashes.slice(k)))
    return proof
  }
  const proof = await generateProof(kt, hashes.slice(k), index - k)
  proof.push(await computeRoot(kt, hashes.slice(0, k)))
  return proof
}

const buildTree = async (kt, size) => {
  const leaves = []
  for (let i = 0; i < size; i += 1) {
    leaves.push(await kt.leafHash(encoder.encode(`leaf-${i}`)))
  }
  return { leaves, root: await computeRoot(kt, leaves) }
}

test('inclusion proofs verify for every index across RFC 6962 tree shapes', async () => {
  const kt = await createKt()
  for (const size of [1, 2, 3, 4, 7, 8, 15, 16, 21]) {
    const { leaves, root } = await buildTree(kt, size)
    for (let index = 0; index < size; index += 1) {
      const proof = await generateProof(kt, leaves, index)
      assert.equal(await kt.verifyInclusion({
        leafHash: leaves[index], leafIndex: index, treeSize: size, proof, rootHash: root
      }), true, `size ${size} index ${index}`)
    }
  }
})

test('tampered proofs, wrong leaves and out-of-bounds indices are rejected', async () => {
  const kt = await createKt()
  const { leaves, root } = await buildTree(kt, 7)
  const proof = await generateProof(kt, leaves, 3)

  const tampered = proof.map((hash) => new Uint8Array(hash))
  tampered[0][0] ^= 0xff
  assert.equal(await kt.verifyInclusion({ leafHash: leaves[3], leafIndex: 3, treeSize: 7, proof: tampered, rootHash: root }), false)

  assert.equal(await kt.verifyInclusion({ leafHash: leaves[2], leafIndex: 3, treeSize: 7, proof, rootHash: root }), false)
  assert.equal(await kt.verifyInclusion({ leafHash: leaves[3], leafIndex: 7, treeSize: 7, proof, rootHash: root }), false)
  assert.equal(await kt.verifyInclusion({ leafHash: leaves[3], leafIndex: 3, treeSize: 9, proof, rootHash: root }), false)
})

test('verifyUser checks inclusion and the signed tree head, then caches', async () => {
  const kt = await createKt()
  const { leaves, root } = await buildTree(kt, 3)
  const index = 1
  const proof = await generateProof(kt, leaves, index)
  const treeSize = 3

  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const input = new Uint8Array(8 + root.length)
  new DataView(input.buffer).setBigUint64(0, BigInt(treeSize), false)
  input.set(root, 8)
  const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, input))

  const response = {
    user_id: 'u1',
    leaf_index: index,
    leaf_hash: b64url(leaves[index]),
    identity_pubkey: b64url(publicKey),
    inclusion_proof: proof.map(b64url),
    tree_head: { tree_size: treeSize, root_hash: b64url(root), signature: b64url(signature) },
    auditor_signatures: [{ auditor_id: 'a1', signature: b64url(signature) }]
  }

  const result = await kt.verifyUser(response, { serverPublicKey: publicKey })
  assert.equal(result.included, true)
  assert.equal(result.serverSigned, true)
  assert.equal(result.auditors, 1)
  assert.equal(kt.verifiedUser('u1').included, true)

  kt.invalidate('u1')
  assert.equal(kt.verifiedUser('u1'), null)

  const tamperedSignature = new Uint8Array(signature)
  tamperedSignature[0] ^= 0xff
  const bad = await kt.verifyUser({
    ...response,
    tree_head: { ...response.tree_head, signature: b64url(tamperedSignature) }
  }, { serverPublicKey: publicKey })
  assert.equal(bad.included, true)
  assert.equal(bad.serverSigned, false)

  const badProof = await kt.verifyUser({ ...response, inclusion_proof: [b64url(new Uint8Array(32))] })
  assert.equal(badProof.included, false)
})
