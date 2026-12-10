import assert from 'node:assert/strict'
import { test } from 'node:test'

import { x25519 } from '@noble/curves/ed25519.js'

import { decryptChunks, encryptForRecipient } from '../src/lib/p2p/encryption.js'
import { establishDataChannel } from '../src/lib/p2p/connection.js'
import { receiveFile, sendFile } from '../src/lib/p2p/session.js'
import {
  cancelTransfer,
  receiveTransfer,
  resumeTransfer,
  sendTransfer
} from '../src/lib/p2p/transfer.js'

const keyPair = () => {
  const privateKey = crypto.getRandomValues(new Uint8Array(32))
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) }
}

const createChannelPair = () => {
  const make = () => ({
    onmessage: null,
    onclose: null,
    closed: false,
    peer: null,
    send(data) {
      queueMicrotask(() => this.peer.onmessage?.({ data }))
    },
    close() {
      if (this.closed) return
      this.closed = true
      this.peer.closed = true
      queueMicrotask(() => this.peer.onclose?.())
    }
  })
  const a = make()
  const b = make()
  a.peer = b
  b.peer = a
  return { a, b }
}

const chunksOf = (count) => Array.from({ length: count }, (_, index) => ({
  index,
  nonce: 'nonce',
  data: `chunk-${index}`
}))

test('p2p encryption round-trips and binds chunk order', async () => {
  const recipient = keyPair()
  const bytes = crypto.getRandomValues(new Uint8Array(40_000))
  const envelope = await encryptForRecipient(bytes, recipient.publicKey, { chunkSize: 16_384 })

  assert.equal(envelope.total, 3)
  assert.equal(envelope.size, 40_000)
  assert.deepEqual(await decryptChunks(envelope, recipient.privateKey), bytes)

  const tampered = structuredClone(envelope)
  tampered.chunks[1].index = 2
  await assert.rejects(decryptChunks(tampered, recipient.privateKey))
})

test('p2p encryption is unique per recipient', async () => {
  const alice = keyPair()
  const bob = keyPair()
  const bytes = new TextEncoder().encode('shared file')

  const forAlice = await encryptForRecipient(bytes, alice.publicKey)
  const forBob = await encryptForRecipient(bytes, bob.publicKey)

  assert.notEqual(forAlice.ephemeralPublicKey, forBob.ephemeralPublicKey)
  assert.notEqual(forAlice.chunks[0].data, forBob.chunks[0].data)
  assert.deepEqual(await decryptChunks(forAlice, alice.privateKey), bytes)
  await assert.rejects(decryptChunks(forAlice, bob.privateKey))
})

test('sendTransfer and receiveTransfer move every chunk with a bounded window', async () => {
  const { a, b } = createChannelPair()
  const chunks = chunksOf(25)
  const sent = []
  const received = []

  const receiving = receiveTransfer(b, { onProgress: (event) => received.push(event.received) })
  await sendTransfer(a, chunks, { windowSize: 10, onProgress: (event) => sent.push(event.sent) })
  const result = await receiving

  assert.deepEqual(result.map((chunk) => chunk.index), chunks.map((chunk) => chunk.index))
  assert.equal(sent.at(-1), 25)
  assert.equal(received.at(-1), 25)
})

test('a dropped transfer resumes from the last acknowledged chunk', async () => {
  const { a, b } = createChannelPair()
  const chunks = chunksOf(30)
  const resumed = []

  const receiving = receiveTransfer(b, {
    initialChunks: chunks.slice(0, 10),
    onResume: (from) => resumed.push(from)
  })
  await resumeTransfer(a, chunks, 10)
  const result = await receiving

  assert.deepEqual(resumed, [10])
  assert.equal(result.length, 30)
})

test('cancelTransfer rejects the sender', async () => {
  const { a, b } = createChannelPair()
  const sending = sendTransfer(a, chunksOf(5), { windowSize: 2 })
  await new Promise((resolve) => setTimeout(resolve, 5))

  cancelTransfer(b)
  await assert.rejects(sending, { name: 'TransferCancelledError' })
})

test('receiving rejects when the sender cancels', async () => {
  const { a, b } = createChannelPair()
  const receiving = receiveTransfer(b)
  cancelTransfer(a)
  await assert.rejects(receiving, { name: 'TransferCancelledError' })
})

