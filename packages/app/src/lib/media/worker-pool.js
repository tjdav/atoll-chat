/**
 * Runs async tasks with a concurrency cap (client spec §9.2). The cap is 2 on
 * desktop/tablet and 1 on mobile.
 */
export function createWorkerPool(concurrency = 2) {
  const limit = Math.max(1, concurrency)
  const queue = []
  let active = 0

  const tick = () => {
    while (active < limit && queue.length > 0) {
      const { task, resolve, reject } = queue.shift()
      active += 1
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active -= 1
          tick()
        })
    }
  }

  return {
    get active() { return active },
    get pending() { return queue.length },
    run(task) {
      return new Promise((resolve, reject) => {
        queue.push({ task, resolve, reject })
        tick()
      })
    }
  }
}

export function defaultConcurrency(navigatorRef = globalThis.navigator) {
  const userAgent = navigatorRef?.userAgent ?? ''
  return /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent) ? 1 : 2
}

/** Process-wide pool shared by every media operation. */
export const mediaPool = createWorkerPool(defaultConcurrency())
