/**
 * Runtime icon contrast audit helper.
 *
 * Samples every visible `<ui-icon>` in the page, resolves the actual painted
 * foreground/background colors (including alpha, ancestor opacity, and the
 * Solar duotone secondary layer) and reports WCAG contrast failures.
 */

export const ICON_CONTRAST_MIN = 3

export async function auditIconContrast(page, { min = ICON_CONTRAST_MIN, selector = 'ui-icon' } = {}) {
  return page.evaluate(({ min, selector }) => {
    const parseColor = (value) => {
      const text = String(value ?? '').trim().toLowerCase()
      if (!text || text === 'transparent' || text === 'none') return { r: 0, g: 0, b: 0, a: 0 }
      if (text.startsWith('#')) {
        const hex = text.slice(1)
        const full = hex.length === 3 || hex.length === 4
          ? hex.split('').map((c) => c + c).join('')
          : hex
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
      // Fallback: let the browser normalize through canvas if possible.
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 1
        canvas.height = 1
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#000000'
        ctx.fillStyle = text
        const normalized = ctx.fillStyle
        if (normalized && normalized !== '#000000') return parseColor(normalized)
      } catch {}
      return { r: 0, g: 0, b: 0, a: 1 }
    }
    const composite = (fg, bg) => {
      const a = Math.max(0, Math.min(1, fg.a))
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: 1
      }
    }
    const luminance = ({ r, g, b }) => {
      const lin = (channel) => {
        const c = Math.max(0, Math.min(255, channel)) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    }
    const contrast = (a, b) => {
      const la = luminance(a)
      const lb = luminance(b)
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
    }
    const effectiveBackground = (element) => {
      const layers = []
      let current = element
      while (current) {
        const style = getComputedStyle(current)
        const color = parseColor(style.backgroundColor)
        if (color.a > 0) layers.push(color)
        current = current.parentElement
      }
      layers.reverse()
      let background = { r: 255, g: 255, b: 255, a: 1 }
      for (const layer of layers) background = composite(layer, background)
      return background
    }
    const opacityChain = (element) => {
      let opacity = 1
      let current = element
      while (current) {
        const value = Number(getComputedStyle(current).opacity)
        if (Number.isFinite(value)) opacity *= Math.max(0, Math.min(1, value))
        current = current.parentElement
      }
      return opacity
    }

    const failures = []
    const ic = (element) => {
      const glyph = element.querySelector('svg.solar')
      if (!glyph) return []
      const shapes = [...glyph.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse')]
        .filter((shape) => {
          const style = getComputedStyle(shape)
          const fill = style.fill
          const stroke = style.stroke
          if (style.display === 'none' || style.visibility === 'hidden') return false
          return (fill && fill !== 'none' && !/rgba?\([^)]*,\s*0\)/.test(fill)) ||
            (stroke && stroke !== 'none' && !/rgba?\([^)]*,\s*0\)/.test(stroke))
        })
      const samples = []
      for (const shape of shapes) {
        const style = getComputedStyle(shape)
        const opacity = Number(style.opacity) || 1
        const color = parseColor(style.color)
        samples.push({ color, opacity })
      }
      if (samples.length === 0) {
        const style = getComputedStyle(glyph)
        samples.push({ color: parseColor(style.color), opacity: Number(style.opacity) || 1 })
      }
      return samples
    }
    for (const element of document.querySelectorAll(selector)) {
      if (element.closest('[hidden]')) continue
      const style = getComputedStyle(element)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      const rect = element.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) continue
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) continue
      // Icons covered by another painted surface (for example the fixed call
      // stage above the shell back button) are not visible to the user.
      const centerX = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2))
      const centerY = Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2))
      const stack = document.elementsFromPoint(centerX, centerY)
      const hostIndex = stack.indexOf(element)
      if (hostIndex > 0 && stack.slice(0, hostIndex).some((node) => !element.contains(node))) continue
      // Elements faded out (or mid-transition towards 0) are not visible;
      // WCAG contrast applies to visible icons only.
      const chain = opacityChain(element)
      if (chain < 0.05) continue
      const background = effectiveBackground(element)
      const samples = ic(element)
      if (samples.length === 0) continue
      let worst = null
      for (const sample of samples) {
        const alpha = sample.color.a * sample.opacity * chain
        if (alpha <= 0.001) continue
        const color = { ...sample.color, a: alpha }
        const foreground = composite(color, background)
        const ratio = contrast(foreground, background)
        if (!worst || ratio < worst.ratio) worst = { ratio, sample, foreground }
      }
      if (worst && worst.ratio < min) {
        const host = element.closest('button, a, [role="button"], [class]') || element
        failures.push({
          name: element.getAttribute('name') || '',
          variant: element.getAttribute('variant') || 'bold-duotone',
          ratio: Number(worst.ratio.toFixed(2)),
          color: `rgba(${Math.round(worst.foreground.r)}, ${Math.round(worst.foreground.g)}, ${Math.round(worst.foreground.b)}, 1)`,
          background: `rgb(${Math.round(background.r)}, ${Math.round(background.g)}, ${Math.round(background.b)})`,
          opacity: Number((worst.sample.opacity * chain).toFixed(2)),
          element: `${element.tagName.toLowerCase()}${element.className ? '.' + String(element.className).trim().replace(/\s+/g, '.') : ''}`,
          container: `${host.tagName.toLowerCase()}${host.className ? '.' + String(host.className).trim().replace(/\s+/g, '.') : ''}`,
          html: host.outerHTML.slice(0, 180)
        })
      }
    }
    return failures
  }, { min, selector })
}
