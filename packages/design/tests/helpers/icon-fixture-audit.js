import { inflateSync } from 'node:zlib'

const paeth = (a, b, c) => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/** Minimal 8-bit PNG decoder for Playwright screenshots (RGB/RGBA, no interlace). */
export const decodePng = (buffer) => {
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  let bitDepth = 0
  const idat = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[12] !== 0) throw new Error('interlaced PNG is not supported')
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
  }
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth}`)
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0
  if (!channels) throw new Error(`unsupported PNG color type ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(width * height * channels)
  let src = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src++]
    for (let x = 0; x < stride; x += 1) {
      const value = raw[src++]
      const left = x >= channels ? out[y * stride + x - channels] : 0
      const up = y > 0 ? out[(y - 1) * stride + x] : 0
      const upLeft = x >= channels && y > 0 ? out[(y - 1) * stride + x - channels] : 0
      let reconstructed = value
      if (filter === 1) reconstructed = value + left
      else if (filter === 2) reconstructed = value + up
      else if (filter === 3) reconstructed = value + Math.floor((left + up) / 2)
      else if (filter === 4) reconstructed = value + paeth(left, up, upLeft)
      else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`)
      out[y * stride + x] = reconstructed & 0xff
    }
  }
  return { width, height, channels, data: out }
}

export const pixelAt = (image, x, y) => {
  const px = Math.max(0, Math.min(image.width - 1, Math.round(x)))
  const py = Math.max(0, Math.min(image.height - 1, Math.round(y)))
  const index = (py * image.width + px) * image.channels
  const data = image.data
  if (image.channels === 1) return [data[index], data[index], data[index], 255]
  if (image.channels === 2) return [data[index], data[index], data[index], data[index + 1]]
  if (image.channels === 3) return [data[index], data[index + 1], data[index + 2], 255]
  return [data[index], data[index + 1], data[index + 2], data[index + 3]]
}

export const parseCssColor = (value) => {
  const text = String(value || '').trim().toLowerCase()
  if (!text || text === 'none' || text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (text.startsWith('#')) {
    const hex = text.slice(1)
    const full = hex.length === 3 || hex.length === 4 ? hex.split('').map((c) => c + c).join('') : hex
    const r = parseInt(full.slice(0, 2), 16)
    const g = parseInt(full.slice(2, 4), 16)
    const b = parseInt(full.slice(4, 6), 16)
    const a = full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }
  const srgb = text.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\)$/)
  if (srgb) {
    const alpha = srgb[4] == null ? 1 : (srgb[4].endsWith('%') ? Number(srgb[4].slice(0, -1)) / 100 : Number(srgb[4]))
    return { r: Number(srgb[1]) * 255, g: Number(srgb[2]) * 255, b: Number(srgb[3]) * 255, a: alpha }
  }
  const rgb = text.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,\/]\s*([\d.]+%?))?\s*\)$/)
  if (rgb) {
    const alpha = rgb[4] == null ? 1 : (rgb[4].endsWith('%') ? Number(rgb[4].slice(0, -1)) / 100 : Number(rgb[4]))
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: alpha }
  }
  throw new Error(`unsupported color value: ${value}`)
}

export const compositeColor = (fg, bg, alpha = fg.a ?? 1) => {
  const a = Math.max(0, Math.min(1, alpha))
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1
  }
}

const linearize = (channel) => {
  const c = Math.max(0, Math.min(255, channel)) / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

export const luminance = (color) => 0.2126 * linearize(color.r) + 0.7152 * linearize(color.g) + 0.0722 * linearize(color.b)

export const contrastRatio = (a, b) => {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const rgbToLab = (color) => {
  const r = linearize(color.r)
  const g = linearize(color.g)
  const b = linearize(color.b)
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
  const y = (0.2126729 * r + 0.7151522 * g + 0.072175 * b) / 1
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883
  const f = (value) => value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116
  const fx = f(x)
  const fy = f(y)
  const fz = f(z)
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) }
}

export const deltaE2000 = (colorA, colorB) => {
  const a = rgbToLab(colorA)
  const b = rgbToLab(colorB)
  const C1 = Math.hypot(a.a, a.b)
  const C2 = Math.hypot(b.a, b.b)
  const Cbar = (C1 + C2) / 2
  const G = 0.5 * (1 - Math.sqrt((Cbar ** 7) / (Cbar ** 7 + 25 ** 7)))
  const a1p = (1 + G) * a.a
  const a2p = (1 + G) * b.a
  const C1p = Math.hypot(a1p, a.b)
  const C2p = Math.hypot(a2p, b.b)
  const h1p = (Math.atan2(a.b, a1p) * 180 / Math.PI + 360) % 360
  const h2p = (Math.atan2(b.b, a2p) * 180 / Math.PI + 360) % 360
  const dLp = b.L - a.L
  const dCp = C2p - C1p
  let dhp = 0
  if (C1p * C2p !== 0) {
    if (Math.abs(h2p - h1p) <= 180) dhp = h2p - h1p
    else if (h2p - h1p > 180) dhp = h2p - h1p - 360
    else dhp = h2p - h1p + 360
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * Math.PI / 180) / 2)
  const Lbarp = (a.L + b.L) / 2
  const Cbarp = (C1p + C2p) / 2
  let hbarp = h1p + h2p
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2
    else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2
    else hbarp = (h1p + h2p - 360) / 2
  }
  const T = 1 - 0.17 * Math.cos((hbarp - 30) * Math.PI / 180) + 0.24 * Math.cos((2 * hbarp) * Math.PI / 180) + 0.32 * Math.cos((3 * hbarp + 6) * Math.PI / 180) - 0.2 * Math.cos((4 * hbarp - 63) * Math.PI / 180)
  const dTheta = 30 * Math.exp(-(((hbarp - 275) / 25) ** 2))
  const RC = 2 * Math.sqrt((Cbarp ** 7) / (Cbarp ** 7 + 25 ** 7))
  const SL = 1 + (0.015 * (Lbarp - 50) ** 2) / Math.sqrt(20 + (Lbarp - 50) ** 2)
  const SC = 1 + 0.045 * Cbarp
  const SH = 1 + 0.015 * Cbarp * T
  const RT = -Math.sin((2 * dTheta) * Math.PI / 180) * RC
  return Math.sqrt((dLp / SL) ** 2 + (dCp / SC) ** 2 + (dHp / SH) ** 2 + RT * (dCp / SC) * (dHp / SH))
}

export const rgbToOklch = (color) => {
  const r = linearize(color.r)
  const g = linearize(color.g)
  const b = linearize(color.b)
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
  const l_ = Math.cbrt(l)
  const m_ = Math.cbrt(m)
  const s_ = Math.cbrt(s)
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const b2 = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  const C = Math.hypot(a, b2)
  const h = (Math.atan2(b2, a) * 180 / Math.PI + 360) % 360
  return { L, C, h }
}

export const hueDistance = (a, b) => {
  const diff = Math.abs(a - b) % 360
  return diff > 180 ? 360 - diff : diff
}

export const normalizeColor = (color) => ({ r: color.r, g: color.g, b: color.b, a: 1 })