test('a closed channel fails an in-flight send', async () => {
  const { a, b } = createChannelPair()
  const sending = sendTransfer(a, chunksOf(5), { windowSize: 2 })
  await new Promise((resolve) => setTimeout(resolve, 5))

  b.close()
  await assert.rejects(sending, { name: 'TransferChannelClosedError' })
})

test('an aborted send rejects with AbortError', async () => {
  const { a } = createChannelPair()
  const controller = new AbortController()
  const sending = sendTransfer(a, chunksOf(5), { signal: controller.signal, windowSize: 2 })
  controller.abort()
  await assert.rejects(sending, { name: 'AbortError' })
})

class FakeChannel {
  constructor() {
    this.readyState = 'connecting'
    this.listeners = new Map()
  }

  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(callback)
  }

  removeEventListener(type, callback) {
    this.listeners.get(type)?.delete(callback)
  }

  open() {
    this.readyState = 'open'
    for (const callback of this.listeners.get('open') ?? []) callback()
  }
}

class FakePeerConnection {
  static instances = []
  static onRemote = null

  constructor(config) {
    this.config = config
    this.candidates = []
    this.remoteDescription = null
    this.closed = false
    FakePeerConnection.instances.push(this)
  }

  createDataChannel(label) {
    this.label = label
    this.channel = new FakeChannel()
    return this.channel
  }

  async createOffer() { return { type: 'offer', sdp: 'offer-sdp' } }
  async createAnswer() { return { type: 'answer', sdp: 'answer-sdp' } }
  async setLocalDescription(description) { this.localDescription = description }

  async setRemoteDescription(description) {
    this.remoteDescription = description
    FakePeerConnection.onRemote?.(this)
    this.channel?.open()
  }

  async addIceCandidate(candidate) {
    if (!this.remoteDescription) throw new Error('remote description missing')
    this.candidates.push(candidate)
  }

  close() { this.closed = true }
}

test('establishDataChannel negotiates as the offerer and queues early ICE', async () => {
  FakePeerConnection.onRemote = null
  FakePeerConnection.instances = []
  const sent = []
  const signals = [
    { type: 'candidate', candidate: { candidate: 'ice-1' } },
    { type: 'answer', sdp: 'answer-sdp' }
  ]

  const { pc, channel } = await establishDataChannel({
    PeerConnectionCtor: FakePeerConnection,
    sendSignal: (message) => sent.push(message),
    waitForSignal: async () => signals.shift()
  })

  assert.equal(pc.label, 'file-transfer')
  assert.equal(pc.remoteDescription.type, 'answer')
  assert.deepEqual(pc.candidates, [{ candidate: 'ice-1' }])
  assert.deepEqual(sent[0], { type: 'offer', sdp: 'offer-sdp' })
  assert.equal(channel.readyState, 'open')
})

test('establishDataChannel answers as the polite peer', async () => {
  FakePeerConnection.instances = []
  const sent = []
  const incoming = new FakeChannel()
  FakePeerConnection.onRemote = (pc) => {
    pc.ondatachannel?.({ channel: incoming })
    incoming.open()
  }
  const signals = [{ type: 'offer', sdp: 'remote-offer' }]

  const { channel } = await establishDataChannel({
    polite: true,
    PeerConnectionCtor: FakePeerConnection,
    sendSignal: (message) => sent.push(message),
    waitForSignal: async () => signals.shift()
  })

  assert.equal(channel, incoming)
  assert.deepEqual(sent[0], { type: 'answer', sdp: 'answer-sdp' })
})

test('establishDataChannel aborts and closes the peer connection', async () => {
  FakePeerConnection.instances = []
  FakePeerConnection.onRemote = null
  const controller = new AbortController()
  controller.abort()

  await assert.rejects(establishDataChannel({
    signal: controller.signal,
    PeerConnectionCtor: FakePeerConnection,
    waitForSignal: async () => ({ type: 'answer', sdp: 'answer-sdp' })
  }), { name: 'AbortError' })

  assert.equal(FakePeerConnection.instances.at(-1).closed, true)
})

