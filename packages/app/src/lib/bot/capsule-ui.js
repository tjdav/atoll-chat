/**
 * Capsule generated-UI parser, validator, safe expression evaluator and CSS
 * scoper. Capsule UI is a restricted declarative Coralite subset: light DOM,
 * flat tokens, allowlisted ui-* primitives, optional scoped CSS and optional
 * narrow getters. No arbitrary JS execution.
 */

export const CAPSULE_UI_MAX_BYTES = 256 * 1024

const CUSTOM_TAG_PATTERN = /^x-[a-z0-9]+(?:-[a-z0-9]+)*$/
const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const ACTION_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/
const TOKEN_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const DANGEROUS_PROPERTIES = new Set(['__proto__', 'prototype', 'constructor'])

export const STRUCTURAL_TAGS = Object.freeze([
  'div', 'span', 'p', 'section', 'header', 'footer', 'ul', 'li', 'label'
])

export const INTERACTIVE_PRIMITIVES = Object.freeze([
  'ui-button', 'ui-input', 'ui-textarea', 'ui-select', 'ui-switch', 'ui-slider'
])

export const PRIMITIVE_ATTRIBUTES = Object.freeze({
  'ui-button': ['action', 'label', 'variant', 'disabled', 'loading', 'type'],
  'ui-input': ['action', 'value', 'type', 'placeholder', 'name', 'label', 'autocomplete', 'maxlength', 'error', 'invalid', 'required', 'disabled', 'readonly', 'hint', 'showpasswordlabel', 'hidepasswordlabel', 'describedbyextra'],
  'ui-textarea': ['action', 'value', 'placeholder', 'rows', 'disabled', 'label', 'name'],
  'ui-select': ['action', 'options', 'value', 'placeholder', 'disabled', 'label', 'name'],
  'ui-switch': ['action', 'checked', 'label', 'disabled', 'name'],
  'ui-slider': ['action', 'min', 'max', 'step', 'value', 'label', 'disabled', 'name'],
  'ui-card': ['variant', 'padding'],
  'ui-stack': ['direction', 'gap', 'align', 'justify'],
  'ui-text': ['token', 'variant', 'size', 'weight', 'tone'],
  'ui-icon': ['name', 'size', 'tone', 'variant', 'label'],
  'ui-image': ['src', 'alt', 'ratio', 'fit'],
  'ui-divider': ['label', 'orientation'],
  'ui-badge': ['label', 'variant', 'tone'],
  'ui-avatar': ['userid', 'user-id', 'initials', 'label', 'src', 'alt', 'size'],
  'ui-progress': ['value', 'max', 'label']
})

export const BOOLEAN_ATTRIBUTES = Object.freeze({
  'ui-button': ['disabled', 'loading'],
  'ui-input': ['disabled', 'required', 'readonly', 'invalid'],
  'ui-textarea': ['disabled'],
  'ui-select': ['disabled'],
  'ui-switch': ['checked', 'disabled'],
  'ui-slider': ['disabled']
})

const BANNED_PATTERNS = [
  'fetch(',
  'xmlhttprequest',
  'eval(',
  'new function',
  'innerhtml',
  'outerhtml',
  'document.',
  'window.',
  'globalthis',
  'localstorage',
  'sessionstorage',
  'indexeddb',
  'websocket',
  'import(',
  'require(',
  '<script src',
  'onclick=',
  'onerror=',
  'onload=',
  'javascript:',
  '@import',
  'url(http',
  'url(https',
  'import '
]

const CSS_BANNED_PATTERNS = [
  '@import',
  '@font-face',
  '@page',
  '@property',
  '@keyframes',
  '-moz-binding',
  'behavior:',
  'expression(',
  'javascript:',
  'url(http',
  'url(https',
  'url(//'
]

const CSS_FORBIDDEN_SELECTOR = /(^|[\s,>+~])(?:html|body|:root)(?=$|[\s,.#:[>+~])/i

function issue (code, message, extra = {}) {
  return { severity: 'error', code, message, ...extra }
}

function lineAt (source, index) {
  if (typeof index !== 'number' || index < 0) return undefined
  return source.slice(0, index).split('\n').length
}

export function isValidCapsuleTag (tag) {
  return typeof tag === 'string' && CUSTOM_TAG_PATTERN.test(tag)
}

function findTagEnd (source, start) {
  let quote = null
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '>') return i
  }
  return -1
}

