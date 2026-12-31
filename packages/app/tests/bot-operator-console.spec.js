import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { openApp } from './helpers/open-app.js'
import { b64uToBytes, bytesToB64u, generateUserKeyPair, openJson } from '../src/lib/bot/crypto.js'
import {
  OPERATOR_RESPONSE_INFO,
  createOperatorPayloadWrap
} from '../src/lib/bot/operators.js'

const audit = async (page, name) => {
  const results = await new AxeBuilder({ page }).analyze()
  const violations = results.violations.map(
    (violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s) - ${violation.nodes.map((node) => node.target.join(' ')).join(' | ')}`
  )
  expect(violations, `${name}:\n${violations.join('\n')}`).toEqual([])
}

test('operator console decrypts queue payloads, sends encrypted responses and audits @chat @a11y @responsive', async ({ page }, testInfo) => {
  const compact = testInfo.project.name === 'mobile'
  const operator = generateUserKeyPair()
  const bot = generateUserKeyPair()
  const operatorSecret = bytesToB64u(operator.secretKey)
  const { envelope } = await createOperatorPayloadWrap({
    payload: { question: 'Approve refund?' },
    operatorUserId: 'user-test',
    operatorPublicKey: operator.publicKey
  })
  let answered = false
  let responsePayload = null

  await page.addInitScript((secret) => {
    localStorage.setItem('atoll_session_token', 'test-session-token')
    sessionStorage.setItem('atoll_sec:bot.user-encryption-key:user-test', secret)
  }, operatorSecret)

  await page.route('**/api/v1/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ version: '3.0.6', bots_enabled: true, capsules_enabled: true })
  }))
  await page.route(/\/api\/v1\/users\/me$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ id: 'user-test', username: 'tester' })
  }))
  await page.route(/\/api\/v1\/users\/me\/operator-bots$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{ bot_id: 'bot-1', display_name: 'Magic Bot', handle: 'magic' }])
  }))
  await page.route(/\/api\/v1\/users\/me\/encryption-key$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ encryption_pubkey: operator.publicKey })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      botId: 'bot-1',
      displayName: 'Magic Bot',
      handle: 'magic',
      keyBundle: { version: 1, botCommandPubkey: bot.publicKey }
    })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1\/operator-queue(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(answered ? [] : [{
      id: 'opq_1',
      request_id: 'req-1',
      status: 'pending',
      created_at: '2026-12-31T00:00:00Z',
      expires_at: null
    }])
  }))
  await page.route(/\/api\/v1\/bots\/bot-1\/operator-queue\/req-1$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      id: 'opq_1',
      request_id: 'req-1',
      status: answered ? 'answered' : 'pending',
      created_at: '2026-12-31T00:00:00Z',
      expires_at: null,
      operator_wrap: { operator_user_id: 'user-test', envelope }
    })
  }))
  await page.route(/\/api\/v1\/bots\/bot-1\/operator-queue\/req-1\/respond$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    responsePayload = route.request().postDataJSON()
    answered = true
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'opq_1',
        request_id: 'req-1',
        status: 'answered',
        created_at: '2026-12-31T00:00:00Z',
        expires_at: null
      })
    })
  })

  await openApp(page, '/app/?rail=dev.atoll.recipes.operator-console&list=operator-console&detail=operator-console-request&id=bot-1%3Areq-1')
  const list = page.locator('x-operator-console-list')
  const detail = page.locator('x-operator-console-detail')
  if (compact) {
    await expect(list).toBeHidden()
  } else {
    await expect(list).toBeVisible()
    await expect(list.locator('button.c-list-btn')).toHaveAttribute('data-request-id', 'req-1')
  }
  await expect(detail).toBeVisible()
  await expect(detail.locator('.op-console__payload').first()).toContainText('Approve refund?')
  await expect(detail.locator('[data-action="send-operator-response"]')).toBeVisible()
  await audit(page, 'operator console')

  await detail.locator('textarea').fill('Approved')
  await detail.locator('[data-action="send-operator-response"]').click()
  await expect(detail.locator('[role="status"]')).toContainText('Response sent.')
  await expect(detail.locator('[data-action="send-operator-response"]')).toHaveCount(0)
  expect(responsePayload?.response_ciphertext).toBeTruthy()

  const envelopeJson = JSON.parse(new TextDecoder().decode(b64uToBytes(responsePayload.response_ciphertext)))
  expect(envelopeJson.info).toBe(OPERATOR_RESPONSE_INFO)
  expect(await openJson(envelopeJson, bot.secretKey, OPERATOR_RESPONSE_INFO)).toEqual({ body: 'Approved' })
  if (compact) {
    await page.locator('.surface-host__back-btn').click()
    await expect(list).toBeVisible()
    await expect(detail).toBeHidden()
    await audit(page, 'operator console list')
  }
})
