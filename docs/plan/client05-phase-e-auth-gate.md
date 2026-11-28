# Phase E — Auth Gate

**File:** `spec/phases/05-phase-e-auth-gate.md`
**Tasks:** 3
**Purpose:** Build the standalone authentication page (`index.html`) with login, register (chosen username), and recovery views. This is the first user-facing surface in the app.
**Dependencies:** Phase D merged. All eleven infrastructure tasks complete. Primitives available, floating controller available, router available, auth plugin functional.

---

## 1. Phase outcome

When Phase E is done, a user can:

1. Open the app and land on the auth gate.
2. Log in with an existing username and password, completing the OPRF + OPAQUE handshake, receiving a session token, and being redirected to `app.html`.
3. Register a new account (chosen username mode) with an invite code, ALTCHA proof-of-work, username, display name, and password. The flow displays recovery codes once, requires download, requires confirmation by typing the third code back, and then redirects to `app.html`.
4. Recover an account using a recovery code, set a new password, and be redirected to `app.html`.

The generated username mode (register with a generated four-word name + save screen) is deferred to V2-20 in Phase F. V2-48b ships only the chosen-username flow.

The auth gate is a distinct static page from the main app. It's lighter (fewer plugins, no socket, no storage beyond the auth token), and it fails gracefully if the server is unreachable. A user who can't log in should see a clear error, not a blank screen.

If Phase E is done wrong, the app can't be used at all. This is the critical UX moment — the first thirty seconds of every new user's experience.

---

## 2. Prerequisites

From Phase A:

- No specific verification gates for this phase. Phase A's facts are already applied.

From Phase C:

- Auth plugin functional (`auth.login`, `auth.register`, `auth.recover`, `auth.boot`)
- i18n plugin functional
- Icons plugin functional
- Auth plugin's derived key helpers work end-to-end against the live server

From Phase D:

- Form primitives: `ui-button`, `ui-input`, `ui-textarea`, `ui-checkbox`, `ui-switch`, `ui-radio`, `ui-select`, `ui-slider`
- Display primitives: `ui-text`, `ui-divider`, `ui-card`, `ui-stack`, `ui-badge`, `ui-chip`, `ui-timestamp`, `ui-skeleton`
- Overlay primitives: `ui-tooltip`, `ui-disclosure`, `ui-sheet`, `ui-toast`, `ui-context-menu`
- Media primitives: `ui-profile`, `ui-profile-group`, `ui-image`, `ui-progress`, `ui-icon`, `ui-spinner`
- Floating controller operational
- Router operational

From external:

- Server's `/auth/register/*`, `/auth/login/*`, `/auth/recover/*`, `/oprf/blind`, `/auth/register/challenge` endpoints are functional
- An invite code has been generated for testing (via admin UI or CLI)
- The ALTCHA server configuration is active (`altcha.enabled: true` in capabilities)

---

## 3. Wave structure

**Wave 1** — Auth gate shell and login (1 task):

- V2-48a Auth gate shell + login view

**Wave 2** — Register and recovery (2 tasks, parallel, both depend on V2-48a):

- V2-48b Register view (chosen username)
- V2-48c Recovery view

---

## 4. Wave 1 — Auth gate shell and login

---

### V2-48a Auth gate shell and login view

**Size:** M
**Spec reference:** Client Spec §16.1–§16.2 (Auth gate, login), §4.1 (Pages)

**Deliverables:**

```
packages/app/
├── src/
│   ├── pages/
│   │   └── index.html                   (auth gate page; replaces hello-world from V2-00b)
│   ├── components/
│   │   └── auth/
│   │       ├── auth-shell.html          (page layout: centered card, brand header)
│   │       ├── auth-form-field.html     (composed: label + input + error + hint)
│   │       └── auth-login-view.html     (login form)
│   └── plugins/
│       └── auth-gate-plugin.js          (auth gate specific: no socket, no storage beyond token)
```

**Requirements:**

1. **`index.html`** — the auth gate page. Structure:
   - `<html>` with `lang="en"` and `data-theme` attribute driven by system preference (light default; `prefers-color-scheme: dark` respected via JS).
   - `<meta viewport="width=device-width, initial-scale=1.0, viewport-fit=cover">` (safe areas).
   - A single `<auth-shell>` mount point.
   - Script tag that initializes the auth-gate plugin (lighter than the full app).

   The auth gate is a distinct page from `app.html`. It loads a subset of plugins:
   - `i18n`
   - `icons`
   - `platform`
   - `secure-storage` (for session token)
   - `auth`
   - `capabilities` (needed for ALTCHA config)
   - `floating` (for error toasts and dialogs)
   - `router` (for URL state within auth: `?view=login`)

   It does **not** load:
   - `storage` (SQLite) — no local data on the auth gate
   - `sync`, `preferences`, `chat` — no user data yet
   - `socket` — no real-time connection until authenticated
   - `lifecycle`, `deep-link` — not needed on the auth gate