function parseAttributes (raw) {
  const attrs = {}
  const errors = []
  let rest = raw.trim()
  while (rest.length > 0) {
    if (rest.startsWith('/')) {
      rest = rest.slice(1).trim()
      continue
    }
    const match = /^([^\s=/>]+)/.exec(rest)
    if (!match) {
      errors.push({ code: 'invalid_attribute', message: `invalid attribute syntax near '${rest.slice(0, 24)}'` })
      break
    }
    const name = match[1].toLowerCase()
    rest = rest.slice(match[0].length)
    if (/\s/.test(rest[0] ?? '')) rest = rest.trimStart()
    let value = ''
    if (rest.startsWith('=')) {
      rest = rest.slice(1).trimStart()
      const quote = rest[0]
      if (quote === '"' || quote === "'") {
        let end = 1
        let found = false
        while (end < rest.length) {
          if (rest[end] === '\\') {
            end += 2
            continue
          }
          if (rest[end] === quote) {
            found = true
            break
          }
          end += 1
        }
        if (!found) {
          errors.push({ code: 'invalid_attribute', message: `unterminated value for attribute '${name}'` })
          break
        }
        value = rest.slice(1, end)
        rest = rest.slice(end + 1)
      } else {
        const unquoted = /^[^\s"'=<>`]+/.exec(rest)
        if (!unquoted) {
          errors.push({ code: 'invalid_attribute', message: `invalid value for attribute '${name}'` })
          break
        }
        value = unquoted[0]
        rest = rest.slice(unquoted[0].length)
      }
    }
    if (Object.hasOwn(attrs, name)) {
      errors.push({ code: 'duplicate_attribute', message: `duplicate attribute '${name}'` })
    } else {
      attrs[name] = decodeEntities(value)
    }
    rest = rest.trimStart()
  }
  return { attrs, errors }
}

function decodeEntities (value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function extractComponentBlocks (source) {
  const blocks = []
  const errors = []
  let rest = source.trimStart()
  let offset = source.length - rest.length
  while (rest.length > 0) {
    if (!rest.startsWith('<')) {
      errors.push(issue('unexpected_content', 'unexpected content outside component blocks', { line: lineAt(source, offset) }))
      break
    }
    const closeOfOpen = findTagEnd(rest, 1)
    if (closeOfOpen < 0) {
      errors.push(issue('unexpected_content', 'unterminated component block', { line: lineAt(source, offset) }))
      break
    }
    const openTag = rest.slice(1, closeOfOpen)
    const nameMatch = /^([a-zA-Z][\w-]*)/.exec(openTag)
    if (!nameMatch) {
      errors.push(issue('unexpected_content', 'invalid component block tag', { line: lineAt(source, offset) }))
      break
    }
    const blockName = nameMatch[1].toLowerCase()
    if (!['template', 'style', 'script'].includes(blockName)) {
      errors.push(issue('unsupported_block', `unsupported component block <${blockName}>`, { line: lineAt(source, offset) }))
      break
    }
    const attrsRaw = openTag.slice(nameMatch[0].length)
    const { attrs, errors: attrErrors } = parseAttributes(attrsRaw.endsWith('/') ? attrsRaw.slice(0, -1) : attrsRaw)
    for (const err of attrErrors) errors.push(issue(err.code, err.message, { line: lineAt(source, offset) }))
    const selfClosing = attrsRaw.trimEnd().endsWith('/')
    const contentStart = offset + closeOfOpen + 1
    if (selfClosing) {
      blocks.push({ name: blockName, attrs, content: '', index: offset })
      rest = rest.slice(closeOfOpen + 1)
      offset = source.length - rest.length
      continue
    }
    const closing = `</${blockName}>`
    const lowerRest = rest.toLowerCase()
    const closeIndex = lowerRest.indexOf(closing, closeOfOpen + 1)
    if (closeIndex < 0) {
      errors.push(issue('missing_closing_block', `missing closing ${closing}`, { line: lineAt(source, offset) }))
      break
    }
    const content = rest.slice(closeOfOpen + 1, closeIndex)
    blocks.push({ name: blockName, attrs, content, index: offset, contentIndex: contentStart })
    rest = rest.slice(closeIndex + closing.length)
    offset = source.length - rest.length
    rest = rest.trimStart()
    offset = source.length - rest.length
  }
  return { blocks, errors }
}

function validateTokenText (text, errors, line) {
  let index = 0
  while (true) {
    const open = text.indexOf('{{', index)
    if (open < 0) {
      if (text.includes('}}', index)) errors.push(issue('invalid_template_token', 'unmatched template token closing braces', { line }))
      break
    }
    const close = text.indexOf('}}', open + 2)
    if (close < 0) {
      errors.push(issue('invalid_template_token', 'unclosed {{ token }} placeholder', { line }))
      break
    }
    const token = text.slice(open + 2, close).trim()
    if (!TOKEN_NAME_PATTERN.test(token)) {
      errors.push(issue('invalid_template_token', `template placeholders must be flat tokens, got {{${token}}}`, { line }))
    }
    if (text.slice(index, open).includes('}}')) {
      errors.push(issue('invalid_template_token', 'unmatched template token closing braces', { line }))
    }
    index = close + 2
  }
}

function parseTemplateAst (html, errors, baseLine = 1) {
  const root = { type: 'root', tag: '#root', attrs: {}, children: [] }
  const stack = [root]
  const voidTags = new Set(['br', 'hr', 'img', 'input', 'meta', 'link'])
  let i = 0
  const current = () => stack[stack.length - 1]
  const append = (node) => current().children.push(node)
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4)
      if (end < 0) {
        errors.push(issue('invalid_template', 'unterminated HTML comment', { line: baseLine + html.slice(0, i).split('\n').length - 1 }))
        break
      }
      i = end + 3
      continue
    }
    if (html[i] !== '<') {
      const next = html.indexOf('<', i)
      const end = next < 0 ? html.length : next
      const text = decodeEntities(html.slice(i, end))
      if (text) {
        validateTokenText(text, errors, baseLine + html.slice(0, i).split('\n').length - 1)
        append({ type: 'text', value: text })
      }
      i = end
      continue
    }
    const line = baseLine + html.slice(0, i).split('\n').length - 1
    if (html.startsWith('</', i)) {
      const closeEnd = html.indexOf('>', i + 2)
      if (closeEnd < 0) {
        errors.push(issue('invalid_template', 'unterminated closing tag', { line }))
        break
      }
      const name = html.slice(i + 2, closeEnd).trim().toLowerCase()
      if (stack.length <= 1) {
        errors.push(issue('invalid_template', `unexpected closing tag </${name}>`, { line }))
      } else if (current().tag !== name) {
        errors.push(issue('invalid_template', `mismatched closing tag </${name}> for <${current().tag}>`, { line }))
        const idx = stack.map((n) => n.tag).lastIndexOf(name)
        if (idx > 0) stack.length = idx
      } else {
        stack.pop()
      }
      i = closeEnd + 1
      continue
    }
    const closeEnd = findTagEnd(html, i + 1)
    if (closeEnd < 0) {
      errors.push(issue('invalid_template', 'unterminated opening tag', { line }))
      break
    }
    const tagBody = html.slice(i + 1, closeEnd)
    const nameMatch = /^([a-zA-Z][\w-]*)/.exec(tagBody)
    if (!nameMatch) {
      errors.push(issue('invalid_template', 'invalid tag syntax', { line }))
      i = closeEnd + 1
      continue
    }
    const tag = nameMatch[1].toLowerCase()
    const rawAttrs = tagBody.slice(nameMatch[0].length)
    const selfClosing = rawAttrs.trimEnd().endsWith('/')
    const { attrs, errors: attrErrors } = parseAttributes(selfClosing ? rawAttrs.slice(0, rawAttrs.lastIndexOf('/')) : rawAttrs)
    for (const err of attrErrors) errors.push(issue(err.code, err.message, { line }))
    for (const [name, value] of Object.entries(attrs)) {
      validateTokenText(value, errors, line)
      if (value.length > 4096) errors.push(issue('attribute_too_large', `attribute '${name}' is too large`, { line }))
    }
    const element = { type: 'element', tag, attrs, children: [], line }
    append(element)
    if (!selfClosing && !voidTags.has(tag)) stack.push(element)
    else if (voidTags.has(tag) && !['ui-image'].includes(tag)) {
      errors.push(issue('unsupported_tag', `raw <${tag}> is not allowed; use a ui-* primitive or structural tag`, { line }))
    }
    i = closeEnd + 1
  }
  if (stack.length > 1) {
    for (const node of stack.slice(1)) {
      errors.push(issue('invalid_template', `unclosed tag <${node.tag}>`, { line: node.line }))
    }
  }
  return root
}

