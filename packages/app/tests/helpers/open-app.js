/**
 * Opens the app with a synthetic session.
 *
 * `/app` redirects to the login page without a session token, so only tests
 * that assert the signed-out behavior visit it directly.
 */
export async function openApp(page, path = '/app/') {
  // Only the token matters for the redirect; the profile request keeps its
  // default 404 so the shell stays in its offline-usable state, as before.
  await page.addInitScript(() => localStorage.setItem('atoll_session_token', 'test-session-token'))
  await page.goto(path)
}
