import { expect, test } from '@playwright/test'
import { SOLAR_ICONS } from '../../app/src/lib/icons/solar-map.js'
import {
  compositeColor,
  contrastRatio,
  decodePng,
  deltaE2000,
  hueDistance,
  parseCssColor,
  pixelAt,
  rgbToOklch
} from './helpers/icon-fixture-audit.js'

const THEMES = ['default', 'ocean', 'forest', 'dusk', 'sunrise', 'midnight', 'blossom', 'plain']
const MODES = ['light', 'dark']
const TONES = ['danger', 'accent', 'success', 'warning', 'info']
const CANONICAL_NAMES = Object.keys(SOLAR_ICONS).sort()

const colorDistance = (a, b) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b)

const sampleBackground = (image, rect, step = 2) => {
  const samples = []
  const left = Math.max(0, Math.floor(rect.x))
  const top = Math.max(0, Math.floor(rect.y))
  const right = Math.min(image.width - 1, Math.ceil(rect.x + rect.width))
  const bottom = Math.min(image.height - 1, Math.ceil(rect.y + rect.height))
  for (let y = top; y <= bottom; y += step) {
    for (let x = left; x <= right; x += step) {
      const [r, g, b] = pixelAt(image, x, y)
      samples.push({ r, g, b, a: 1, x, y })
    }
  }
  return samples
}

const auditBoardPixels = ({ boardId, boardData, bgImage }) => {
  const failures = []
  for (const icon of boardData.icons) {
    if (!icon.layers.length) {
      failures.push({ board: boardId, icon: icon.name, variant: icon.variant, tone: icon.tone, reason: 'no rendered icon layers' })
      continue
    }
    const backgroundSamples = sampleBackground(bgImage, icon.rect)
    if (!backgroundSamples.length) {
      failures.push({ board: boardId, icon: icon.name, variant: icon.variant, tone: icon.tone, reason: 'empty background sample' })
      continue
    }
    const baseLayers = []
    for (const layer of icon.layers) {
      const color = parseCssColor(layer.color)
      if (color.a <= 0.001) continue
      const duplicate = baseLayers.find((entry) => entry.color.r === color.r && entry.color.g === color.g && entry.color.b === color.b && entry.opacity === layer.opacity)
      if (!duplicate) baseLayers.push({ color: { ...color, a: 1 }, opacity: layer.opacity })
    }
    if (!baseLayers.length) {
      failures.push({ board: boardId, icon: icon.name, variant: icon.variant, tone: icon.tone, reason: 'all icon layers transparent' })
      continue
    }

    for (const layer of baseLayers) {
      let worstRatio = Infinity
      let worstBackground = null
      for (const bg of backgroundSamples) {
        const alpha = Math.max(0, Math.min(1, layer.color.a * layer.opacity))
        const rendered = compositeColor(layer.color, bg, alpha)
        const ratio = contrastRatio(rendered, bg)
        if (ratio < worstRatio) {
          worstRatio = ratio
          worstBackground = bg
        }
      }
      if (worstRatio < 3) {
        failures.push({
          board: boardId,
          icon: icon.name,
          variant: icon.variant,
          tone: icon.tone,
          reason: 'contrast below 3:1',
          ratio: Number(worstRatio.toFixed(2)),
          layer: `rgb(${Math.round(layer.color.r)}, ${Math.round(layer.color.g)}, ${Math.round(layer.color.b)})`,
          background: `rgb(${Math.round(worstBackground.r)}, ${Math.round(worstBackground.g)}, ${Math.round(worstBackground.b)})`
        })
      }
    }

    if (icon.variant === 'bold-duotone' && baseLayers.length < 2) {
      failures.push({ board: boardId, icon: icon.name, variant: icon.variant, tone: icon.tone, reason: 'duotone needs two distinct layers' })
    }
    if (baseLayers.length >= 2) {
      let minDelta = Infinity
      for (let i = 0; i < baseLayers.length; i += 1) {
        for (let j = i + 1; j < baseLayers.length; j += 1) {
          const delta = deltaE2000(baseLayers[i].color, baseLayers[j].color)
          if (delta < minDelta) minDelta = delta
        }
      }
      if (minDelta < 15) {
        failures.push({
          board: boardId,
          icon: icon.name,
          variant: icon.variant,
          tone: icon.tone,
          reason: 'duotone layers too similar',
          deltaE: Number(minDelta.toFixed(1))
        })
      }
    }
  }
  return failures
}