function validateAttributeName (tag, attr, line, errors) {
  const lower = attr.toLowerCase()
  if (lower.startsWith('on')) {
    errors.push(issue('banned_attribute', `inline event handler attribute '${attr}' is not allowed`, { line }))
    return
  }
  if (lower === 'style') {
    errors.push(issue('banned_attribute', 'inline style attributes are not allowed', { line }))
    return
  }
  if (lower === 'slot' || lower === 'is') {
    errors.push(issue('unsupported_attribute', `attribute '${attr}' is not supported on Capsule UI`, { line }))
    return
  }
  if (lower === 'class' || lower === 'id' || lower === 'title' || /^aria-[a-z-]+$/.test(lower) || /^data-[a-z0-9-]+$/.test(lower)) return
  if (tag.startsWith('ui-')) {
    const allowed = PRIMITIVE_ATTRIBUTES[tag]
    if (!allowed) {
      errors.push(issue('unsupported_tag', `unsupported Capsule UI primitive <${tag}>`, { line }))
      return
    }
    if (!allowed.includes(lower)) {
      errors.push(issue('unsupported_attribute', `attribute '${attr}' is not allowed on <${tag}>`, { line }))
    }
    if (lower === 'action' && !INTERACTIVE_PRIMITIVES.includes(tag)) {
      errors.push(issue('unsupported_attribute', `attribute 'action' is not allowed on <${tag}>`, { line }))
    }
    return
  }
  errors.push(issue('unsupported_attribute', `attribute '${attr}' is not allowed on <${tag}>`, { line }))
}

