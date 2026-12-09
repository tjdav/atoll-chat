/**
 * Chunked P2P file transfer over an abstract data channel (client spec §10.3).
 *
 * The protocol is JSON frames: `chunk` (index/nonce/data/total), `ack`,
 * `complete`, `resume` and `cancel`. A sliding acknowledgement window bounds
 * the send buffer, and the receiver keeps chunks so a dropped channel can
 * resume from the last acknowledged index.
 *
 * The channel only needs `send(string)`, `close()`, `onmessage` and
 * (optionally) `onclose`/`readyState` - an RTCDataChannel satisfies this.
 */

export class TransferCancelledError extends Error {
  constructor(message = 'Transfer cancelled') {
    super(message)
    this.name = 'TransferCancelledError'
  }
}

export class TransferChannelClosedError extends Error {
  constructor(message = 'P2P channel closed') {
    super(message)
    this.name = 'TransferChannelClosedError'
  }
}

const abortError = () => {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  return err
}

const deferred = () => {
  const waiter = { target: 0 }
  waiter.promise = new Promise((resolve, reject) => {
    waiter.resolve = resolve
    waiter.reject = reject
  })
  return waiter
}

const parseFrame = (event) => {
  try {
    return JSON.parse(event?.data ?? event)
  } catch {
    return null
  }
}

/**
 * Sends chunks over a channel, waiting for acknowledgements every window.
 *
 * @param {object} channel
 * @param {Array<{ index: number, nonce: string, data: string }>} chunks
 * @param {{ signal?: AbortSignal, onProgress?: Function, windowSize?: number, startIndex?: number }} [options]
 */
export async function sendTransfer(channel, chunks, options = {}) {
  const { signal, onProgress, windowSize = 10, startIndex = 0 } = options
  const total = chunks.length
  const remaining = Math.max(0, total - startIndex)

  let acked = startIndex - 1
  let waiter = null
  let failure = null

  const settle = (index) => {
    acked = Math.max(acked, index)
    if (waiter && acked >= waiter.target) {
      waiter.resolve()
      waiter = null
    }
  }

  const fail = (error) => {
    failure = failure ?? error
    if (waiter) {
      waiter.reject(failure)
      waiter = null
    }
  }

  const onAbort = () => fail(abortError())
  signal?.addEventListener('abort', onAbort, { once: true })

  channel.onmessage = (event) => {
    const frame = parseFrame(event)
    if (!frame) return
    if (frame.type === 'ack') settle(Number(frame.index))
    else if (frame.type === 'cancel') fail(new TransferCancelledError())
  }
  channel.onclose = () => fail(new TransferChannelClosedError())

  const waitForAck = (target) => {
    if (failure) return Promise.reject(failure)
    if (acked >= target) return Promise.resolve()
    waiter = deferred()
    waiter.target = target
    return waiter.promise
  }

  try {
    if (signal?.aborted) throw abortError()
    for (let index = startIndex; index < total; index += 1) {
      if (failure) throw failure
      const chunk = chunks[index]
      channel.send(JSON.stringify({
        type: 'chunk',
        index,
        total,
        nonce: chunk.nonce,
        data: chunk.data
      }))
      const sent = index - startIndex + 1
      onProgress?.({ sent, total: remaining, percent: remaining ? Math.round((sent / remaining) * 100) : 100 })
      if (sent % windowSize === 0) await waitForAck(index)
    }
    channel.send(JSON.stringify({ type: 'complete', total }))
    await waitForAck(total - 1)
    onProgress?.({ sent: remaining, total: remaining, percent: 100 })
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * Receives chunks until `complete`, acknowledging every window and the last
 * chunk. Pass `initialChunks` after a reconnect to resume a partial transfer.
 *
 * @param {object} channel
 * @param {{ signal?: AbortSignal, onProgress?: Function, onComplete?: Function, windowSize?: number, initialChunks?: Array, onResume?: (from: number) => void }} [options]
 * @returns {Promise<Array<{ index: number, nonce: string, data: string }>>}
 */
export function receiveTransfer(channel, options = {}) {
  const {
    signal,
    onProgress,
    onComplete,
    windowSize = 10,
    initialChunks = [],
    onResume,
    onFrame
  } = options

  const chunks = new Map(initialChunks.map((chunk) => [chunk.index, chunk]))

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      callback(value)
    }
    const onAbort = () => finish(reject, abortError())
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) return onAbort()

    channel.onmessage = (event) => {
      const frame = parseFrame(event)
      if (!frame) return
      // Control frames (e.g. the file header) can be consumed by the caller.
      if (onFrame?.(frame)) return
      if (frame.type === 'chunk') {
        chunks.set(frame.index, { index: frame.index, nonce: frame.nonce, data: frame.data })
        const total = frame.total ?? null
        onProgress?.({
          received: chunks.size,
          total,
          percent: total ? Math.round((chunks.size / total) * 100) : null
        })
        if (frame.index % windowSize === windowSize - 1) {
          channel.send(JSON.stringify({ type: 'ack', index: frame.index }))
        }
      } else if (frame.type === 'resume') {
        onResume?.(Number(frame.from))
      } else if (frame.type === 'complete') {
        const total = frame.total ?? chunks.size
        channel.send(JSON.stringify({ type: 'ack', index: total - 1 }))
        const ordered = [...chunks.values()].sort((a, b) => a.index - b.index)
        onComplete?.(ordered)
        finish(resolve, ordered)
      } else if (frame.type === 'cancel') {
        finish(reject, new TransferCancelledError())
      }
    }
    channel.onclose = () => finish(reject, new TransferChannelClosedError())
  })
}

/** Announces a resume point and continues sending from it. */
export function resumeTransfer(channel, chunks, fromIndex, options = {}) {
  channel.send(JSON.stringify({ type: 'resume', from: fromIndex }))
  return sendTransfer(channel, chunks, { ...options, startIndex: fromIndex })
}

/** Cancels from either side: notifies the peer, closes the channel. */
export function cancelTransfer(channel, reason = 'cancelled') {
  try { channel.send(JSON.stringify({ type: 'cancel', reason })) } catch {}
  try { channel.close() } catch {}
}
