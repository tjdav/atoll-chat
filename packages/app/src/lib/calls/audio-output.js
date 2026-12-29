import { setCallAudioOutput } from './call-audio.js'

/**
 * Call audio output routing (V2-65).
 *
 * On the web the speaker toggle picks an output device via setSinkId. On
 * Capacitor Android/iOS, where setSinkId is unavailable, the tracked
 * CallAudio plugin selects the speaker/earpiece in the native audio session.
 */

/**
 * Picks the output device for the current speaker state.
 *
 * Speaker on uses the default output; speaker off prefers any other output
 * (e.g. a headset) and falls back to null (leave the element unchanged) when
 * the platform exposes only one. Platforms without an earpiece toggle
 * (desktop) pass allowAlternateOutput: false so audio stays on the system
 * default output.
 *
 * @param {Array<{kind: string, deviceId: string}>} devices
 * @param {boolean} speakerOn
 * @param {{ allowAlternateOutput?: boolean }} [options]
 */
export function pickOutputDevice(devices, speakerOn, { allowAlternateOutput = true } = {}) {
  const outputs = (devices ?? []).filter((device) => device?.kind === 'audiooutput')
  if (outputs.length === 0) return null
  if (speakerOn || !allowAlternateOutput) {
    return outputs.find((device) => device.deviceId === 'default') ?? outputs[0]
  }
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

const nativeCallAudio = () => {
  if (typeof globalThis === 'undefined') return null
  return globalThis.window?.Capacitor?.Plugins?.CallAudio ??
    globalThis.Capacitor?.Plugins?.CallAudio ?? null
}

/**
 * Applies the native speaker/earpiece route when the CallAudio plugin exists.
 * Resolves to whether the native bridge was invoked successfully.
 *
 * @param {boolean} speakerOn
 */
export async function setNativeSpeaker(speakerOn) {
  const plugin = nativeCallAudio()
  if (!plugin || typeof plugin.setSpeaker !== 'function') return false
  try {
    await plugin.setSpeaker({ enabled: Boolean(speakerOn) })
    return true
  } catch {
    return false
  }
}

/**
 * Restores normal audio mode after a call ends. Resolves to whether the
 * native CallAudio plugin handled the reset.
 */
export async function resetNativeCallAudio() {
  const plugin = nativeCallAudio()
  if (!plugin || typeof plugin.reset !== 'function') return false
  try {
    await plugin.reset()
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
 * @param {{ allowAlternateOutput?: boolean }} [options]
 */
export async function routeCallAudio(
  root,
  speakerOn,
  media = globalThis.navigator?.mediaDevices,
  options = {}
) {
  if (!root || typeof media?.enumerateDevices !== 'function') return 0
  let devices = []
  try {
    devices = await media.enumerateDevices()
  } catch {
    return 0
  }
  const device = pickOutputDevice(devices, speakerOn, options)
  if (!device) return 0
  void setCallAudioOutput(device.deviceId)
  let routed = 0
  for (const element of root.querySelectorAll('audio, video')) {
    if (await applyAudioOutput(element, device.deviceId)) routed += 1
  }
  return routed
}