function validateAstNode (node, errors, options) {
  if (node.type === 'text') return
  for (const child of node.children) {
    if (child.type === 'element') {
      const tag = child.tag
      if (tag.startsWith('ui-')) {
        if (!PRIMITIVE_ATTRIBUTES[tag]) {
          errors.push(issue('unsupported_tag', `unsupported Capsule UI primitive <${tag}>`, { line: child.line }))
        }
      } else if (!STRUCTURAL_TAGS.includes(tag)) {
        errors.push(issue('unsupported_tag', `tag <${tag}> is not allowed in Capsule UI`, { line: child.line }))
      }
      for (const [name, value] of Object.entries(child.attrs)) {
        validateAttributeName(tag, name, child.line, errors)
        if (name === 'action') {
          if (!ACTION_PATTERN.test(value)) errors.push(issue('invalid_action', `invalid action name '${value}'`, { line: child.line }))
          if (options?.manifest?.actions) {
            const declared = Array.isArray(options.manifest.actions) ? options.manifest.actions : []
            if (!declared.some((entry) => entry?.name === value)) {
              errors.push(issue('undeclared_action', `action '${value}' is not declared in the manifest`, { line: child.line }))
            }
          }
        }
      }
      validateAstNode(child, errors, options)
    }
  }
}

function tokenizeExpression (input) {
  const tokens = []
  let i = 0
  const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch)
  const isIdent = (ch) => /[A-Za-z0-9_$]/.test(ch)
  while (i < input.length) {
    const ch = input[i]
    if (/\s/.test(ch)) { i += 1; continue }
    if (ch === "'" || ch === '"') {
      const quote = ch
      let value = ''
      i += 1
      let closed = false
      while (i < input.length) {
        const c = input[i]
        if (c === '\\') {
          const next = input[i + 1]
          if (next === undefined) throw new Error('unterminated string escape')
          const map = { n: '\n', r: '\r', t: '\t', '\\': '\\', "'": "'", '"': '"' }
          value += map[next] ?? next
          i += 2
          continue
        }
        if (c === quote) { closed = true; i += 1; break }
        value += c
        i += 1
      }
      if (!closed) throw new Error('unterminated string literal')
      tokens.push({ type: 'value', value })
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
      let raw = ''
      while (i < input.length && /[0-9.]/.test(input[i])) { raw += input[i]; i += 1 }
      const value = Number(raw)
      if (!Number.isFinite(value)) throw new Error(`invalid number '${raw}'`)
      tokens.push({ type: 'value', value })
      continue
    }
    if (isIdentStart(ch)) {
      let name = ''
      while (i < input.length && isIdent(input[i])) { name += input[i]; i += 1 }
      tokens.push({ type: 'ident', value: name })
      continue
    }
    const three = input.slice(i, i + 3)
    if (three === '===' || three === '!==') { tokens.push({ type: 'op', value: three }); i += 3; continue }
    const two = input.slice(i, i + 2)
    if (['=>', '==', '!=', '<=', '>=', '??', '?.', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two }); i += 2; continue
    }
    if ('(){}[].,?:+-*/%!<>='.includes(ch)) {
      tokens.push({ type: 'punct', value: ch }); i += 1; continue
    }
    throw new Error(`unsupported character '${ch}' in expression`)
  }
  return tokens
}

