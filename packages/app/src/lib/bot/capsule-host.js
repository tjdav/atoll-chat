/**
 * Capsule host bridge. Validation and DOM mounting are owned by Atoll's
 * capsule Coralite plugin; no raw Coralite runtime mount API, eval, innerHTML
 * or iframe fallback is used.
 */
import {
  BOOLEAN_ATTRIBUTES,
  INTERACTIVE_PRIMITIVES,
  evaluateCapsuleGetter,
  scopeCapsuleCss,
  validateCapsuleUi
} from './capsule-ui.js'
import { buildCapsuleEvent, validateCapsuleEvent } from './capsule-bridge.js'

const TOKEN_EXACT = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/
const TOKEN_GLOBAL = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g
let instanceCounter = 0

function nextInstanceId () {
  instanceCounter += 1
  return `capsule-instance-${instanceCounter}`
}

export function validateCapsuleSource (source, tag, options = {}) {
  return validateCapsuleUi(source, tag, options)
}

function formatValue (value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try { return JSON.stringify(value) } catch { return String(value) }
}

function resolveTemplate (template, context, getters, attributes, state, raw = false) {
  const exact = TOKEN_EXACT.exec(String(template).trim())
  if (exact) {
    const name = exact[1]
    let value
    if (Object.hasOwn(getters, name)) value = evaluateCapsuleGetter(getters[name], { state, attributes })
    else if (Object.hasOwn(state, name)) value = state[name]
    else if (Object.hasOwn(attributes, name)) value = attributes[name]
    else value = undefined
    return { raw: true, value }
  }
  const text = String(template).replace(TOKEN_GLOBAL, (_match, name) => {
    let value
    if (Object.hasOwn(getters, name)) value = evaluateCapsuleGetter(getters[name], { state, attributes })
    else if (Object.hasOwn(state, name)) value = state[name]
    else if (Object.hasOwn(attributes, name)) value = attributes[name]
    else value = undefined
    return formatValue(value)
  })
  return { raw: false, value: raw ? text : text }
}

function getControlValue (tag, element, event) {
  const detail = event?.detail && typeof event.detail === 'object' ? event.detail : null
  if (tag === 'ui-switch') {
    if (detail && Object.hasOwn(detail, 'checked')) return Boolean(detail.checked)
    if (typeof element?.checked === 'boolean') return element.checked
    if (element?.getAttribute?.('checked') !== null) return true
    return false
  }
  if (tag === 'ui-slider') {
    const raw = detail && Object.hasOwn(detail, 'value') ? detail.value : element?.value
    const number = Number(raw)
    return Number.isFinite(number) ? number : 0
  }
  if (detail && Object.hasOwn(detail, 'value')) return detail.value
  if (element && Object.hasOwn(element, 'value')) return element.value
  return element?.getAttribute?.('value') ?? ''
}