test('sendFile encrypts for the recipient key from the answer', async () => {
  const recipient = keyPair()
  const bytes = crypto.getRandomValues(new Uint8Array(30_000))
  const channel = {
    sent: [],
    closed: false,
    onmessage: null,
    send(data) {
      this.sent.push(data)
      const frame = JSON.parse(data)
      if (frame.type === 'chunk') {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'ack', index: frame.index }) }))
      }
    },
    close() { this.closed = true }
  }
  const pc = { closed: false, close() { this.closed = true } }
  const relayed = []
  const signals = [
    { transfer_id: 't1', type: 'answer', sdp: 'answer', public_key: Buffer.from(recipient.publicKey).toString('base64url') }
  ]

  const result = await sendFile({
    file: new File([bytes], 'report.bin', { type: 'application/octet-stream' }),
    transferId: 't1',
    signalBus: { send: (message) => relayed.push(message), next: async () => signals.shift() },
    establishChannel: async ({ waitForSignal, sendSignal }) => {
      sendSignal({ type: 'offer', sdp: 'offer' })
      await waitForSignal({})
      return { pc, channel }
    }
  })

  assert.equal(result.transferId, 't1')
  assert.equal(relayed[0].type, 'offer')
  assert.equal(relayed[0].file.name, 'report.bin')
  assert.equal(relayed[0].file.size, bytes.length)
  const header = JSON.parse(channel.sent[0])
  assert.equal(header.type, 'header')
  assert.equal(header.name, 'report.bin')
  assert.equal(header.size, bytes.length)

  const chunks = channel.sent.slice(1)
    .map((frame) => JSON.parse(frame))
    .filter((frame) => frame.type === 'chunk')
  assert.equal(chunks.length, header.total)
  assert.deepEqual(await decryptChunks({
    ephemeralPublicKey: header.ephemeral_public_key,
    total: header.total,
    size: header.size,
    chunkSize: header.chunk_size,
    chunks
  }, recipient.privateKey), bytes)
  assert.equal(channel.closed, true)
  assert.equal(pc.closed, true)
})

test('receiveFile reassembles and decrypts a transfer', async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(20_000))
  const channel = { onmessage: null, onclose: null, send() {}, close() {} }
  const pc = { close() {} }
  let answerResolve
  const answerSent = new Promise((resolve) => { answerResolve = resolve })
  const signalBus = {
    send(message) {
      if (message.type === 'answer') answerResolve(message)
    },
    next: async () => ({ transfer_id: 't1', type: 'offer', sdp: 'offer' })
  }

  const receiving = receiveFile({
    signalBus,
    establishChannel: async ({ sendSignal }) => {
      sendSignal({ type: 'answer', sdp: 'answer' })
      return { pc, channel }
    }
  })

  const answer = await answerSent
  await Promise.resolve()
  const recipientPublicKey = new Uint8Array(Buffer.from(answer.public_key, 'base64url'))
  const envelope = await encryptForRecipient(bytes, recipientPublicKey)
  channel.onmessage({
    data: JSON.stringify({
      type: 'header',
      transfer_id: 't1',
      name: 'photo.bin',
      mime_type: 'application/octet-stream',
      size: bytes.length,
      ephemeral_public_key: envelope.ephemeralPublicKey,
      total: envelope.total,
      chunk_size: envelope.chunkSize
    })
  })
  for (const chunk of envelope.chunks) {
    channel.onmessage({
      data: JSON.stringify({ type: 'chunk', index: chunk.index, total: envelope.total, nonce: chunk.nonce, data: chunk.data })
    })
  }
  channel.onmessage({ data: JSON.stringify({ type: 'complete', total: envelope.total }) })

  const result = await receiving
  assert.equal(result.transferId, 't1')
  assert.equal(result.name, 'photo.bin')
  assert.deepEqual(result.bytes, bytes)
})

test('sendFile surfaces a recipient decline', async () => {
  const signalBus = {
    send: () => {},
    next: async () => ({ transfer_id: 't1', type: 'decline' })
  }
  await assert.rejects(sendFile({
    file: new File([new Uint8Array(4)], 'x.bin', { type: 'application/octet-stream' }),
    transferId: 't1',
    signalBus,
    establishChannel: async ({ waitForSignal }) => {
      await waitForSignal({})
      return { pc: { close() {} }, channel: { send() {}, close() {} } }
    }
  }), { name: 'TransferCancelledError' })
})
