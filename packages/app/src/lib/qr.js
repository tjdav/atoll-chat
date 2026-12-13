/**
 * QR rendering for shareable links (V2-47c).
 *
 * The QR library is loaded on demand: most screens never show a code.
 */

/**
 * Renders text as a PNG data URL.
 *
 * @param {string} text
 * @param {{ size?: number, margin?: number }} [options]
 * @returns {Promise<string>}
 */
export async function toQrDataUrl (text, { size = 180, margin = 1 } = {}) {
  if (!text) throw new Error('Nothing to encode')
  const { default: QRCode } = await import('qrcode')
  return QRCode.toDataURL(String(text), {
    width: size,
    margin,
    errorCorrectionLevel: 'M',
    color: { dark: '#111111', light: '#ffffff' }
  })
}
