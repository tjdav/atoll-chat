/**
 * Chooses the in-call stage layout (client spec §7.7).
 *
 * One-to-one calls keep the big-stage treatment (remote video, or the
 * caller's avatar and waveform). Group calls switch to a grid, with a
 * dedicated audio-only variant so voice rooms do not render black video
 * tiles.
 *
 * @param {{ remoteCount?: number, isVideoMode?: boolean, hasLocalVideo?: boolean }} [options]
 * @returns {'voice-1to1' | 'video-1to1' | 'voice-group' | 'video-group-grid'}
 */
export function callLayout({ remoteCount = 0, isVideoMode = false, hasLocalVideo = false } = {}) {
  if (remoteCount >= 2) return isVideoMode ? 'video-group-grid' : 'voice-group'
  if (isVideoMode || hasLocalVideo) return 'video-1to1'
  return 'voice-1to1'
}

/**
 * Splits group-call participants into the focused tile and the filmstrip.
 *
 * A pinned participant stays focused; otherwise the first participant is
 * focused (auto-switching to the active speaker is a follow-up).
 *
 * @param {string[]} peerKeys
 * @param {string | null} [pinned]
 * @returns {{ main: string | null, strip: string[] }}
 */
export function focusOrder(peerKeys = [], pinned = null) {
  const keys = [...new Set((peerKeys ?? []).filter(Boolean))]
  if (keys.length === 0) return { main: null, strip: [] }
  const main = pinned && keys.includes(pinned) ? pinned : keys[0]
  return { main, strip: keys.filter((key) => key !== main) }
}
