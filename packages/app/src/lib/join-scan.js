/**
 * QR invite scanning support checks (V2-47c).
 *
 * The app deliberately has no QR-decoder dependency: it uses the platform's
 * BarcodeDetector (Chromium/Android WebView) and falls back to pasting the
 * code when the device cannot scan.
 */

/**
 * True when both the barcode detector and a camera API are available.
 *
 * @param {{ BarcodeDetector?: Function, mediaDevices?: { getUserMedia?: Function } }} [env]
 */
export function canScan({ BarcodeDetector = globalThis.BarcodeDetector, mediaDevices = globalThis.navigator?.mediaDevices } = {}) {
  return typeof BarcodeDetector === 'function' && typeof mediaDevices?.getUserMedia === 'function'
}

/**
 * Maps a camera failure to a short, user-facing reason.
 *
 * @param {Error & { name?: string }} error
 * @returns {'denied' | 'missing' | 'failed'}
 */
export function scanErrorKind(error) {
  const name = String(error?.name ?? '')
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'missing'
  return 'failed'
}

/** Stops every track of a camera stream (safe for null). */
export function stopStream(stream) {
  for (const track of stream?.getTracks?.() ?? []) {
    try { track.stop() } catch {}
  }
}
