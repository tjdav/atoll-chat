/**
 * Opens the app with a synthetic session.
 *
 * `/app` redirects to the login page without a session token, so only tests
 * that assert the signed-out behavior visit it directly.
 */
export async function openApp(page, path = '/app/') {
  // Only the token matters for the redirect; the profile request keeps its
  // default 404 so the shell stays in its offline-usable state, as before.
  // Seed it once per tab: the auth plugin migrates it into secure storage and
  // removes the legacy copy, so a later navigation after sign-out must not be
  // signed back in by a re-injected token.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('atoll_test_token_seeded')) return
    sessionStorage.setItem('atoll_test_token_seeded', '1')
    localStorage.setItem('atoll_session_token', 'test-session-token')
  })
  await page.goto(path)
}