2. **`auth-gate-plugin.js`** — a plugin that:
   - Reads capabilities on boot (needed for ALTCHA).
   - Checks `auth.boot()` — if a valid session exists in secureStorage, redirect immediately to `app.html`. This handles the "user already logged in" case.
   - Exposes a small `authGate` context with helpers used by the views.

   ```js
   {
     authGate: {
       isReady: () => boolean,           // capabilities loaded, boot checked
       capabilities: () => Capabilities,
       redirectToApp: () => void         // window.location.href = '/app.html'
     }
   }
   ```

3. **`auth-shell.html`** — page layout. Structure:
   ```html
   <template id="auth-shell">
     <div class="auth-page safe-top safe-bottom">
       <div class="auth-brand">
         <img class="auth-logo" src="/assets/logo.svg" alt="">
         <h1 class="auth-brand-name">{{ appName }}</h1>
       </div>
       <main class="auth-card" ref="viewSlot"></main>
       <footer class="auth-footer">
         <p class="auth-footer-text">{{ footerText }}</p>
       </footer>
     </div>
   </template>
   ```

   Requirements:
   - Centered on desktop (max-width 400px, vertically centered).
   - Full-width on mobile with safe-area padding.
   - `<main>` slot is where the current view (login, register, recovery) renders.
   - Brand: app name from i18n, logo asset.
   - Footer: optional legal/help text from i18n.

   The view is determined by `router.getCurrentRoute().view` (query param `?view=login`). Default is `login`. The shell mounts the appropriate child component based on the view. No conditional rendering in the template — the shell writes the view tag to the slot in `client()`.

4. **`auth-form-field.html`** — composed primitive for form fields. Wraps `<ui-input>` (or `<ui-textarea>`) with a label, error message, and optional hint.

   ```html
   <template id="auth-form-field">
     <label class="field">
       <span class="field-label">{{ label }}</span>
       <ui-input
         ref="input"
         type="{{ type }}"
         placeholder="{{ placeholder }}"
         value="{{ value }}"
         disabled="{{ disabled }}"
         required="{{ required }}"
         error="{{ error }}"
         autocomplete="{{ autocomplete }}"
         inputmode="{{ inputmode }}"
       ></ui-input>
       <span class="field-hint" hidden="{{ noHint }}">{{ hint }}</span>
     </label>
   </template>
   ```

   Attributes: `label`, `type` (default 'text'), `placeholder`, `value`, `disabled`, `required`, `error`, `hint`, `autocomplete`, `inputmode`, `name`.

   Events: `input` (native input event), `change`.

   The `name` attribute is forwarded to the underlying `<ui-input>` so it participates in forms. `autocomplete` values: `username`, `current-password`, `new-password`, `email`, `one-time-code`.