function createExpressionParser (tokens) {
  let index = 0
  const peek = () => tokens[index]
  const next = () => tokens[index++]
  const is = (value, type = 'punct') => {
    const token = peek()
    return token && token.type === type && token.value === value
  }
  const consume = (value, type = 'punct') => {
    if (!is(value, type)) throw new Error(`expected '${value}'`)
    return next()
  }
  const parsePrimary = () => {
    const token = peek()
    if (!token) throw new Error('unexpected end of expression')
    if (token.type === 'value') { next(); return { type: 'literal', value: token.value } }
    if (token.type === 'ident') {
      next()
      if (token.value === 'true' || token.value === 'false') return { type: 'literal', value: token.value === 'true' }
      if (token.value === 'null') return { type: 'literal', value: null }
      if (token.value === 'undefined') return { type: 'literal', value: undefined }
      if (token.value !== 'state' && token.value !== 'attributes') throw new Error(`unknown identifier '${token.value}'`)
      return { type: 'root', name: token.value }
    }
    if (is('(')) {
      next()
      const expr = parseExpression()
      consume(')')
      return expr
    }
    throw new Error(`unexpected token '${token.value}'`)
  }
  const parsePostfix = () => {
    let expr = parsePrimary()
    while (true) {
      if (is('.', 'punct')) {
        next()
        const property = next()
        if (!property || property.type !== 'ident') throw new Error('expected property name')
        if (DANGEROUS_PROPERTIES.has(property.value)) throw new Error('forbidden property access')
        expr = { type: 'member', object: expr, property: { type: 'literal', value: property.value }, optional: false }
        continue
      }
      if (is('?.', 'op')) {
        next()
        if (is('[')) {
          next()
          const key = parseExpression()
          consume(']')
          expr = { type: 'member', object: expr, property: key, optional: true }
          continue
        }
        const property = next()
        if (!property || property.type !== 'ident') throw new Error('expected property name after ?.')
        if (DANGEROUS_PROPERTIES.has(property.value)) throw new Error('forbidden property access')
        expr = { type: 'member', object: expr, property: { type: 'literal', value: property.value }, optional: true }
        continue
      }
      if (is('[')) {
        next()
        const key = parseExpression()
        consume(']')
        expr = { type: 'member', object: expr, property: key, optional: false }
        continue
      }
      break
    }
    return expr
  }
  const parseUnary = () => {
    if (is('!') || is('-') || is('+')) {
      const op = next().value
      return { type: 'unary', op, argument: parseUnary() }
    }
    return parsePostfix()
  }
  const makeBinaryLevel = (operators, nextLevel) => () => {
    let left = nextLevel()
    while (true) {
      const token = peek()
      if (!token || token.type !== 'op' || !operators.includes(token.value)) break
      next()
      const right = nextLevel()
      left = { type: 'binary', op: token.value, left, right }
    }
    return left
  }
  const parseMultiplicative = makeBinaryLevel(['*', '/', '%'], parseUnary)
  const parseAdditive = makeBinaryLevel(['+', '-'], parseMultiplicative)
  const parseComparison = makeBinaryLevel(['<', '<=', '>', '>='], parseAdditive)
  const parseEquality = makeBinaryLevel(['==', '!=', '===', '!=='], parseComparison)
  const parseLogicalAnd = makeBinaryLevel(['&&'], parseEquality)
  const parseLogicalOr = makeBinaryLevel(['||'], parseLogicalAnd)
  const parseNullish = makeBinaryLevel(['??'], parseLogicalOr)
  const parseTernary = () => {
    const test = parseNullish()
    if (is('?')) {
      next()
      const consequent = parseExpression()
      consume(':')
      const alternate = parseTernary()
      return { type: 'conditional', test, consequent, alternate }
    }
    return test
  }
  const parseExpression = () => parseTernary()
  return { parseExpression, tokens, get index () { return index }, set index (v) { index = v } }
}

