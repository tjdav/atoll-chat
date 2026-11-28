import { definePlugin } from 'coralite'

/** Level 2, position 20 — OPRF/MLS/session crypto facade with two-phase MLS commit. */
export default definePlugin({
  name: 'crypto',
  server: {
    context: (pluginContext) => (instanceContext) => ({ ready: () => false })
  },
  client: {
    context: (pluginContext) => (instanceContext) => ({
      opaque: () => null,
      mls: () => null,
      sessions: () => null,

      /**
       * Two-phase commit: prepare locally, POST, then merge on 2xx.
       * On 409 the pending commit is cleared, the winner is processed, and the commit is retried.
       */
      async commitPendingProposals(roomId, proposals, processWinner = () => {}) {
        const pending = { roomId, proposals, epoch: Date.now() }
        const path = `/api/v1/rooms/${encodeURIComponent(roomId)}/mls/commit`

        const response = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(pending)
        })

        if (response.ok) {
          const merged = await fetch(`${path}/merge`, { method: 'POST' })
          if (!merged.ok) throw new Error('MLS merge failed')
          return { status: 'merged', pending }
        }

        if (response.status === 409) {
          await fetch(`${path}/clear`, { method: 'POST' })
          await processWinner(await response.json().catch(() => null))
          return this.commitPendingProposals(roomId, proposals, processWinner)
        }

        throw new Error(`MLS commit failed with ${response.status}`)
      }
    })
  }
})