5. **`auth-login-view.html`** — the login form.

   Structure:
   ```html
   <template id="auth-login-view">
     <form ref="form" class="login-form">
       <h2 class="login-title">{{ title }}</h2>
       <p class="login-subtitle">{{ subtitle }}</p>

       <auth-form-field
         name="username"
         label="{{ usernameLabel }}"
         autocomplete="username"
         required
       ></auth-form-field>

       <auth-form-field
         name="password"
         type="password"
         label="{{ passwordLabel }}"
         autocomplete="current-password"
         required
       ></auth-form-field>

       <div class="login-error" hidden="{{ noError }}">
         {{ errorMessage }}
       </div>

       <ui-button
         ref="submit"
         type="submit"
         label="{{ submitLabel }}"
         variant="primary"
         loading="{{ submitting }}"
       ></ui-button>

       <div class="login-links">
         <a href="?view=register" class="login-link">{{ registerLink }}</a>
         <a href="?view=recover" class="login-link">{{ recoverLink }}</a>
       </div>
     </form>
   </template>
   ```

   Behavior in `client()`:
   1. Handle form submit.
   2. Read `username` and `password` from refs.
   3. Set `state.submitting = true`.
   4. Call `auth.login(username, password)`.
   5. On success: call `authGate.redirectToApp()`.
   6. On failure: set `state.errorMessage` from the error, `state.submitting = false`.
   7. Clear password field on failure (security).

   Error handling per Server Spec §6.2 and Client Spec §16.2:
   - `401` → "Invalid username or password"
   - `409` → "Server has been reset. Please register again." (OPRF key rotation)
   - `429` → "Too many attempts. Try again in X minutes." (rate limit)
   - Network error → "Could not reach the server. Check your connection."
   - Unknown error → "Something went wrong. Try again."

   Errors are also surfaced via `ui-toast` if the user has scrolled the form (so they don't miss the inline message).

6. **Biometric login button** — if the auth plugin's `isBiometricAvailable()` returns true (from V2-51, deferred to Phase P but the check exists from V2-01), show a "Log in with Face ID" button below the submit. In v1 without V2-51, this button is hidden. The check is a capability probe, not a crash if unavailable.

7. **Brand and i18n** — all visible strings from i18n:
   - `auth_login_title` — "Sign in"
   - `auth_login_subtitle` — "Welcome back to Atoll Chat"
   - `auth_login_username_label` — "Username"
   - `auth_login_password_label` — "Password"
   - `auth_login_submit` — "Sign in"
   - `auth_login_register_link` — "Create an account"
   - `auth_login_recover_link` — "Lost access? Use a recovery code"
   - `auth_login_error_invalid` — "Invalid username or password"
   - `auth_login_error_rate_limit` — "Too many attempts. Try again in {minutes} minutes."
   - `auth_login_error_network` — "Could not reach the server. Check your connection."

8. **View routing** — clicking the register link sets `window.location.href = '?view=register'`, which triggers the shell to swap views. Clicking recover goes to `?view=recover`. No client-side routing needed here; the auth gate is a separate page and navigation is a URL change.

9. **Session boot redirect** — on `auth-gate-plugin.js` init:
   ```js
   client: {
     init: async ({ auth, capabilities, store }) => {
       // Fetch capabilities (needed for ALTCHA)
       const caps = await fetch('/capabilities').then(r => r.json())
       store.capabilities = caps

       // Boot: check for existing session
       await auth.boot()
       if (auth.isAuthenticated()) {
         window.location.href = '/app.html'
       }
     }
   }
   ```

10. **Error resilience** — if `GET /capabilities` fails, show the login form anyway with a warning that ALTCHA may not work for registration. Login does not need capabilities (only registration does).

11. **Rate limit feedback** — when login returns `429`, display the countdown from the `Retry-After` header. Disable the submit button during the countdown.

**Constraints:**

- Do not use `app.html`'s layout. The auth gate is a distinct page with its own plugin set.
- Do not add the register view's generated-username mode here. Only the chosen-username form ships in V2-48b.
- Do not implement biometric unlock in v1. Show the button only if the biometric plugin reports availability (deferred to Phase P). For v1, the button is hidden.
- Do not persist anything except the session token in secureStorage. No user data, no preferences, no draft state.
- Do not redirect on login before the token is saved to secureStorage.
- Do not display the raw server error. Always map to a user-friendly message.

**Acceptance criteria:**

1. Visiting `/` (or `/index.html`) loads the auth gate.
2. If a valid session exists in secureStorage, the page redirects to `/app.html` immediately (before rendering the login form).
3. The login form renders with username, password, submit button, and links to register/recover.
4. Submitting with valid credentials calls `auth.login`, stores the token, and redirects to `/app.html`.
5. Submitting with invalid credentials shows an inline error "Invalid username or password" and clears the password field.
6. Three consecutive invalid attempts trigger the `429` path and show the rate limit countdown.
7. Network failure shows a "Could not reach the server" error.
8. All strings are localized.
9. Passes `@axe-core/playwright` on the login view.
10. Screenshots in light and dark mode, at mobile, tablet, and desktop viewports.
11. The form submits via Enter key.
12. Autocomplete attributes are correctly set (`username`, `current-password`).

**Verification steps:**

```bash
pnpm test:batch auth-gate --grep "login"
# Playwright test:
#   - load /
#   - assert form renders
#   - submit invalid creds → assert error
#   - submit valid creds → assert redirect
#   - with pre-existing session → assert immediate redirect
```

**Out of scope:**

- Register flow (V2-48b)
- Recovery flow (V2-48c)
- Biometric unlock button (deferred to Phase P)
- Device linking (V2-133)
- Deep link auth flow (already handled by V2-02d)

**Notes for future readers:**

The auth gate is deliberately a separate page from `app.html`. It has a different plugin set, a different layout, and a different lifecycle. Loading the full app just to show a login form would waste bandwidth and time for unauthenticated users.

The redirect-on-boot behavior is critical. A user with a valid session should never see the login form. `auth.boot()` reads the token from secureStorage, verifies it with `GET /users/me`, and if valid, the page redirects. The user perceives this as "the app just opened."

The `auth-form-field` composed primitive exists because every field in every auth form has the same structure: label + input + error + hint. Writing that structure inline 10+ times across login, register, and recovery forms would duplicate dozens of lines of markup and CSS. One composed component solves it.

Login errors are shown inline (below the password field) AND as a toast if the form is long. This is because on mobile with a small viewport, the inline error may be above the visible area. The toast ensures the user sees the error.

The biometric button is capability-detected. In v1, the biometric plugin doesn't ship, so the check returns false. The button code path exists (it's a couple of lines) but is never triggered. When V2-51 lands in Phase P, the button automatically appears if the device supports it.