function evaluateExpressionAst (ast, context) {
  if (!ast) return undefined
  switch (ast.type) {
    case 'literal': return ast.value
    case 'root': return context[ast.name]
    case 'member': {
      const object = evaluateExpressionAst(ast.object, context)
      if (object === null || object === undefined) {
        if (ast.optional) return undefined
        return undefined
      }
      const key = evaluateExpressionAst(ast.property, context)
      if (DANGEROUS_PROPERTIES.has(String(key))) return undefined
      return object[key]
    }
    case 'unary': {
      const value = evaluateExpressionAst(ast.argument, context)
      if (ast.op === '!') return !value
      if (ast.op === '-') return -value
      if (ast.op === '+') return +value
      return undefined
    }
    case 'binary': {
      if (ast.op === '&&') {
        const left = evaluateExpressionAst(ast.left, context)
        return left ? evaluateExpressionAst(ast.right, context) : left
      }
      if (ast.op === '||') {
        const left = evaluateExpressionAst(ast.left, context)
        return left ? left : evaluateExpressionAst(ast.right, context)
      }
      if (ast.op === '??') {
        const left = evaluateExpressionAst(ast.left, context)
        return left === null || left === undefined ? evaluateExpressionAst(ast.right, context) : left
      }
      const left = evaluateExpressionAst(ast.left, context)
      const right = evaluateExpressionAst(ast.right, context)
      switch (ast.op) {
        case '+': return left + right
        case '-': return left - right
        case '*': return left * right
        case '/': return left / right
        case '%': return left % right
        case '<': return left < right
        case '<=': return left <= right
        case '>': return left > right
        case '>=': return left >= right
        case '===': return left === right
        case '!==': return left !== right
        // eslint-disable-next-line eqeqeq
        case '==': return left == right
        // eslint-disable-next-line eqeqeq
        case '!=': return left != right
        default: return undefined
      }
    }
    case 'conditional': return evaluateExpressionAst(ast.test, context)
      ? evaluateExpressionAst(ast.consequent, context)
      : evaluateExpressionAst(ast.alternate, context)
    default: return undefined
  }
}

function parseGetterObject (script) {
  const trimmed = script.trim()
  if (!trimmed) return { getters: {}, error: null }
  try {
    const tokens = tokenizeExpression(trimmed)
    let cursor = 0
    const peek = () => tokens[cursor]
    const next = () => tokens[cursor++]
    const expect = (value, type = 'punct') => {
      const token = next()
      if (!token || token.type !== type || token.value !== value) throw new Error(`expected '${value}'`)
      return token
    }
    expect('export', 'ident')
    expect('const', 'ident')
    expect('getters', 'ident')
    expect('=')
    expect('{')
    const getters = {}
    const readGetterExpression = () => {
      const parser = createExpressionParser(tokens.slice(cursor))
      const ast = parser.parseExpression()
      cursor += parser.index
      return ast
    }
    while (peek() && !(peek().type === 'punct' && peek().value === '}')) {
      const keyTok = next()
      if (!keyTok || (keyTok.type !== 'ident' && keyTok.type !== 'value')) throw new Error('expected getter name')
      const key = String(keyTok.value)
      if (!IDENTIFIER_PATTERN.test(key)) throw new Error(`invalid getter name '${key}'`)
      if (Object.hasOwn(getters, key)) throw new Error(`duplicate getter '${key}'`)
      expect(':')
      const params = []
      if (peek()?.type === 'punct' && peek().value === '(') {
        next()
        if (peek()?.type === 'punct' && peek().value === '{') {
          next()
          while (peek() && !(peek().type === 'punct' && peek().value === '}')) {
            const p = next()
            if (!p || p.type !== 'ident' || !['state', 'attributes'].includes(p.value)) throw new Error('unsupported getter parameter')
            params.push(p.value)
            if (peek()?.type === 'punct' && peek().value === ',') next()
          }
          expect('}')
        }
        expect(')')
      }
      expect('=>', 'op')
      const ast = readGetterExpression()
      getters[key] = { params, ast }
      if (peek()?.type === 'punct' && peek().value === ',') { next(); continue }
      if (!(peek()?.type === 'punct' && peek().value === '}')) throw new Error('expected comma or closing getter object')
    }
    expect('}')
    if (peek()?.type === 'punct' && peek().value === ';') next()
    if (peek()) throw new Error('unexpected script content after getters')
    return { getters, error: null }
  } catch (err) {
    return { getters: {}, error: err?.message ?? 'unsupported script' }
  }
}

