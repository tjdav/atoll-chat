/**
 * Tracks how long the app has been in the background.
 *
 * The lifecycle plugin only reports transitions, but notification routing
 * needs the elapsed time (the 30-second background rule): a message arriving
 * right after backgrounding should not push, because the user may come back.
 *
 * @param {{
 *   isForeground: () => boolean,
 *   subscribe: (onBackground: () => void, onForeground: () => void) => (() => void) | void,
 *   now?: () => number
 * }} options
 */
export function createBackgroundClock ({ isForeground, subscribe, now = () => Date.now() }) {
  let backgroundedAt = isForeground() ? null : now()

  const unsubscribe = subscribe?.(
    () => { if (backgroundedAt == null) backgroundedAt = now() },
    () => { backgroundedAt = null }
  )

  return {
    /** Milliseconds since backgrounding, or 0 while foregrounded. */
    backgroundedFor: () => (backgroundedAt == null ? 0 : Math.max(0, now() - backgroundedAt)),
    isForeground,
    dispose: () => { unsubscribe?.() }
  }
}