---

## 5. Wave 2 — Register and recovery

---

### V2-48b Register view (chosen username)

**Size:** M
**Spec reference:** Client Spec §16.3 (Register view, chosen username mode)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── auth/
│           ├── auth-register-view.html    (registration form)
│           └── auth-altcha-widget.html    (ALTCHA proof-of-work widget)
```

**Requirements:**

1. **Registration form** — required fields:
   - Invite code (8-character Crockford Base32)
   - ALTCHA widget (proof-of-work challenge)
   - Username (6+ characters, no complexity rules, dictionary warning only)
   - Display name (the user's chosen display name, encrypted with `display_name_key` before transmission)
   - Password (same requirements as login)
   - Submit button

   ```html
   <template id="auth-register-view">
     <form ref="form" class="register-form">
       <h2 class="register-title">{{ title }}</h2>
       <p class="register-subtitle">{{ subtitle }}</p>

       <auth-form-field
         name="invite_code"
         label="{{ inviteLabel }}"
         autocomplete="off"
         required
       ></auth-form-field>

       <auth-altcha-widget ref="altcha"></auth-altcha-widget>

       <auth-form-field
         name="username"
         label="{{ usernameLabel }}"
         autocomplete="username"
         required
       ></auth-form-field>
       <p class="field-warning" hidden="{{ noUsernameWarning }}">
         {{ usernameWarning }}
       </p>

       <auth-form-field
         name="display_name"
         label="{{ displayNameLabel }}"
         autocomplete="name"
         required
       ></auth-form-field>

       <auth-form-field
         name="password"
         type="password"
         label="{{ passwordLabel }}"
         autocomplete="new-password"
         required
       ></auth-form-field>

       <div class="register-error" hidden="{{ noError }}">
         {{ errorMessage }}
       </div>

       <ui-button
         ref="submit"
         type="submit"
         label="{{ submitLabel }}"
         variant="primary"
         loading="{{ submitting }}"
       ></ui-button>

       <p class="register-signin">
         {{ signinPrompt }}
         <a href="?view=login" class="register-link">{{ signinLink }}</a>
       </p>
     </form>
   </template>
   ```

2. **ALTCHA widget** — `<auth-altcha-widget>`:

   ```html
   <template id="auth-altcha-widget">
     <div class="altcha-widget" ref="container">
       <div class="altcha-checking" hidden="{{ notChecking }}">
         <ui-spinner size="sm"></ui-spinner>
         <span>{{ checkingText }}</span>
       </div>
       <div class="altcha-ready" hidden="{{ notReady }}">
         <ui-checkbox
           ref="checkbox"
           label="{{ readyText }}"
         ></ui-checkbox>
       </div>
       <div class="altcha-solved" hidden="{{ notSolved }}">
         <ui-icon name="check-circle" state="filled" color="--success"></ui-icon>
         <span>{{ solvedText }}</span>
       </div>
       <div class="altcha-error" hidden="{{ noError }}">
         <span>{{ errorText }}</span>
         <ui-button
           ref="retry"
           label="{{ retryText }}"
           variant="secondary"
         ></ui-button>
       </div>
     </div>
   </template>
   ```

   Behavior:
   - On mount, fetch `GET /auth/register/challenge` → `{ parameters, signature }`.
   - Compute proof-of-work client-side using ALTCHA v2 algorithm: find a nonce `n` such that `SHA-256(parameters.salt || n)` starts with `cost` leading zeros. The exact algorithm is per the `altcha` npm package (which we install as a dependency).
   - Emit `solved` event with `{ payload: base64(JSON.stringify({ parameters, solution })) }`.
   - On failure (challenge fetch fails or wrong signature), show error and retry button.

   The widget emits:
   - `altcha:solved` — solution computed, payload ready.
   - `altcha:expired` — solution invalidated (rare; challenge expires after 5 minutes per server config).

3. **Invite code input** — plain text input. No client-side validation beyond non-empty. The server rejects invalid codes.

4. **Username input** — no client-side length or complexity validation beyond `required`. The server enforces the rules. Username warning (dictionary check) is optional and can be added later — for v1, no warning.

5. **Display name encryption** — before calling `auth.register`, the client:
   - Derives `display_name_key` from the OPRF token (part of `auth.register`'s flow).
   - Encrypts the display name with AES-256-GCM, nonce = 12 bytes random.
   - Sends `encrypted_display = base64url(nonce || ciphertext)`.
   
   `auth.register` handles this internally. The component just passes the plaintext display name.

6. **Registration flow** in `client()`:
   1. Read invite code, username, display name, password from refs.
   2. Read ALTCHA payload from `refs('altcha')` (component method).
   3. If ALTCHA not solved: show error, return.
   4. Set `state.submitting = true`.
   5. Call `auth.register({ username, password, displayName, altcha, inviteCode })`.
   6. On success: the auth plugin returns `{ sessionToken, userId, recoveryCodes }`.
   7. **Immediately navigate to the recovery codes display.** This is a critical step — the codes must be shown once and downloaded.
   8. After download confirmation, redirect to `/app.html`.

7. **Recovery codes display** — after registration, a separate screen shows:
   - The user's username (for confirmation).
   - An array of 8 recovery codes, each a 16-character Crockford Base32 string.
   - A "Download as .txt" button.
   - A "Copy all codes" button.
   - A confirmation field: "Type the 3rd code to confirm you have saved it."
   - A submit button, disabled until the input matches.

   The user cannot proceed without confirmation. If they refresh or close the tab before confirming, the account is created but the recovery codes are lost forever (they're not stored on the server in plaintext). A warning makes this clear.

   Structure:
   ```html
   <template id="auth-recovery-codes-view">
     <div class="codes-container">
       <h2 class="codes-title">{{ title }}</h2>
       <p class="codes-warning">{{ warning }}</p>
       <ol class="codes-list">
         <!-- Recovery codes are rendered dynamically in client() -->
       </ol>
       <div class="codes-actions">
         <ui-button ref="download" label="{{ downloadLabel }}" variant="secondary"></ui-button>
         <ui-button ref="copy" label="{{ copyLabel }}" variant="secondary"></ui-button>
       </div>
       <div class="codes-confirm">
         <p class="codes-prompt">{{ prompt }}</p>
         <auth-form-field
           ref="confirmInput"
           name="confirm"
           label="{{ confirmLabel }}"
           autocomplete="off"
           required
         ></auth-form-field>
       </div>
       <ui-button
         ref="continueBtn"
         label="{{ continueLabel }}"
         variant="primary"
         disabled="{{ notConfirmed }}"
       ></ui-button>
     </div>
   </template>
   ```

   The codes are stored in a component-local variable in `client()`, never in `state`, never in `store`, never in SQLite, never in secureStorage. After the page redirects to `app.html`, they are gone from memory.

   Download: create a `Blob` with the codes as plain text, generate a `blob:` URL, trigger an `<a download>` click, revoke the URL.

   Copy: `navigator.clipboard.writeText(codes.join('\n'))`. If clipboard API unavailable, show a toast "Copy unavailable — download the file instead."

   Confirmation: `refs('confirmInput').value` compared to `codes[2]` (zero-indexed) after trim and case-insensitive. On match, enable the continue button.

8. **ALTCHA and registration rate limits** — if the server returns `429` on registration, show "Too many attempts. Try again in X minutes." The ALTCHA widget should refresh (new challenge) in case the previous solution was consumed.

9. **Missing fields error** — the form's submit button validates all fields are present. Missing fields show inline errors on the corresponding `auth-form-field`.

10. **i18n keys:**
    - `auth_register_title` — "Create your account"
    - `auth_register_subtitle` — "Join Atoll Chat"
    - `auth_register_invite_label` — "Invite code"
    - `auth_register_username_label` — "Username"
    - `auth_register_display_name_label` — "Display name"
    - `auth_register_password_label` — "Password"
    - `auth_register_submit` — "Create account"
    - `auth_register_altcha_checking` — "Verifying..."
    - `auth_register_altcha_ready` — "I'm not a robot"
    - `auth_register_altcha_solved` — "Verified"
    - `auth_register_altcha_error` — "Verification failed. Try again."
    - `auth_register_altcha_retry` — "Retry"
    - `auth_recovery_codes_title` — "Save your recovery codes"
    - `auth_recovery_codes_warning` — "These codes are shown only once. If you lose them and forget your password, you will lose access to your account."
    - `auth_recovery_codes_download` — "Download codes"
    - `auth_recovery_codes_copy` — "Copy codes"
    - `auth_recovery_codes_prompt` — "Type the third code to confirm you have saved them"
    - `auth_recovery_codes_confirm_label` — "Third code"
    - `auth_recovery_codes_continue` — "Continue to app"
    - `auth_recovery_codes_error_wrong` — "Code does not match. Check your download."
    - `auth_recovery_codes_copy_unavailable` — "Copy unavailable. Use download."

11. **Password minimum** — no complexity requirements client-side. Server enforces. If server rejects with a specific error code, map to a user-friendly message.

12. **Form validation timing** — validate on submit, not on blur. Password managers often pre-fill fields and blur them immediately; validating on blur would show errors before the user has done anything.

**Constraints:**

- Do not implement generated username mode. That's V2-20.
- Do not validate username complexity client-side. Server enforces.
- Do not cache recovery codes anywhere. They exist in `client()`'s scope only.
- Do not proceed past recovery codes without explicit confirmation.
- Do not reload the page during registration (would lose the ALTCHA solution).
- Do not use `document.write` for the download — use Blob + `URL.createObjectURL`.

**Acceptance criteria:**

1. Visiting `?view=register` shows the registration form.
2. ALTCHA widget loads a challenge, computes the solution on user click, shows "Verified."
3. Submitting with all valid fields creates the account and shows recovery codes.
4. Submitting with missing fields shows inline errors.
5. Submitting with an invalid invite code shows a server error ("Invalid invite code").
6. Submitting without ALTCHA solved shows "Please complete the verification."
7. Recovery codes are shown, downloadable, copyable.
8. Continue button is disabled until the third code is typed correctly.
9. Wrong third code shows an error.
10. After confirmation, redirect to `/app.html`.
11. All strings localized.
12. Passes `@axe-core/playwright`.
13. Screenshots at mobile, tablet, desktop in light and dark mode.

**Verification steps:**

```bash
pnpm test:batch auth-gate --grep "register"
# Playwright:
#   - load ?view=register
#   - solve ALTCHA
#   - submit valid form
#   - assert recovery codes visible
#   - download, copy, confirm third code
#   - assert redirect
```

**Out of scope:**

- Generated username mode (V2-20)
- Recovery code regeneration (post-registration; add in settings task later)
- Password strength meter (server enforces, no client meter)
- Device linking during registration (deferred; happens post-login)

**Notes for future readers:**

The recovery codes screen is the single most important screen in the registration flow. If the user closes the tab before saving their codes, the codes are lost. The account still works (they can log in with their password), but they cannot recover if they forget the password. The warning text and the confirmation requirement exist because this is the only moment the user will see these codes.

The three-step confirmation (download, type code, click continue) is deliberate friction. It's the only way to ensure the user has actually saved the codes rather than just dismissing the screen. Attempts to streamline this fail the user's actual need.

ALTCHA is not a CAPTCHA — it's a proof-of-work. The client solves a computational challenge (finding a nonce that produces a hash with `cost` leading zeros). This takes ~500ms on modern hardware, proving the client is a real browser rather than a bot farm. The server verifies the solution is correct without needing to track sessions or distribute images.

The `encrypted_display` field is encrypted with `display_name_key`, which is derived from the OPRF token. This means the server never sees the plaintext display name. Only the user themselves can decrypt it (and only on login when they have the password to derive the OPRF token).

---

### V2-48c Recovery view

**Size:** S
**Spec reference:** Client Spec §16.4 (Recovery view)

**Deliverables:**

```
packages/app/
├── src/
│   └── components/
│       └── auth/
│           └── auth-recover-view.html
```

**Requirements:**

1. **Recovery form** — required fields:
   - Username
   - Recovery code (one of the user's codes)
   - New password
   - New password confirmation
   - Submit button

   ```html
   <template id="auth-recover-view">
     <form ref="form" class="recover-form">
       <h2 class="recover-title">{{ title }}</h2>
       <p class="recover-subtitle">{{ subtitle }}</p>

       <auth-form-field
         name="username"
         label="{{ usernameLabel }}"
         autocomplete="username"
         required
       ></auth-form-field>

       <auth-form-field
         name="recovery_code"
         label="{{ codeLabel }}"
         autocomplete="off"
         required
       ></auth-form-field>

       <auth-form-field
         name="password"
         type="password"
         label="{{ newPasswordLabel }}"
         autocomplete="new-password"
         required
       ></auth-form-field>

       <auth-form-field
         name="password_confirm"
         type="password"
         label="{{ confirmPasswordLabel }}"
         autocomplete="new-password"
         required
       ></auth-form-field>

       <div class="recover-error" hidden="{{ noError }}">
         {{ errorMessage }}
       </div>

       <ui-button
         ref="submit"
         type="submit"
         label="{{ submitLabel }}"
         variant="primary"
         loading="{{ submitting }}"
       ></ui-button>

       <p class="recover-signin">
         {{ signinPrompt }}
         <a href="?view=login" class="recover-link">{{ signinLink }}</a>
       </p>
     </form>
   </template>
   ```

2. **Recovery flow** in `client()`:
   1. Read all fields from refs.
   2. Validate passwords match. If not, show error and return.
   3. Set `state.submitting = true`.
   4. Call `auth.recover({ recoveryCode, username, newPassword })`.
   5. On success: `authGate.redirectToApp()`.
   6. On failure: map error to user message, `state.submitting = false`.

3. **Error mapping:**
   - `404` — "Invalid username or recovery code." (server returns 404 for both, to avoid username enumeration)
   - `400` — "Recovery session expired. Please try again."
   - `429` — "Too many attempts. Try again in X minutes."
   - Network — "Could not reach the server. Check your connection."
   - Unknown — "Something went wrong. Try again."

4. **Password confirmation** — client-side check only. If passwords don't match, show "Passwords do not match" and return before calling the server. This avoids wasting a server round-trip on a common error.

5. **Session revocation warning** — recovery revokes all existing sessions. Show a notice: "Recovering your account will log you out of all other devices." Display this in the form below the submit button.

6. **i18n keys:**
   - `auth_recover_title` — "Recover your account"
   - `auth_recover_subtitle` — "Enter your username and one of your recovery codes"
   - `auth_recover_username_label` — "Username"
   - `auth_recover_code_label` — "Recovery code"
   - `auth_recover_new_password_label` — "New password"
   - `auth_recover_confirm_password_label` — "Confirm new password"
   - `auth_recover_submit` — "Recover account"
   - `auth_recover_signin_prompt` — "Remembered your password?"
   - `auth_recover_signin_link` — "Sign in"
   - `auth_recover_error_invalid` — "Invalid username or recovery code"
   - `auth_recover_error_expired` — "Recovery session expired. Please try again."
   - `auth_recover_error_rate_limit` — "Too many attempts. Try again in {minutes} minutes."
   - `auth_recover_error_password_mismatch` — "Passwords do not match"
   - `auth_recover_warning_revokes_sessions` — "Recovering your account will log you out of all other devices."

7. **Rate limit handling** — recovery attempts have their own rate limit (`RATE_RECOVER_START_PER_MIN`, `RATE_RECOVER_START_PER_HOUR` on the server). The client shows a countdown on `429`.

8. **Success feedback** — after successful recovery, no intermediate screen. Redirect straight to `/app.html`. The user is now logged in on this device with their new password.

**Constraints:**

- Do not validate the recovery code format client-side. Server enforces.
- Do not check username existence before recovery. Server returns 404 for both invalid username and invalid code (deliberate enumeration prevention).
- Do not allow proceeding without matching passwords.

**Acceptance criteria:**

1. Visiting `?view=recover` shows the recovery form.
2. Submitting with mismatched passwords shows inline error.
3. Submitting with invalid code shows "Invalid username or recovery code."
4. Submitting with valid code and new password recovers the account and redirects to `/app.html`.
5. Rate limit countdown displays on `429`.
6. Other device sessions are revoked (verifiable via a second browser context being logged out after recovery).
7. Passes `@axe-core/playwright`.
8. Screenshots at mobile, tablet, desktop in light and dark mode.

**Verification steps:**

```bash
pnpm test:batch auth-gate --grep "recovery"
# Playwright:
#   - load ?view=recover
#   - submit invalid code → assert error
#   - submit valid code + new password → assert redirect
#   - second context is logged out
```

**Out of scope:**

- Recovery code regeneration (post-login, in settings)
- Multi-factor recovery
- Account deletion after failed recovery

**Notes for future readers:**

The 404-for-everything behavior on recovery is deliberate. If the server returned 200 for valid username + invalid code vs. 404 for invalid username, an attacker could enumerate usernames. By returning 404 for both, the server prevents enumeration. The client shows the same error message regardless ("Invalid username or recovery code") for the same reason.

Password confirmation is client-side only. If the passwords match, the client sends one password. If they don't, the client doesn't send anything. This saves a server round-trip on a common user error.

The warning about session revocation is important because the user might be recovering their account because they think someone else has access. Recovering revokes all sessions — including any the user has on other devices. This is the correct security behavior but should be transparent to the user.

The recovery flow uses the same OPRF blind → token → lookup_token pattern as login. The difference is that recovery also needs an OPAQUE registration record (setting a new password). The auth plugin handles the full protocol; the component just provides the inputs.

---

## 6. Phase acceptance criteria

The phase is complete when:

1. All three tasks have merged and passed their individual acceptance criteria.
2. `client-verification.md` has a Phase E section documenting:
   - Auth gate page URL (`/index.html`)
   - The plugin set loaded on the auth gate
   - The ALTCHA dependency version
   - The three-view structure
3. End-to-end test passes:
   - Fresh browser, no session
   - Visit `/` → login view renders
   - Click "Create account" → register view
   - Complete registration (invite code, ALTCHA, username, display name, password)
   - Download and confirm recovery codes
   - Redirect to `/app.html`
   - Close browser
   - Reopen → session persists, redirect to `/app.html` (no login needed)
4. Error scenarios tested:
   - Invalid login credentials → error shown
   - Rate limit on login → countdown shown
   - Invalid recovery code → 404-equivalent error
   - Mismatched passwords on recovery → inline error
   - ALTCHA failure → retry option shown
5. `pnpm test:batch auth-gate` passes.
6. `pnpm --filter @atoll/app build` succeeds for all six platforms.
7. Playwright screenshots of all three views in both themes at all three viewports are saved.
8. `@axe-core/playwright` passes on all three views.

---

## 7. What this unlocks

- **A user can actually use the app** — before Phase E, there's no way to authenticate. After Phase E, login, register, and recovery all work end-to-end.
- **Phase F (Chat core)** can proceed with full confidence that the user will be authenticated when they land on `app.html`. The `auth.boot()` call in the app shell will find the session token.
- **All subsequent phases** assume an authenticated user. The auth gate is the entry point that Phase F and beyond take for granted.

---

## 8. Deferred from this phase

- **Generated username mode** — V2-20 (Phase F). Adds a second mode to `auth-register-view` with theme picker, candidate selection, and mandatory save screen.
- **Biometric unlock button** — the button appears only when V2-51 ships (Phase P). The check is already present in V2-48a; the button is hidden until the biometric plugin reports availability.
- **Device linking** — V2-133 (Phase P). Allows new devices to join an existing account without re-registering.
- **Auth edge cases** — V2-134 (Phase P). Session expiry, `session.revoked` handling, `account.disabled`/`deleted` handling, recovery-triggered session revocation. These apply to the app shell, not the auth gate.
- **Deep link auth flow** — V2-02d already handles queuing deep links until after auth. No additional auth gate task needed.
- **Password change UI** — deferred to settings tasks (Phase L). The server endpoint exists; the UI is in Settings → Account.
- **Recovery code regeneration** — deferred to settings tasks. The registration screen shows codes once; regeneration is available from Settings if the user is authenticated.

---

**End of Phase E.**

---

## Ready for Phase F?

Say "yes" and I'll write `06-phase-f-chat-core.md`. This is the largest phase: messenger shell, conversation list, message thread, composer, commands, local messages, list-page-control, room creation and members (split into multiple sub-tasks), room settings, room ordering, nicknames, username generation mode, and Kiko-lite local message rendering. Roughly 15-18 tasks across 4-5 waves.

## User

Yes.

## DeepSeek

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: V2-33…35 auth flows; derived identity key; token retention.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- Level 2 plugins at canonical positions 15–23 are implemented: sync, preferences, chat, socket,
  command, crypto, outbox, transcription, speech — all with two-phase context resolvers.
- Auth gate pages are wired to the shared §4.1 components: sign-in (`/`), register, generated-username
  save, recovery-code display, recovery, and account states; `app.html` hosts the messenger shell.
- `preferences` rejects `_`-prefixed keys; `socket.trigger()` applies the `client-` prefix; `outbox`
  sets `sendState: 'queued'`; `auth` derives the identity key via HKDF info `identity-ed25519-v1`.
- Not yet implemented in this increment: full OPAQUE register/login/recover protocol, capabilities
  parsing beyond a cached fetch, `register_finish` session/recovery handling, and read-state posting.
  Those remain gated by Phase A's open plugin/webview verifications.

### Route naming correction

App pages use semantic routes (`/`, `/register/`, `/username-save/`, `/recovery-codes/`, `/recover/`,
`/account/`, `/app/`). Design-handover section numbers remain screenshot identifiers in
`packages/design/` only. Cross-page links are component attributes with app-route defaults, so the
design instance overrides them without affecting production URLs. In-app navigation uses the Level 1
router plugin; deeper screens will render through its outlet in Phase F rather than becoming new URLs.