function validateSourcePatterns (source, errors) {
  const lower = source.toLowerCase()
  for (const token of BANNED_PATTERNS) {
    if (lower.includes(token)) {
      errors.push(issue('banned_ui_pattern', `forbidden API/pattern in generated UI: ${token}`))
    }
  }
}

function validateRawSource (source, errors) {
  if (typeof source !== 'string' || !source.trim()) {
    errors.push(issue('empty_source', 'component source required'))
    return false
  }
  return true
}

export function validateCapsuleUi (source, tag, { manifest = null, maxBytes = CAPSULE_UI_MAX_BYTES } = {}) {
  const errors = []
  if (!validateRawSource(source, errors)) return { valid: false, errors }
  if (!isValidCapsuleTag(tag)) errors.push(issue('invalid_capsule_tag', `invalid Capsule UI tag '${tag ?? ''}'`))
  if (source.length > maxBytes) errors.push(issue('ui_too_large', `UI source exceeds ${maxBytes} bytes`))
  validateSourcePatterns(source, errors)
  const blocks = extractComponentBlocks(source)
  errors.push(...blocks.errors)
  const templates = blocks.blocks.filter((b) => b.name === 'template')
  if (templates.length === 0) errors.push(issue('missing_template', 'Capsule UI must include a root <template>'))
  if (templates.length > 1) errors.push(issue('multiple_templates', 'Capsule UI must include exactly one <template>'))
  const template = templates[0]
  const style = blocks.blocks.find((b) => b.name === 'style')
  const script = blocks.blocks.find((b) => b.name === 'script')
  let ast = null
  if (template) {
    if (Object.keys(template.attrs).some((name) => name !== 'id')) {
      errors.push(issue('unsupported_attribute', 'template only supports an optional id attribute'))
    }
    if (template.attrs.id && template.attrs.id !== tag) {
      errors.push(issue('template_tag_mismatch', `template id '${template.attrs.id}' does not match expected tag '${tag}'`))
    }
    ast = parseTemplateAst(template.content, errors, lineAt(source, template.contentIndex ?? 0))
    validateAstNode(ast, errors, { manifest })
  }
  if (style) {
    if (Object.keys(style.attrs).length > 0) errors.push(issue('unsupported_attribute', 'style block does not support attributes'))
    if (style.content.trim()) {
      const scoped = scopeCapsuleCss(style.content, '[data-capsule-instance="preview"]')
      for (const err of scoped.errors) errors.push(issue(err.code, err.message))
    }
  }
  let getters = {}
  if (script) {
    if (script.attrs.type && script.attrs.type.toLowerCase() !== 'module') {
      errors.push(issue('unsupported_script', 'script block must use type="module"'))
    }
    const extra = Object.keys(script.attrs).filter((name) => name !== 'type')
    if (extra.length) errors.push(issue('unsupported_script', 'script block does not support attributes'))
    const parsed = parseGetterObject(script.content)
    if (parsed.error) errors.push(issue('unsupported_script', parsed.error, { line: lineAt(source, script.contentIndex ?? 0) }))
    else getters = parsed.getters
  }
  return { valid: errors.length === 0, errors, tag, ast, template: template?.content ?? null, style: style?.content ?? null, getters }
}

export function compileCapsuleExpressionAst (ast) {
  return (context) => evaluateExpressionAst(ast, context)
}

export function evaluateCapsuleGetter (getter, context) {
  if (!getter) return undefined
  try {
    return evaluateExpressionAst(getter.ast, context)
  } catch {
    return undefined
  }
}