export function mountCapsule ({
  container,
  tag,
  source,
  state = {},
  attributes = {},
  manifest = null,
  actions = {},
  onAction,
  onError,
  assetResolver = null,
  createObjectUrl = null,
  revokeObjectUrl = null,
  document: doc = globalThis.document
} = {}) {
  if (!container) return { mounted: false, error: 'missing_container' }
  if (!doc || typeof doc.createElement !== 'function') return { mounted: false, error: 'missing_document' }
  const validation = validateCapsuleSource(source, tag, { manifest })
  if (!validation.valid) return { mounted: false, error: 'validation_failed', validation, errors: validation.errors }
  if (!validation.ast) return { mounted: false, error: 'validation_failed', validation, errors: [{ code: 'missing_template', message: 'Capsule UI template required' }] }

  let hostState = state && typeof state === 'object' && !Array.isArray(state) ? { ...state } : {}
  let attrContext = attributes && typeof attributes === 'object' && !Array.isArray(attributes) ? { ...attributes } : {}
  const localState = {}
  const getters = validation.getters ?? {}
  const bindings = []
  const listeners = []
  const scopeId = nextInstanceId()
  let destroyed = false

  let host
  let styleEl = null

  const resolveAtollAsset = typeof assetResolver === 'function'
    ? assetResolver
    : (assetResolver && typeof assetResolver.resolve === 'function'
        ? (ref) => assetResolver.resolve(ref)
        : null)
  const makeObjectUrl = typeof createObjectUrl === 'function'
    ? createObjectUrl
    : (blob) => globalThis.URL?.createObjectURL?.(blob)
  const releaseObjectUrl = typeof revokeObjectUrl === 'function'
    ? revokeObjectUrl
    : (url) => globalThis.URL?.revokeObjectURL?.(url)
  const assetObjectUrls = new Set()
  const assetCache = new Map()
  const assetRequestSeq = new WeakMap()
  const isAtollAssetRef = (value) => typeof value === 'string' && value.startsWith('atoll://')

  const resolveAssetUrl = (ref) => {
    if (!resolveAtollAsset) {
      return Promise.reject(Object.assign(new Error('asset_resolver_unavailable'), { code: 'asset_resolver_unavailable' }))
    }
    if (assetCache.has(ref)) return assetCache.get(ref)
    const pending = Promise.resolve()
      .then(() => resolveAtollAsset(ref))
      .then((resolved) => {
        if (typeof resolved?.url === 'string' && resolved.url) return resolved.url
        const bytes = resolved?.bytes
        if (!(bytes instanceof Uint8Array)) {
          throw Object.assign(new Error('invalid_asset_bytes'), { code: 'invalid_asset_bytes' })
        }
        const mimeType = resolved?.mimeType ?? resolved?.mime_type ?? 'application/octet-stream'
        const blob = typeof Blob === 'function' ? new Blob([bytes], { type: mimeType }) : null
        if (!blob) throw Object.assign(new Error('blob_unavailable'), { code: 'blob_unavailable' })
        const url = makeObjectUrl(blob)
        if (!url) throw Object.assign(new Error('asset_url_unavailable'), { code: 'asset_url_unavailable' })
        assetObjectUrls.add(url)
        return url
      })
    assetCache.set(ref, pending)
    pending.catch(() => {
      if (assetCache.get(ref) === pending) assetCache.delete(ref)
    })
    return pending
  }

  const resetAssetAttribute = (element, attribute) => {
    const seq = (assetRequestSeq.get(element) ?? 0) + 1
    assetRequestSeq.set(element, seq)
    element.removeAttribute?.(attribute)
    element.removeAttribute?.('data-atoll-asset')
    return seq
  }

  const scheduleAsset = (element, attribute, ref) => {
    const seq = resetAssetAttribute(element, attribute)
    resolveAssetUrl(ref)
      .then((url) => {
        if (destroyed || assetRequestSeq.get(element) !== seq) return
        element.setAttribute(attribute, url)
        element.setAttribute('data-atoll-asset', ref)
      })
      .catch((error) => {
        if (destroyed || assetRequestSeq.get(element) !== seq) return
        onError?.({
          stage: 'asset',
          ref,
          code: error?.code ?? 'asset_resolve_failed',
          error: error?.message ?? String(error)
        })
      })
  }

  try {
    host = doc.createElement(tag)
    host.setAttribute('data-capsule-instance', scopeId)
    if (!host.hasAttribute('data-capsule-root')) host.setAttribute('data-capsule-root', 'true')
    container.appendChild(host)

    if (validation.style && validation.style.trim()) {
      const scoped = scopeCapsuleCss(validation.style, `${tag}[data-capsule-instance="${scopeId}"]`)
      if (scoped.errors.length > 0) {
        host.remove?.()
        return { mounted: false, error: 'style_invalid', validation, errors: scoped.errors }
      }
      styleEl = doc.createElement('style')
      styleEl.setAttribute('data-capsule-style', scopeId)
      styleEl.textContent = scoped.css
      const styleHost = doc.head ?? doc.documentElement ?? container
      styleHost.appendChild(styleEl)
    }

    const currentContext = () => {
      const merged = Object.freeze({ ...hostState, ...localState })
      const attrs = Object.freeze({ ...attrContext })
      return { state: merged, attributes: attrs }
    }

    const resolveCurrent = (template) => {
      const { state: merged, attributes: attrs } = currentContext()
      return resolveTemplate(template, null, getters, attrs, merged)
    }

    const applyAttribute = (entry) => {
      const resolved = resolveCurrent(entry.template)
      const boolean = Boolean(entry.boolean || entry.rawBoolean)
      if (boolean) {
        if (resolved.raw) {
          const truthy = resolved.value !== false && resolved.value !== null && resolved.value !== undefined &&
            resolved.value !== 'false' && resolved.value !== '0' && resolved.value !== 'off'
          if (truthy) entry.element.setAttribute(entry.name, '')
          else entry.element.removeAttribute(entry.name)
        } else {
          entry.element.setAttribute(entry.name, '')
        }
        return
      }
      const value = resolved.value
      if (entry.name === 'src' && isAtollAssetRef(value)) {
        scheduleAsset(entry.element, entry.name, value)
        return
      }
      if (entry.name === 'src') resetAssetAttribute(entry.element, entry.name)
      if (value === null || value === undefined) entry.element.removeAttribute(entry.name)
      else entry.element.setAttribute(entry.name, resolved.raw ? formatValue(value) : value)
    }

    const applyBindings = () => {
      if (destroyed) return
      for (const binding of bindings) {
        if (binding.type === 'text') {
          const resolved = resolveCurrent(binding.template)
          binding.node.textContent = formatValue(resolved.value)
        } else if (binding.type === 'attr') {
          applyAttribute(binding)
        }
      }
    }

    const buildNode = (node, parent) => {
      if (node.type === 'text') {
        const textNode = doc.createTextNode('')
        parent.appendChild(textNode)
        bindings.push({ type: 'text', node: textNode, template: node.value })
        return
      }
      if (node.type !== 'element') return
      const element = doc.createElement(node.tag)
      parent.appendChild(element)
      const booleanAttrs = BOOLEAN_ATTRIBUTES[node.tag] ?? []
      for (const [name, value] of Object.entries(node.attrs ?? {})) {
        const dynamic = /\{\{/.test(String(value))
        const entry = {
          type: 'attr',
          element,
          name,
          template: String(value),
          boolean: booleanAttrs.includes(name.toLowerCase()),
          rawBoolean: Boolean(booleanAttrs.includes(name.toLowerCase()) && value === '')
        }
        if (dynamic) {
          bindings.push(entry)
          applyAttribute(entry)
        } else {
          const resolved = resolveCurrent(String(value))
          const boolean = entry.boolean
          if (boolean) {
            const truthy = value === '' || resolved.value !== false && resolved.value !== null && resolved.value !== undefined && resolved.value !== 'false'
            if (truthy) element.setAttribute(name, '')
            else element.removeAttribute(name)
          } else if (resolved.value !== null && resolved.value !== undefined) {
            const stringValue = String(resolved.value)
            if (name === 'src' && isAtollAssetRef(stringValue)) scheduleAsset(element, name, stringValue)
            else element.setAttribute(name, stringValue)
          }
        }
      }
      const buttonText = node.tag === 'ui-button' && !(Object.hasOwn(node.attrs ?? {}, 'label'))
        ? (node.children ?? [])
            .filter((child) => child.type === 'text')
            .map((child) => child.value)
            .join('')
            .trim()
        : ''
      if (node.tag !== 'ui-button') {
        for (const child of node.children ?? []) buildNode(child, element)
      }
      if (node.tag === 'ui-text' && node.attrs?.token && (node.children ?? []).length === 0) {
        const textNode = doc.createTextNode('')
        element.appendChild(textNode)
        bindings.push({ type: 'text', node: textNode, template: `{{ ${node.attrs.token} }}` })
      }
      if (buttonText) {
        const labelBinding = { type: 'attr', element, name: 'label', template: buttonText, boolean: false, rawBoolean: false }
        bindings.push(labelBinding)
        applyAttribute(labelBinding)
      }
    }

    const rootChildren = validation.ast.children ?? []
    for (const child of rootChildren) buildNode(child, host)

    const pathFromEvent = (event) => {
      const path = typeof event?.composedPath === 'function' ? event.composedPath() : null
      if (Array.isArray(path) && path.length > 0) return path
      const out = []
      let node = event?.target
      while (node) {
        out.push(node)
        if (node === host) break
        node = node.parentNode ?? node.parentElement ?? null
      }
      return out
    }

    const closestInPath = (event, predicate) => {
      for (const node of pathFromEvent(event)) {
        if (node === event) continue
        if (node && node.nodeType !== 1 && !node.tagName) continue
        if (predicate(node)) return node
      }
      return null
    }

    const isDisabledPath = (event) => {
      for (const node of pathFromEvent(event)) {
        if (!node || typeof node.hasAttribute !== 'function') continue
        if (node.hasAttribute?.('disabled') || node.disabled === true) return true
        if (node === host) break
      }
      return false
    }

    const namedControls = () => {
      const args = {}
      const controls = typeof host.querySelectorAll === 'function'
        ? [...host.querySelectorAll('[name]')]
        : []
      for (const control of controls) {
        if (!control?.getAttribute) continue
        const tagName = String(control.tagName ?? control.localName ?? '').toLowerCase()
        if (!INTERACTIVE_PRIMITIVES.includes(tagName)) continue
        const name = control.getAttribute('name')
        if (!name) continue
        if (Object.hasOwn(localState, name)) args[name] = localState[name]
        else if (tagName === 'ui-switch') args[name] = control.hasAttribute?.('checked') ?? false
        else if (tagName === 'ui-slider') args[name] = Number(control.getAttribute?.('value') ?? 0) || 0
        else args[name] = control.getAttribute?.('value') ?? control.value ?? ''
      }
      return args
    }

    const emitAction = (action, detail = {}) => {
      if (!action || destroyed) return { ok: false, errors: ['missing action'] }
      const controlArgs = namedControls()
      const eventArgs = detail && typeof detail === 'object' ? detail : {}
      const args = { ...controlArgs, ...eventArgs }
      let event = null
      if (manifest) {
        event = buildCapsuleEvent({
          manifest,
          capsuleId: manifest.capsuleId,
          capsuleVersion: manifest.version ?? manifest.capsuleVersion,
          action,
          args,
          eventId: globalThis.crypto?.randomUUID?.()
        })
        const check = validateCapsuleEvent(manifest, event)
        if (!check.valid) {
          const failure = { stage: 'action', action, args, errors: check.errors }
          onError?.(failure)
          return { ok: false, errors: check.errors }
        }
      }
      const payload = event ?? { action, args }
      try {
        onAction?.(payload)
        if (typeof actions?.[action] === 'function') actions[action](args, payload)
      } catch (err) {
        onError?.({ stage: 'action-handler', action, error: err?.message ?? String(err) })
        return { ok: false, error: err?.message ?? String(err) }
      }
      return { ok: true, event: payload }
    }

    const handlePointer = (event) => {
      if (destroyed) return
      const actionable = closestInPath(event, (node) => {
        if (!node?.getAttribute) return false
        return node.getAttribute('action') !== null
      })
      if (!actionable || isDisabledPath(event)) return
      const tagName = String(actionable.tagName ?? actionable.localName ?? '').toLowerCase()
      if (event.type === 'click' && !['ui-button'].includes(tagName)) return
      if (['input', 'change', 'ui-input'].includes(event.type) && !INTERACTIVE_PRIMITIVES.includes(tagName)) return
      if (event.type === 'input' && tagName === 'ui-button') return
      const action = actionable.getAttribute('action')
      if (!action) return
      const detail = event?.detail && typeof event.detail === 'object'
        ? { ...event.detail }
        : {}
      emitAction(action, detail)
    }

    const handleControl = (event) => {
      if (destroyed) return
      const control = closestInPath(event, (node) => {
        if (!node?.getAttribute) return false
        const tagName = String(node.tagName ?? node.localName ?? '').toLowerCase()
        return INTERACTIVE_PRIMITIVES.includes(tagName)
      })
      if (!control) return
      const tagName = String(control.tagName ?? control.localName ?? '').toLowerCase()
      const name = control.getAttribute?.('name')
      if (name) {
        localState[name] = getControlValue(tagName, control, event)
        applyBindings()
      }
      if (control.getAttribute?.('action')) {
        const detail = event?.detail && typeof event.detail === 'object'
          ? { ...event.detail }
          : {}
        emitAction(control.getAttribute('action'), detail)
      }
    }

    const onEvent = (event) => {
      if (event.type === 'click') handlePointer(event)
      else if (event.type === 'input' || event.type === 'change' || event.type === 'ui-input') {
        handleControl(event)
      }
    }

    for (const eventName of ['click', 'input', 'change', 'ui-input']) {
      host.addEventListener(eventName, onEvent)
      listeners.push([eventName, onEvent])
    }

    applyBindings()

    const handle = {
      mounted: true,
      validation,
      scopeId,
      tag,
      root: host,
      update (nextState = {}) {
        if (destroyed) return handle
        hostState = nextState && typeof nextState === 'object' && !Array.isArray(nextState) ? { ...nextState } : {}
        applyBindings()
        return handle
      },
      setState (nextState = {}) {
        return handle.update(nextState)
      },
      emit (action, args = {}) {
        return emitAction(action, args)
      },
      destroy () {
        if (destroyed) return
        destroyed = true
        for (const [eventName, listener] of listeners) {
          host.removeEventListener?.(eventName, listener)
        }
        listeners.length = 0
        bindings.length = 0
        try { styleEl?.remove?.() } catch {}
        try { host.remove?.() } catch {}
        for (const url of assetObjectUrls) {
          try { releaseObjectUrl(url) } catch {}
        }
        assetObjectUrls.clear()
        assetCache.clear()
      }
    }
    return handle
  } catch (error) {
    try { styleEl?.remove?.() } catch {}
    try { host?.remove?.() } catch {}
    return { mounted: false, error: 'mount_failed', message: String(error?.message ?? error), validation }
  }
}