for (const theme of THEMES) {
  for (const mode of MODES) {
    test(`icon fixture — ${theme} ${mode}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop', 'Exhaustive fixture audit runs at desktop viewport')
      test.setTimeout(180_000)
      await page.goto(`/icon-fixture/?theme=${theme}&mode=${mode}`)
      await page.waitForFunction(() => {
        const icons = [...document.querySelectorAll('ui-icon[data-fixture-icon]')]
        return icons.length > 0 && icons.every((icon) => icon.querySelector('svg.solar'))
      }, { timeout: 30_000 })

      const rootInfo = await page.evaluate(() => {
        const root = document.querySelector('[data-fixture-root]')
        return {
          theme: root.dataset.fixtureTheme,
          mode: root.dataset.fixtureMode,
          htmlTheme: document.documentElement.dataset.theme
        }
      })
      expect(rootInfo.theme).toBe(theme)
      expect(rootInfo.mode).toBe(mode)
      expect(rootInfo.htmlTheme).toBe(mode)

      const coverage = await page.evaluate(() => {
        const icons = [...document.querySelectorAll('ui-icon[data-fixture-icon]')].filter((icon) => {
          const board = icon.closest('[data-fixture-board]')
          return board?.dataset.fixtureBoard && !board.closest('[data-fixture-board="theme-preview"]')
        })
        const names = new Map()
        for (const icon of icons) {
          const name = icon.dataset.iconName
          if (!names.has(name)) names.set(name, new Set())
          names.get(name).add(icon.dataset.iconVariant)
        }
        return {
          names: [...names.entries()].map(([name, variants]) => [name, [...variants].sort()]),
          tones: [...new Set([...document.querySelectorAll('ui-icon[data-fixture-icon]')].map((icon) => icon.dataset.iconTone))]
        }
      })
      const coverageMap = new Map(coverage.names)
      for (const name of CANONICAL_NAMES) {
        expect(coverageMap.get(name), `${theme} ${mode}: missing fixture coverage for ${name}`).toEqual(['bold', 'bold-duotone'])
      }
      for (const tone of TONES) expect(coverage.tones).toContain(tone)

      const tokens = await page.evaluate(() => {
        const root = document.querySelector('[data-fixture-root]')
        const resolver = document.createElement('span')
        resolver.style.position = 'absolute'
        resolver.style.visibility = 'hidden'
        resolver.style.pointerEvents = 'none'
        root.appendChild(resolver)
        const resolve = (name) => {
          resolver.style.color = `var(${name})`
          return getComputedStyle(resolver).color
        }
        const names = [
          '--color-text-primary', '--color-accent-text', '--color-danger', '--color-success', '--color-warning', '--color-info', '--color-call-focus-ring',
          '--color-icon-inactive', '--color-icon-duotone',
          '--color-icon-danger', '--color-icon-duotone-danger',
          '--color-icon-accent', '--color-icon-duotone-accent',
          '--color-icon-success', '--color-icon-duotone-success',
          '--color-icon-warning', '--color-icon-duotone-warning',
          '--color-icon-info', '--color-icon-duotone-info',
          '--color-icon-duotone-on-fill', '--color-icon-duotone-on-dark-fill', '--color-icon-duotone-on-light-fill',
          '--color-icon-duotone-on-danger-fill', '--color-icon-duotone-on-success-fill',
          '--color-icon-duotone-on-warning-fill', '--color-icon-duotone-on-info-fill', '--color-icon-duotone-on-wallpaper'
        ]
        const values = {}
        for (const name of names) values[name] = resolve(name)
        resolver.remove()
        return values
      })
      const colors = Object.fromEntries(Object.entries(tokens).map(([name, value]) => [name, parseCssColor(value)]))
      expect(colors['--color-icon-inactive']).toEqual(colors['--color-text-primary'])

      const defaultOklch = rgbToOklch(colors['--color-icon-duotone'])
      const accentOklch = rgbToOklch(colors['--color-accent-text'])
      expect(defaultOklch.C, `${theme} ${mode}: default duotone secondary has no theme chroma`).toBeGreaterThan(0.02)
      expect(hueDistance(defaultOklch.h, accentOklch.h), `${theme} ${mode}: default duotone secondary hue should follow accent`).toBeLessThanOrEqual(35)
      expect(defaultOklch.L, `${theme} ${mode}: default duotone secondary should not be forced pure black/white`).toBeGreaterThan(0.05)
      expect(defaultOklch.L).toBeLessThan(0.95)

      const semanticPairs = [
        ['--color-icon-danger', '--color-icon-duotone-danger'],
        ['--color-icon-accent', '--color-icon-duotone-accent'],
        ['--color-icon-success', '--color-icon-duotone-success'],
        ['--color-icon-warning', '--color-icon-duotone-warning'],
        ['--color-icon-info', '--color-icon-duotone-info']
      ]
      for (const [primaryName, secondaryName] of semanticPairs) {
        const primary = colors[primaryName]
        const secondary = colors[secondaryName]
        expect(primary, `${theme} ${mode}: ${primaryName} must resolve`).toBeTruthy()
        expect(secondary, `${theme} ${mode}: ${secondaryName} must resolve`).toBeTruthy()
        expect(deltaE2000(primary, secondary), `${theme} ${mode}: ${secondaryName} must differ from ${primaryName}`).toBeGreaterThanOrEqual(15)
        expect(hueDistance(rgbToOklch(primary).h, rgbToOklch(secondary).h), `${theme} ${mode}: ${secondaryName} hue should stay with ${primaryName}`).toBeLessThanOrEqual(35)
      }
      const fillPairs = [
        ['--color-icon-duotone-on-fill', '--color-accent-text'],
        ['--color-icon-duotone-on-dark-fill', '--color-accent-text'],
        ['--color-icon-duotone-on-light-fill', '--color-call-focus-ring'],
        ['--color-icon-duotone-on-danger-fill', '--color-danger'],
        ['--color-icon-duotone-on-success-fill', '--color-success'],
        ['--color-icon-duotone-on-warning-fill', '--color-warning'],
        ['--color-icon-duotone-on-info-fill', '--color-info'],
        ['--color-icon-duotone-on-wallpaper', '--color-accent-text']
      ]
      for (const [tokenName, paletteToken] of fillPairs) {
        const color = colors[tokenName]
        const palette = colors[paletteToken]
        expect(color, `${theme} ${mode}: ${tokenName} must resolve`).toBeTruthy()
        expect(hueDistance(rgbToOklch(color).h, rgbToOklch(palette).h), `${theme} ${mode}: ${tokenName} should stay tonal with ${paletteToken}`).toBeLessThanOrEqual(35)
      }

      const rasterFailures = await page.evaluate(async () => {
        const failures = []
        const cache = new Map()
        const icons = [...document.querySelectorAll('ui-icon[data-fixture-icon]')].filter((icon) => {
          if (icon.closest('[hidden]')) return false
          const rect = icon.getBoundingClientRect()
          return rect.width >= 1 && rect.height >= 1
        })
        for (const icon of icons) {
          const name = icon.dataset.iconName
          const variant = icon.dataset.iconVariant
          const size = Math.round(icon.getBoundingClientRect().width)
          const key = `${name}|${variant}|${size}`
          if (cache.has(key)) {
            const cached = cache.get(key)
            if (cached) failures.push({ ...cached, board: icon.dataset.iconBoard || '', tone: icon.dataset.iconTone || 'default' })
            continue
          }
          const svg = icon.querySelector('svg.solar')
          const shapes = [...svg.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse')]
          const groups = new Map()
          shapes.forEach((shape, index) => {
            const style = getComputedStyle(shape)
            if (style.display === 'none' || style.visibility === 'hidden') return
            const fill = style.fill
            const stroke = style.stroke
            const hasFill = fill && fill !== 'none' && fill !== 'transparent'
            const hasStroke = stroke && stroke !== 'none' && stroke !== 'transparent'
            if (!hasFill && !hasStroke) return
            const paint = hasFill ? fill : stroke
            const groupKey = `${paint}|${style.opacity}`
            if (!groups.has(groupKey)) groups.set(groupKey, [])
            groups.get(groupKey).push(index)
          })
          let failure = null
          if (!groups.size) {
            failure = { icon: name, variant, reason: 'no rendered icon layers' }
          } else {
            const counts = []
            for (const indices of groups.values()) {
              const clone = svg.cloneNode(true)
              clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
              clone.setAttribute('width', String(size))
              clone.setAttribute('height', String(size))
              clone.setAttribute('viewBox', '0 0 24 24')
              const cloneShapes = [...clone.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse')]
              const indexSet = new Set(indices)
              cloneShapes.forEach((shape, index) => {
                shape.removeAttribute('style')
                if (!indexSet.has(index)) {
                  shape.setAttribute('display', 'none')
                  return
                }
                shape.setAttribute('fill', '#000')
                shape.removeAttribute('stroke')
                shape.setAttribute('opacity', '1')
              })
              const xml = new XMLSerializer().serializeToString(clone)
              const image = new Image()
              image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`
              await image.decode()
              const canvas = document.createElement('canvas')
              canvas.width = size
              canvas.height = size
              const ctx = canvas.getContext('2d')
              ctx.drawImage(image, 0, 0, size, size)
              const data = ctx.getImageData(0, 0, size, size).data
              let count = 0
              for (let i = 3; i < data.length; i += 4) if (data[i] > 32) count += 1
              counts.push(count)
            }
            if (variant === 'bold-duotone') {
              if (groups.size < 2) failure = { icon: name, variant, reason: 'duotone needs two distinct layers' }
              else if (counts.some((count) => count < 4)) failure = { icon: name, variant, reason: 'duotone layer missing in raster output', counts }
            } else if (counts.reduce((total, count) => total + count, 0) < 4) {
              failure = { icon: name, variant, reason: 'bold glyph missing in raster output', counts }
            }
          }
          cache.set(key, failure)
          if (failure) failures.push({ ...failure, board: icon.dataset.iconBoard || '', tone: icon.dataset.iconTone || 'default' })
        }
        return failures
      })

      const boardIds = await page.locator('[data-fixture-board]').evaluateAll((boards) => boards.map((board) => board.dataset.fixtureBoard))
      const failures = []
      for (const boardId of boardIds) {
        const board = page.locator(`[data-fixture-board="${boardId}"]`)
        if (await board.count() !== 1) continue
        await board.scrollIntoViewIfNeeded()
        const boardData = await board.evaluate((element) => {
          const boardRect = element.getBoundingClientRect()
          const icons = [...element.querySelectorAll('ui-icon[data-fixture-icon]')]
            .filter((icon) => {
              if (icon.closest('[hidden]')) return false
              const style = getComputedStyle(icon)
              if (style.display === 'none' || style.visibility === 'hidden') return false
              const rect = icon.getBoundingClientRect()
              return rect.width >= 1 && rect.height >= 1
            })
            .map((icon) => {
              const rect = icon.getBoundingClientRect()
              const chainOpacity = (node) => {
                let opacity = 1
                let current = node
                while (current) {
                  const value = Number(getComputedStyle(current).opacity)
                  if (Number.isFinite(value)) opacity *= Math.max(0, Math.min(1, value))
                  current = current.parentElement
                }
                return opacity
              }
              const layers = []
              const seen = new Set()
              for (const shape of icon.querySelectorAll('svg.solar path, svg.solar circle, svg.solar rect, svg.solar line, svg.solar polyline, svg.solar polygon, svg.solar ellipse')) {
                const style = getComputedStyle(shape)
                if (style.display === 'none' || style.visibility === 'hidden') continue
                const visiblePaint = (value) => {
                  if (!value || value === 'none' || value === 'transparent') return false
                  const rgb = value.match(/^rgba?\(\s*[\d.]+\s*[,\s]\s*[\d.]+\s*[,\s]\s*[\d.]+(?:\s*[,\/]\s*([\d.]+))?\s*\)$/)
                  if (rgb) return rgb[1] == null || Number(rgb[1]) > 0
                  const srgb = value.match(/^color\([^\s]+\s+[\d.]+\s+[\d.]+\s+[\d.]+(?:\s*\/\s*([\d.]+))?\)$/)
                  if (srgb) return srgb[1] == null || Number(srgb[1]) > 0
                  return true
                }
                const fill = style.fill
                const stroke = style.stroke
                const hasFill = visiblePaint(fill)
                const hasStroke = visiblePaint(stroke)
                const color = hasFill ? fill : hasStroke ? stroke : null
                if (!color) continue
                const opacity = (Number(style.opacity) || 1) * chainOpacity(shape)
                const key = `${color}|${opacity.toFixed(3)}`
                if (seen.has(key)) continue
                seen.add(key)
                layers.push({ color, opacity })
              }
              return {
                name: icon.dataset.iconName,
                variant: icon.dataset.iconVariant,
                tone: icon.dataset.iconTone,
                rect: {
                  x: rect.left - boardRect.left,
                  y: rect.top - boardRect.top,
                  width: rect.width,
                  height: rect.height
                },
                layers
              }
            })
          return { width: boardRect.width, height: boardRect.height, icons }
        })
        if (!boardData.icons.length) continue
        await board.evaluate((element) => {
          element.querySelectorAll('ui-icon[data-fixture-icon]').forEach((icon) => { icon.style.visibility = 'hidden' })
        })
        const bgImage = decodePng(await board.screenshot({ animations: 'disabled' }))
        await board.evaluate((element) => {
          element.querySelectorAll('ui-icon[data-fixture-icon]').forEach((icon) => { icon.style.visibility = '' })
        })
        failures.push(...auditBoardPixels({ boardId, boardData, bgImage }))
      }
      failures.push(...rasterFailures)
      const grouped = new Map()
      for (const failure of failures) {
        const key = [failure.board, failure.reason, failure.variant, failure.tone, failure.layer || '', failure.ratio || '', failure.deltaE || '', failure.background || '', (failure.counts || []).join(',')].join(' | ')
        const entry = grouped.get(key) || { count: 0, sample: failure }
        entry.count += 1
        grouped.set(key, entry)
      }
      const summary = [...grouped.entries()].map(([key, entry]) => ({ count: entry.count, key, sample: entry.sample }))
      expect(failures.length, `${theme} ${mode}: ${failures.length} icon fixture failure(s)\n${JSON.stringify(summary, null, 2)}`).toBe(0)
    })
  }
}

test('icon fixture layout smoke @responsive', async ({ page }) => {
  await page.goto('/icon-fixture/?theme=ocean&mode=dark')
  await page.waitForFunction(() => document.querySelectorAll('ui-icon[data-fixture-icon] svg.solar').length > 100, { timeout: 30_000 })
  await expect(page.locator('.fixture-toolbar')).toBeVisible()
  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(horizontalOverflow).toBeLessThanOrEqual(1)
})
