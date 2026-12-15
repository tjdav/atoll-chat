/**
 * Call audio output routing (V2-65).
 *
 * The speaker toggle picks an output device among those the platform
 * exposes. Mobile earpiece/Bluetooth routing is owned by the native audio
 * session (CallKit, V2-70); on the web this is the only mechanism available.
 */

/**
 * Picks the output device for the current speaker state.
 *
 * Speaker on uses the default output; speaker off prefers any other output
 * (e.g. a headset) and falls back to null (leave the element unchanged) when
 * the platform exposes only one.
 *
 * @param {Array<{kind: string, deviceId: string}>} devices
 * @param {boolean} speakerOn
 */
export function pickOutputDevice(devices, speakerOn) {
  const outputs = (devices ?? []).filter((device) => device?.kind === 'audiooutput')
  if (outputs.length === 0) return null
  if (speakerOn) return outputs.find((device) => device.deviceId === 'default') ?? outputs[0]
  return outputs.find((device) => device.deviceId !== 'default') ?? null
}

/**
 * Applies an output device to one media element when the platform supports
 * it. Resolves to whether the sink was changed.
 *
 * @param {HTMLMediaElement} element
 * @param {string | null | undefined} deviceId
 */
export async function applyAudioOutput(element, deviceId) {
  if (!element || typeof element.setSinkId !== 'function' || !deviceId) return false
  try {
    await element.setSinkId(deviceId)
    return true
  } catch {
    return false
  }
}

/**
 * Routes every media element of `root` for the given speaker state.
 *
 * @param {{ querySelectorAll: (selector: string) => Iterable<HTMLMediaElement> }} root
 * @param {boolean} speakerOn
 * @param {{ enumerateDevices?: () => Promise<Array<{kind: string, deviceId: string}>> }} [media]
 */
export async function routeCallAudio(root, speakerOn, media = globalThis.navigator?.mediaDevices) {
  if (!root || typeof media?.enumerateDevices !== 'function') return 0
  let devices = []
  try {
    devices = await media.enumerateDevices()
  } catch {
    return 0
  }
  const device = pickOutputDevice(devices, speakerOn)
  if (!device) return 0
  let routed = 0
  for (const element of root.querySelectorAll('audio, video')) {
    if (await applyAudioOutput(element, device.deviceId)) routed += 1
  }
  return routed
}