function splitSelectors (selectorText) {
  const selectors = []
  let current = ''
  let depth = 0
  let quote = null
  for (let i = 0; i < selectorText.length; i += 1) {
    const ch = selectorText[i]
    if (quote) {
      current += ch
      if (ch === '\\') { current += selectorText[i + 1] ?? ''; i += 1; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue }
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      selectors.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) selectors.push(current.trim())
  return selectors
}

function scopeSelectorText (selector, scopeSelector, mode) {
  let output = selector.trim()
  if (!output) return ''
  if (CSS_FORBIDDEN_SELECTOR.test(output)) return null
  if (/::slotted\b|\bslot\b/i.test(output)) return null
  if (/:host-context\b/i.test(output)) return null
  output = output.replace(/:host\b/gi, mode === 'scope' ? ':scope' : `:where(${scopeSelector})`)
  if (mode === 'scope') return output
  if (output.includes(':scope')) return output.replace(/:scope\b/g, `:where(${scopeSelector})`)
  return `:where(${scopeSelector}) ${output}`
}

function findMatchingBrace (css, openIndex) {
  let depth = 0
  let quote = null
  for (let i = openIndex; i < css.length; i += 1) {
    const ch = css[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end < 0) return -1
      i = end + 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function stripCssComments (css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function scopeCssBlock (css, scopeSelector, mode, errors) {
  let output = ''
  let i = 0
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i += 1
    if (i >= css.length) break
    const open = css.indexOf('{', i)
    if (open < 0) {
      const trailing = css.slice(i).trim()
      if (trailing) errors.push({ code: 'invalid_style', message: `invalid CSS declaration '${trailing.slice(0, 32)}'` })
      break
    }
    const prelude = css.slice(i, open).trim()
    const close = findMatchingBrace(css, open)
    if (close < 0) {
      errors.push({ code: 'invalid_style', message: 'unclosed CSS block' })
      break
    }
    const body = css.slice(open + 1, close)
    if (prelude.startsWith('@')) {
      const at = /^@([a-z-]+)/i.exec(prelude)?.[1]?.toLowerCase() ?? ''
      if (!['media', 'supports', 'container'].includes(at)) {
        errors.push({ code: 'invalid_style', message: `unsupported CSS at-rule @${at}` })
      } else {
        const nested = scopeCssBlock(body, scopeSelector, mode, errors)
        output += `${prelude} {\n${nested}\n}\n`
      }
    } else {
      const selectors = splitSelectors(prelude)
      if (selectors.length === 0) {
        errors.push({ code: 'invalid_style', message: 'empty CSS selector' })
      } else {
        const scopedSelectors = selectors.map((selector) => scopeSelectorText(selector, scopeSelector, mode))
        if (scopedSelectors.some((selector) => !selector)) {
          errors.push({ code: 'invalid_style', message: `CSS selector escapes Capsule scope: ${prelude}` })
        } else {
          output += `${scopedSelectors.join(', ')} { ${body.trim()} }\n`
        }
      }
    }
    i = close + 1
  }
  return output
}

export function scopeCapsuleCss (css, scopeSelector = ':scope') {
  const errors = []
  if (typeof css !== 'string' || !css.trim()) return { css: '', errors }
  const raw = stripCssComments(css)
  const lower = raw.toLowerCase()
  for (const token of CSS_BANNED_PATTERNS) {
    if (lower.includes(token)) errors.push({ code: 'invalid_style', message: `forbidden CSS pattern: ${token}` })
  }
  if (/(^|[;{\s])position\s*:\s*fixed\b/i.test(raw)) {
    errors.push({ code: 'invalid_style', message: 'position: fixed is not allowed in Capsule CSS' })
  }
  const scopedRules = scopeCssBlock(raw, scopeSelector, 'scope', errors)
  const fallbackRules = scopeCssBlock(raw, scopeSelector, 'fallback', errors)
  if (errors.length > 0) return { css: '', errors }
  return {
    css: `@layer components {\n@supports (@scope) {\n@scope (${scopeSelector}) {\n${scopedRules}}\n}\n@supports not (@scope) {\n${fallbackRules}}\n}\n`,
    errors
  }
}

export { validateSourcePatterns, parseGetterObject }
