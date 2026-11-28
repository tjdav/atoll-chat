# Phase Q — Build Pipelines

**File:** `spec/phases/17-phase-q-build-pipelines.md`
**Tasks:** 6
**Purpose:** Build the automation that produces shippable artifacts. Every platform gets a CI/CD pipeline that compiles, signs, and deploys without manual intervention. When Phase Q closes, a git tag produces signed iOS, Android, macOS, Windows, Linux, and web artifacts, ready for beta distribution or public release.
**Dependencies:** Phase P merged. All features functional on all six platforms. Codesigning certificates acquired (Windows cert was the long-lead item from Phase G).

**Scope note:** This phase is infrastructure, not application code. The complexity is in signing, secrets management, and cross-platform CI. A bug in the build pipeline blocks every release; a well-built pipeline makes every release a single `git tag` command.

---

## 1. Phase outcome

When Phase Q is done:

1. **Web deployment** — pushing to `main` builds the app, runs all tests, and deploys to a CDN with correct CSP headers. Pull requests get preview deployments.
2. **iOS builds** — a git tag triggers Xcode build, signing, and upload to TestFlight. Testers get a notification. The App Store listing is ready for submission.
3. **Android builds** — a git tag triggers Gradle build, signing, and upload to Play Console internal testing track. Testers are notified.
4. **macOS builds** — a git tag triggers Tauri build, codesigning, notarization, and a DMG artifact uploaded to GitHub Releases.
5. **Windows builds** — a git tag triggers Tauri build with EV certificate signing and an MSI/EXE artifact uploaded to GitHub Releases.
6. **Linux builds** — a git tag triggers Tauri build with a `.deb` and `.AppImage` uploaded to GitHub Releases.
7. **CI/CD orchestrator** — a single `make release VERSION=x.y.z` produces all six artifacts, runs all test suites, and creates a GitHub Release with notes.
8. **Release playbook** — documented process for cutting a release, rolling back, hotfixing, and rotating signing certificates.

Every release is reproducible, auditable, and takes under 60 minutes from tag to artifacts on all platforms.

---

## 2. Prerequisites

From Phase G:

- **V2-55** — Capacitor project (iOS + Android directories)
- **V2-56** — Tauri project (`src-tauri/` directory)
- **V2-00e** — Native test infrastructure (CI runners provisioned)

From Phase P:

- All native integrations work (biometric, deep links, push, etc.)
- All features functional on every platform

From external:

**Required signing materials:**

| Asset | Cost | Status from Phase G |
|---|---|---|
| Apple Developer Program membership | $99/year | Active |
| iOS App ID + provisioning profile | Included | Configured |
| iOS distribution certificate (.p12) | Included | Exported, in secret store |
| APNs key (.p8) | Included | Exported, in secret store |
| Apple Team ID | — | Known |
| **macOS Developer ID Application cert** | Included | Exported, in secret store |
| **macOS notarization credentials** | Included | Apple ID + app-specific password |
| Google Play Developer account | $25 once | Active |
| **Android signing keystore (.jks)** | — | Generated, in secret store |
| Android keystore password | — | In secret store |
| **Windows EV codesigning cert** | $100–500/year | Acquired (1-2 week lead from Phase G) |
| Windows certificate password | — | In secret store |
| **Linux GPG signing key** | Free | Generated, in secret store |

**Required CI/CD infrastructure:**

| Service | Purpose | Cost |
|---|---|---|
| GitHub Actions | Primary CI/CD runner | ~$0.008–0.08/min by runner type |
| macOS runners | iOS + macOS builds | ~$0.08/min |
| Windows runners | Windows builds | ~$0.016/min |
| Ubuntu runners | Android, Linux, web builds | Free (public repos) or ~$0.008/min |
| CDN provider (Cloudflare, Fastly, or similar) | Web hosting | Free tier or ~$20/month |
| Secrets manager (GitHub Secrets, 1Password, or Vault) | Signing credentials | Free or paid depending on choice |
| TestFlight / Play Console accounts | Beta distribution | Included with developer accounts |

**Estimated monthly cost:** ~$50–100 in CI minutes (nightly native tests + release builds) + CDN hosting + any secrets manager subscription.

**Required accounts access:**

- GitHub organization admin (to configure workflows and secrets)
- Apple Developer portal (to manage certificates, provisioning)
- Google Play Console (to manage tracks, keys)
- Windows certificate authority portal (to renew if expiring)
- CDN provider dashboard

---

## 3. Wave structure

**Wave 1** — Web deployment (earliest, cheapest, unblocks preview deployments):

- V2-60 Web deploy pipeline — S

**Wave 2** — Native build pipelines (3 tasks, parallel, independent):

- V2-57 iOS build pipeline — L
- V2-58 Android build pipeline — L
- V2-59 Tauri build pipeline (macOS + Windows + Linux) — L

**Wave 3** — CI/CD orchestration (1 task, depends on all above):

- V2-61 CI/CD orchestrator — M

**Wave 4** — Documentation (1 task):

- V2-203 Release playbook — S

---

## 4. Wave 1 — Web deployment

---

### V2-60 Web deploy pipeline

**Size:** S
**Spec reference:** Client Spec §19 (Deployment), §8.1 (CSP)

**Deliverables:**

```
.github/
├── workflows/
│   ├── deploy-web.yml                   (main branch deploy)
│   └── preview-web.yml                  (PR preview deploy)
└── scripts/
    └── build-web.sh                     (shared build script for both)
```

**Requirements:**

1. **Build script** (`scripts/build-web.sh`):

   ```bash
   #!/bin/bash
   set -euo pipefail

   cd packages/app

   # Install dependencies
   pnpm install --frozen-lockfile

   # Type check
   pnpm typecheck

   # Lint
   pnpm lint

   # Build
   pnpm build

   # Run web test batch
   pnpm test:batch smoke
   pnpm test:batch foundation

   # Run accessibility audit (must pass)
   pnpm test:batch accessibility

   # Verify CSP headers are present in build output
   if ! grep -q "Content-Security-Policy" dist/_headers; then
     echo "CSP headers missing from build output"
     exit 1
   fi

   # Verify service worker is present
   if [ ! -f dist/service-worker.js ]; then
     echo "Service worker missing from build output"
     exit 1
   fi

   echo "Build succeeded"
   ```

2. **Deploy workflow** (`.github/workflows/deploy-web.yml`):

   ```yaml
   name: Deploy Web

   on:
     push:
       branches: [main]
       paths:
         - 'packages/app/**'
         - '.github/workflows/deploy-web.yml'

   jobs:
     build-and-deploy:
       runs-on: ubuntu-latest
       timeout-minutes: 30
       steps:
         - uses: actions/checkout@v4

         - uses: pnpm/action-setup@v4
           with:
             version: 10.30.3

         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - run: pnpm install --frozen-lockfile

         - name: Build
           run: ./scripts/build-web.sh

         - name: Deploy to CDN
           uses: cloudflare/wrangler-action@v3
           with:
             apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
             accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
             command: pages deploy packages/app/dist --project-name=atoll-chat
           env:
             CF_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

         - name: Notify team
           if: always()
           uses: 8398a7/action-slack@v3
           with:
             status: ${{ job.status }}
             webhook_url: ${{ secrets.SLACK_WEBHOOK_URL }}
   ```

3. **Preview deployment** (`.github/workflows/preview-web.yml`):

   ```yaml
   name: Preview Deploy

   on:
     pull_request:
       branches: [main]

   jobs:
     preview:
       runs-on: ubuntu-latest
       permissions:
         contents: read
         pull-requests: write
       steps:
         - uses: actions/checkout@v4
         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }
         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - run: ./scripts/build-web.sh

         - name: Deploy preview
           id: deploy
           uses: cloudflare/wrangler-action@v3
           with:
             apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
             accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
             command: pages deploy packages/app/dist --project-name=atoll-chat --branch=pr-${{ github.event.pull_request.number }}

         - name: Comment preview URL
           uses: marocchino/sticky-pull-request-comment@v2
           with:
             message: |
               Preview deployment: ${{ steps.deploy.outputs.deployment-url }}
               Commit: ${{ github.sha }}
   ```

4. **CDN configuration** — the deployed `dist/` must include:

   **`_headers` file** (Cloudflare Pages format):
   ```
   /*
     Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://chat.atoll.example wss://chat.atoll.example; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
     Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
     X-Content-Type-Options: nosniff
     X-Frame-Options: DENY
     Referrer-Policy: strict-origin-when-cross-origin
     Permissions-Policy: camera=(self), microphone=(self), geolocation=(), payment=()

   /assets/*
     Cache-Control: public, max-age=31536000, immutable

   /service-worker.js
     Cache-Control: no-cache

   /.well-known/*
     Content-Type: application/json
     Cache-Control: public, max-age=3600
   ```

   **`_redirects` file** (SPA fallback):
   ```
   /app/*  /app.html  200
   ```

   **Note:** the CSP `style-src` needs `'unsafe-inline'` because Coralite's scoped styles emit into `<head>` as inline styles. If this changes, tighten the CSP.

   The `_headers` and `_redirects` files must be in `packages/app/public/` so they end up in `dist/` after build.

5. **Domain configuration** — CDN project mapped to `chat.atoll.example`:
   - DNS CNAME to CDN
   - CDN handles TLS termination (auto-provisioned certificate)
   - HSTS enabled
   - `.well-known/apple-app-site-association` and `.well-known/assetlinks.json` served with `application/json` content type

6. **Rollback procedure** — Cloudflare Pages keeps previous deployments. If a bad deploy goes out:
   ```bash
   # Via CLI
   wrangler pages deployment list --project-name=atoll-chat
   wrangler pages deployment rollback --project-name=atoll-chat <deployment-id>
   ```

   Or via Cloudflare dashboard (one click).

7. **Health check after deploy** — the workflow waits 60 seconds and pings `/health`:

   ```yaml
   - name: Health check
     run: |
       sleep 60
       curl -f -s https://chat.atoll.example/health || exit 1
   ```

   If the health check fails, the workflow fails (alerting the team).

8. **Cache invalidation** — Cloudflare Pages auto-invalidates on deploy. Static assets use content-hashed filenames (`app.abc123.js`), so `Cache-Control: immutable` is safe. `index.html` and `app.html` are not cached.

9. **Environment variables** — build-time env vars are set in GitHub Secrets:
   - `API_BASE_URL` — API server URL
   - `SOCKUDO_URL` — WebSocket URL
   - `VAPID_PUBLIC_KEY` — Web Push VAPID key

   These are injected into the build via `coralite.config.js` reading `process.env.*`.

**Constraints:**

- Do not deploy from local machines. All deploys go through CI.
- Do not skip the accessibility audit. If it fails, the deploy is blocked.
- Do not skip the CSP verification. A build without CSP headers is not shippable.
- Do not use `latest` tags for actions. Pin to specific versions for reproducibility.
- Do not commit secrets. Everything is in GitHub Secrets.

**Acceptance criteria:**

1. Push to `main` triggers build and deploy within 10 minutes.
2. PR previews deploy to unique URLs.
3. Preview URL is commented on the PR.
4. Health check passes after deploy.
5. CSP headers present on all responses.
6. `.well-known/` files served with correct MIME type.
7. Assets cached with immutable headers.
8. `index.html` and `app.html` not cached.
9. Failed builds block the deploy.
10. Rollback procedure documented.

**Verification steps:**

```bash
# Push a test commit to main (or merge a PR)
# Watch workflow in GitHub Actions
# Verify:
#   - Build succeeds
#   - Tests pass
#   - Deploy completes
#   - Health check passes

# Test CSP
curl -I https://chat.atoll.example/app.html | grep "Content-Security-Policy"

# Test cache headers
curl -I https://chat.atoll.example/assets/main.abc123.js | grep "Cache-Control"

# Test well-known
curl -I https://chat.atoll.example/.well-known/apple-app-site-association | grep "Content-Type"
```

**Out of scope:**

- Multi-region CDN configuration (Cloudflare handles globally by default)
- Custom edge workers (v1.1)
- A/B testing infrastructure (v1.1)
- Analytics integration (privacy-first policy; not in v1)

**Notes for future readers:**

Web deployment is the simplest of the four platform pipelines. The app is a static SPA after build — no server-side rendering, no per-request work. Deploying is just uploading `dist/` to a CDN.

Cloudflare Pages is chosen for its free tier (unlimited bandwidth, 500 builds/month), built-in preview deployments (one per branch), automatic HTTPS, and Git integration. Alternatives: Vercel, Netlify, GitHub Pages. All work; Cloudflare's preview model is the cleanest.

The `_headers` and `_redirects` files are Cloudflare-specific. Other CDNs have equivalents (Vercel's `vercel.json`, Netlify's `_headers`/`_redirects` similar format). If the team migrates, these files change.

The CSP is strict. `script-src 'self' 'wasm-unsafe-eval'` allows the app's own JS and WASM (CoreCrypto, SQLite, ONNX Runtime). No third-party scripts, no `unsafe-eval`. If a future feature needs an exception (analytics, payment), it must be added deliberately with security review.

`style-src 'unsafe-inline'` is present because Coralite emits scoped styles inline. This is a known tradeoff — inline styles are less ideal than external stylesheets, but they're necessary for the component system. The `unsafe-inline` is scoped to style, not script, so XSS risk is limited to CSS-based attacks (rare).

The `.well-known/` files must be served with `application/json` MIME type. Browsers and OSes verify this strictly — a wrong content type breaks Universal Links and App Links. Cloudflare Pages serves `.json` files with the correct MIME by default, but `.well-known` files without extension need the explicit `_headers` rule.

The health check after deploy catches the case where the build succeeds but the deploy fails or the CDN returns errors. Without it, a broken deploy could go unnoticed until users report it.

Rollback is critical. If a deploy introduces a regression, the team needs a one-command path to the previous version. Cloudflare Pages provides this; the playbook documents it.

---

## 5. Wave 2 — Native build pipelines

---

### V2-57 iOS build pipeline

**Size:** L
**Spec reference:** Client Spec §19.1 (Capacitor — iOS)

**Deliverables:**

```
.github/
└── workflows/
    └── build-ios.yml                    (git tag trigger → TestFlight)

ios/
├── App/
│   ├── App.xcodeproj/                   (workspace, scheme config)
│   └── App/
│       └── ExportOptions.plist          (App Store export config)
└── fastlane/
    ├── Fastfile                         (build + upload automation)
    ├── Appfile                          (app identifier, team ID)
    └── Matchfile                        (certificate sync — optional)
```

**Requirements:**

1. **Fastlane setup** — use Fastlane for iOS build automation. It's the standard tool; alternatives (raw `xcodebuild` scripts) are more fragile.

   **`ios/fastlane/Fastfile`:**
   ```ruby
   default_platform(:ios)

   platform :ios do
     desc "Build and upload to TestFlight"
     lane :beta do
       # Increment build number based on git commits
       increment_build_number(
         build_number: ENV['BUILD_NUMBER'] || Time.now.strftime("%Y%m%d%H%M")
       )

       # Update version from git tag
       version = ENV['VERSION']
       increment_version_number(version_number: version)

       # Sync signing certificates
       match(
         type: "appstore",
         readonly: true,
         git_url: ENV['MATCH_GIT_URL'],
         app_identifier: "chat.atoll.client"
       )

       # Build
       build_app(
         workspace: "App.xcworkspace",
         scheme: "App",
         configuration: "Release",
         export_method: "app-store",
         output_directory: "./build",
         include_bitcode: false
       )

       # Upload to TestFlight
       upload_to_testflight(
         skip_waiting_for_build_processing: true,
         changelog: ENV['CHANGELOG'] || "Automated build #{ENV['BUILD_NUMBER']}"
       )
     end

     desc "Build for simulator only (CI testing)"
     lane :simulator_build do
       build_app(
         workspace: "App.xcworkspace",
         scheme: "App",
         configuration: "Debug",
         sdk: "iphonesimulator",
         output_directory: "./build"
       )
     end
   end
   ```

2. **`ios/fastlane/Appfile`:**
   ```ruby
   app_identifier "chat.atoll.client"
   apple_id ENV['APPLE_ID']
   team_id ENV['APPLE_TEAM_ID']
   ```

3. **`ios/App/App/ExportOptions.plist`** — App Store export config:
   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>method</key>
     <string>app-store</string>
     <key>teamID</key>
     <string>TEAM_ID_PLACEHOLDER</string>
     <key>uploadBitcode</key>
     <false/>
     <key>uploadSymbols</key>
     <true/>
     <key>signingStyle</key>
     <string>manual</string>
     <key>provisioningProfiles</key>
     <dict>
       <key>chat.atoll.client</key>
       <string>Atoll Chat App Store</string>
     </dict>
   </dict>
   </plist>
   ```

4. **Build workflow** (`.github/workflows/build-ios.yml`):

   ```yaml
   name: Build iOS

   on:
     push:
       tags:
         - 'v*.*.*'
     workflow_dispatch:
       inputs:
         version:
           description: 'Version to build (e.g., 1.0.0)'
           required: true

   jobs:
     build:
       runs-on: macos-14
       timeout-minutes: 60

       steps:
         - uses: actions/checkout@v4

         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }

         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - name: Install dependencies
           run: pnpm install --frozen-lockfile

         - name: Build web bundle
           run: pnpm --filter @atoll/app build

         - name: Sync to iOS
           run: npx cap sync ios

         - name: Setup Ruby
           uses: ruby/setup-ruby@v1
           with:
             ruby-version: '3.3'
             bundler-cache: true
             working-directory: ios

         - name: Install Fastlane
           run: cd ios && bundle install

         - name: Setup provisioning profiles
           env:
             MATCH_PASSWORD: ${{ secrets.MATCH_PASSWORD }}
             MATCH_GIT_URL: ${{ secrets.MATCH_GIT_URL }}
             APPLE_ID: ${{ secrets.APPLE_ID }}
             APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
             FASTLANE_APPLE_APPLICATION_SPECIFIC_PASSWORD: ${{ secrets.FASTLANE_APPLE_APPLICATION_SPECIFIC_PASSWORD }}
             FASTLANE_SESSION: ${{ secrets.FASTLANE_SESSION }}
           run: |
             cd ios
             bundle exec fastlane beta \
               VERSION=${{ github.ref_name || inputs.version }} \
               BUILD_NUMBER=${{ github.run_number }} \
               CHANGELOG="${{ github.event.head_commit.message }}"

         - name: Upload dSYMs
           if: success()
           uses: actions/upload-artifact@v4
           with:
             name: ios-dsyms-${{ github.ref_name }}
             path: ios/build/App.app.dSYM.zip
             retention-days: 30

         - name: Upload build log
           if: failure()
           uses: actions/upload-artifact@v4
           with:
             name: ios-build-log-${{ github.run_number }}
             path: ios/build/
             retention-days: 7

         - name: Notify team
           if: always()
           uses: 8398a7/action-slack@v3
           with:
             status: ${{ job.status }}
             webhook_url: ${{ secrets.SLACK_WEBHOOK_URL }}
   ```

5. **Signing setup** — one of two approaches:

   **Option A: Fastlane Match** (recommended) — certificates and profiles are stored in a private git repo, encrypted with a shared password. `match` fetches them on CI without manual export. Requires setup (one-time): `fastlane match init` + `fastlane match appstore`.

   **Option B: Manual export** — the `.p12` cert and `.mobileprovision` file are stored in GitHub Secrets as base64-encoded strings. The workflow decodes them, imports to a temporary keychain, and builds. More fragile but no external dependency.

   **Decision for v1:** use Option A (Match). The private git repo for certificates is created during this task. It's more automated and auditable.

6. **TestFlight upload** — the `upload_to_testflight` lane action uploads the IPA to TestFlight. Testers are notified by email automatically (TestFlight's default behavior). The tester group is configured in App Store Connect.

7. **Build number strategy** — `BUILD_NUMBER=${{ github.run_number }}` uses GitHub Actions' incrementing run number. Every CI run gets a unique build number. Version number comes from the git tag (`v1.0.0` → `1.0.0`).

8. **App Store submission** — the TestFlight build is not automatically submitted to the App Store. The team manually submits via App Store Connect after testing. Automated submission is v1.1 (requires more complex review flow handling).

9. **Secrets to configure in GitHub:**

   | Secret | Source |
   |---|---|
   | `MATCH_PASSWORD` | Password for Match repo (generated) |
   | `MATCH_GIT_URL` | URL of certificates repo (private GitHub repo) |
   | `APPLE_ID` | Apple Developer email |
   | `APPLE_TEAM_ID` | Apple Developer Team ID |
   | `FASTLANE_APPLE_APPLICATION_SPECIFIC_PASSWORD` | Generated at appleid.apple.com |
   | `FASTLANE_SESSION` | Session cookie (from `fastlane spaceauth`) — used for 2FA bypass in CI |
   | `SLACK_WEBHOOK_URL` | Slack integration |

   The `FASTLANE_SESSION` is the trickiest. Apple's 2FA requires a session cookie in CI. It expires periodically and must be regenerated. Document this in the playbook (V2-203).

10. **Version bumping** — the tag `v1.0.0` triggers a build with version `1.0.0`. Every commit since the last tag increments the build number.

11. **Failure handling** — if the build fails:
    - The IPA is not uploaded (TestFlight unaffected)
    - The build log is uploaded as an artifact for debugging
    - Slack notification fires
    - The workflow fails (red check on the tag)

12. **Certificate expiration** — iOS distribution certificates expire after 1 year. Fastlane Match handles renewal: `fastlane match appstore --force_for_new_devices`. The playbook documents the renewal process and the calendar reminder.

13. **Testing:**

    - **Simulator build** (faster, no signing): for PR tests, use the `simulator_build` lane
    - **Device build** (full signing): only on tags/releases

    The build workflow triggers on tags only. PR checks use a separate lighter workflow (simulator build, no upload).

**Constraints:**

- Do not commit signing certificates to the repository. Use Match or GitHub Secrets.
- Do not build for device on PRs (slow, wastes signing quota). Use simulator builds for PR tests.
- Do not skip TestFlight upload for release builds. If the build succeeds, upload.
- Do not auto-submit to App Store. That's a manual step after testing.
- Do not reuse build numbers. Every upload must have a unique build number.

**Acceptance criteria:**

1. Pushing a `v*.*.*` tag triggers the build.
2. Build completes in under 60 minutes.
3. Signed IPA uploaded to TestFlight.
4. TestFlight testers receive notification.
5. Build number increments on every build.
6. Version matches the git tag.
7. dSYMs uploaded for crash symbolication.
8. Failures notify the team and upload logs.
9. Match repo works for certificate sync.

**Verification steps:**

```bash
# Push a test tag (use a dev/test tag)
git tag v0.0.1-test
git push origin v0.0.1-test

# Watch workflow in GitHub Actions
# Verify:
#   - Build completes
#   - TestFlight build appears in App Store Connect
#   - Email notification to testers

# Delete test tag
git tag -d v0.0.1-test
git push origin :refs/tags/v0.0.1-test
```

**Out of scope:**

- App Store submission automation (v1.1)
- App Clip builds (v1.1)
- Multiple targets/build flavors (single app in v1)
- Custom TestFlight groups (manual setup in App Store Connect)
- Mac Catalyst / iPad-specific builds (not in scope)

**Notes for future readers:**

The iOS build pipeline is the most complex of the four. Reasons: Apple's 2FA requirement in CI, provisioning profile management, code signing, and TestFlight upload.

Fastlane Match is the industry standard. It stores certificates in a private git repo, encrypted with a shared password. Every CI runner fetches them on demand. No manual `.p12` exports, no secret management for certificates themselves.

The `FASTLANE_SESSION` cookie is the pain point. Apple's 2FA blocks automated uploads without an authenticated session. `fastlane spaceauth` generates a session cookie that lasts ~30 days. When it expires, the build fails with "2FA required". The playbook (V2-203) documents the refresh procedure (run `fastlane spaceauth` locally, update GitHub Secret).

Apple's developer policies:
- Every build uploaded to TestFlight is verified (may take hours to become available)
- Builds can be rejected (rarely, usually only for spam or policy violations)
- TestFlight builds expire after 90 days (can be replaced by newer builds)
- The App Store submission requires manual review (not automated)

The `xcodebuild` output is verbose. The workflow captures it; the artifact is uploaded on failure for debugging. On success, it's discarded to save storage.

For version bumping: `BUILD_NUMBER` uses `${{ github.run_number }}` which auto-increments per workflow run. This is the "technical build number." The user-facing version (`MAJOR.MINOR.PATCH`) comes from the git tag. Both are needed — Apple requires both in Info.plist.

Simulator builds for PRs use the same Fastlane setup but skip signing and upload. This catches compile errors early without the signing infrastructure. Add `.github/workflows/test-ios.yml` (simulator only) triggered on PRs.

The dSYM upload is critical for debugging crashes in production. Without dSYMs, TestFlight crash reports are unsymbolicated — the team sees raw memory addresses instead of function names.

---

### V2-58 Android build pipeline

**Size:** L
**Spec reference:** Client Spec §19.1 (Capacitor — Android)

**Deliverables:**

```
.github/
└── workflows/
    └── build-android.yml                (git tag trigger → Play Console)

android/
├── app/
│   └── build.gradle                     (signing config, versioning)
└── fastlane/
    ├── Fastfile                         (build + upload automation)
    └── Appfile                          (package name)
```

**Requirements:**

1. **Fastlane setup** — same tool, Android configuration.

   **`android/fastlane/Fastfile`:**
   ```ruby
   default_platform(:android)

   platform :android do
     desc "Build and upload to Play Console internal testing"
     lane :beta do
       # Build AAB (Android App Bundle, required for Play Store)
       gradle(
         task: "bundle",
         build_type: "Release",
         flavor: "production",
         properties: {
           "android.injected.version.code" => ENV['BUILD_NUMBER'].to_i,
           "android.injected.version.name" => ENV['VERSION']
         }
       )

       # Upload to Play Console
       upload_to_play_store(
         track: "internal",
         aab: "app/build/outputs/bundle/productionRelease/app-production-release.aab",
         json_key: ENV['PLAY_STORE_JSON_KEY_PATH'],
         skip_upload_metadata: true,
         skip_upload_images: true,
         skip_upload_screenshots: true
       )
     end
   end
   ```

2. **`android/fastlane/Appfile`:**
   ```ruby
   package_name "chat.atoll.client"
   json_key_file ENV['PLAY_STORE_JSON_KEY_PATH']
   ```

3. **`android/app/build.gradle`** — signing config:

   ```gradle
   android {
     defaultConfig {
       applicationId "chat.atoll.client"
       minSdkVersion 24
       targetSdkVersion 34
       versionCode project.hasProperty('versionCode') ? project.versionCode : 1
       versionName project.hasProperty('versionName') ? project.versionName : "1.0.0"
     }

     signingConfigs {
       release {
         storeFile file(System.getenv("ANDROID_KEYSTORE_PATH") ?: "keystore/release.keystore")
         storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
         keyAlias System.getenv("ANDROID_KEY_ALIAS")
         keyPassword System.getenv("ANDROID_KEY_PASSWORD")
       }
     }

     buildTypes {
       release {
         signingConfig signingConfigs.release
         minifyEnabled true
         proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
       }
       debug {
         applicationIdSuffix ".debug"
         versionNameSuffix "-debug"
       }
     }

     flavorDimensions "environment"
     productFlavors {
       production {
         dimension "environment"
       }
       staging {
         dimension "environment"
         applicationIdSuffix ".staging"
       }
     }
   }
   ```

4. **Build workflow** (`.github/workflows/build-android.yml`):

   ```yaml
   name: Build Android

   on:
     push:
       tags:
         - 'v*.*.*'
     workflow_dispatch:
       inputs:
         version:
           description: 'Version to build'
           required: true

   jobs:
     build:
       runs-on: ubuntu-latest
       timeout-minutes: 45

       steps:
         - uses: actions/checkout@v4

         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }

         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - uses: actions/setup-java@v4
           with:
             distribution: 'temurin'
             java-version: '17'

         - name: Install dependencies
           run: pnpm install --frozen-lockfile

         - name: Build web bundle
           run: pnpm --filter @atoll/app build

         - name: Sync to Android
           run: npx cap sync android

         - name: Decode keystore
           env:
             ANDROID_KEYSTORE_BASE64: ${{ secrets.ANDROID_KEYSTORE_BASE64 }}
           run: |
             echo "$ANDROID_KEYSTORE_BASE64" | base64 -d > /tmp/release.keystore
             export ANDROID_KEYSTORE_PATH=/tmp/release.keystore

         - name: Decode Play Store service account
           env:
             PLAY_STORE_JSON_BASE64: ${{ secrets.PLAY_STORE_JSON_BASE64 }}
           run: |
             echo "$PLAY_STORE_JSON_BASE64" | base64 -d > /tmp/play-store-key.json
             export PLAY_STORE_JSON_KEY_PATH=/tmp/play-store-key.json

         - name: Setup Ruby
           uses: ruby/setup-ruby@v1
           with:
             ruby-version: '3.3'
             bundler-cache: true
             working-directory: android

         - name: Install Fastlane
           run: cd android && bundle install

         - name: Build and upload
           env:
             ANDROID_KEYSTORE_PATH: /tmp/release.keystore
             ANDROID_KEYSTORE_PASSWORD: ${{ secrets.ANDROID_KEYSTORE_PASSWORD }}
             ANDROID_KEY_ALIAS: ${{ secrets.ANDROID_KEY_ALIAS }}
             ANDROID_KEY_PASSWORD: ${{ secrets.ANDROID_KEY_PASSWORD }}
             PLAY_STORE_JSON_KEY_PATH: /tmp/play-store-key.json
           run: |
             cd android
             bundle exec fastlane beta \
               VERSION=${{ github.ref_name || inputs.version }} \
               BUILD_NUMBER=${{ github.run_number }}

         - name: Upload AAB artifact
           uses: actions/upload-artifact@v4
           with:
             name: android-aab-${{ github.ref_name }}
             path: android/app/build/outputs/bundle/productionRelease/*.aab
             retention-days: 30

         - name: Upload mapping file (ProGuard)
           uses: actions/upload-artifact@v4
           with:
             name: android-mapping-${{ github.ref_name }}
             path: android/app/build/outputs/mapping/productionRelease/mapping.txt
             retention-days: 30

         - name: Notify team
           if: always()
           uses: 8398a7/action-slack@v3
           with:
             status: ${{ job.status }}
             webhook_url: ${{ secrets.SLACK_WEBHOOK_URL }}
   ```

5. **Keystore management** — the release keystore (`.jks` file) is sensitive. Options:

   **Option A: Base64 in GitHub Secrets** — the `.jks` file is base64-encoded and stored as a secret. The workflow decodes it. Simple but limited to a few KB.

   **Option B: Keystore in a private repo** — the `.jks` file is in a private git repo (like Match does for iOS). More scalable but requires access management.

   **Option C: Encrypted in GitHub Secrets + separate password secret** — keystore is encrypted with `gpg` using a password that's a separate secret. Two secrets to leak.

   **Decision for v1:** Option A (base64 in secret). The keystore is ~2-4KB, well within GitHub's secret size limits. For future teams, Option B is preferable.

6. **Android package name** — `chat.atoll.client`. Must match the `applicationId` in Gradle and the package registered in Play Console.

7. **Play Store service account** — a Google Cloud service account with Play Console API access. Generated once in Play Console → API access. JSON key downloaded and stored as base64 in GitHub Secrets.

8. **Play Console internal testing track** — the first track for distribution. Testers (by email) are notified when a build is uploaded. Internal track has up to 100 testers.

9. **Build number strategy** — `versionCode` uses `BUILD_NUMBER=${{ github.run_number }}`. `versionName` from git tag. Android's versionCode is a monotonic integer — every upload must have a higher code than the previous. GitHub Actions' run number satisfies this.

10. **ProGuard/R8** — enabled for release builds to reduce APK size and obfuscate code. The mapping file is uploaded as an artifact (needed for deobfuscating crash reports).

11. **Build variants** — `production` and `staging` flavors. Production builds target `chat.atoll.client`; staging targets `chat.atoll.client.staging`. Both can be installed on the same device.

12. **AAB vs APK** — Play Store requires AAB (Android App Bundle). AABs are used by Play's bundletool to generate device-specific APKs. For direct distribution (e.g., GitHub Releases), use APKs. This pipeline produces AABs for Play Console.

13. **Secrets to configure in GitHub:**

    | Secret | Source |
    |---|---|
    | `ANDROID_KEYSTORE_BASE64` | `base64 release.keystore` |
    | `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
    | `ANDROID_KEY_ALIAS` | Key alias (e.g., `release`) |
    | `ANDROID_KEY_PASSWORD` | Key password |
    | `PLAY_STORE_JSON_BASE64` | `base64 play-store-service-account.json` |
    | `SLACK_WEBHOOK_URL` | Slack integration |

14. **Testing:**

    - **Unit tests** — run on PR (no signing needed)
    - **Instrumented tests** — run on emulator (Phase B infrastructure)
    - **Release build** — tag-triggered, uploads to Play

15. **Failure handling** — if the build fails, no upload. Logs uploaded as artifacts. Slack notification.

16. **Certificate expiration** — Android keystores don't expire (unlike iOS certificates). The Play Store signing certificate is the same for 25+ years. No renewal needed.

**Constraints:**

- Do not commit the keystore to the repository. Store as base64 in secrets.
- Do not upload debug builds to Play Console. Only release builds.
- Do not skip ProGuard for release builds. Debug-sized APKs leak internals.
- Do not share the keystore password in logs. Use environment variables, never command-line args.
- Do not use the same keystore for staging and production. Separate keys limit blast radius.

**Acceptance criteria:**

1. Pushing a `v*.*.*` tag triggers the build.
2. Build completes in under 45 minutes.
3. Signed AAB uploaded to Play Console internal track.
4. Testers are notified.
5. Version code increments on every build.
6. Version name matches the git tag.
7. ProGuard mapping uploaded as artifact.
8. Staging build produces a separate installable package.
9. Failures notify the team and upload logs.

**Verification steps:**

```bash
# Push a test tag
git tag v0.0.1-test-android
git push origin v0.0.1-test-android

# Watch workflow
# Verify:
#   - Build completes
#   - AAB appears in Play Console internal testing track
#   - Testers notified

# Delete test tag
git tag -d v0.0.1-test-android
git push origin :refs/tags/v0.0.1-test-android
```

**Out of scope:**

- Closed/Open/Production tracks (internal only in v1)
- Staged rollout percentages (v1.1)
- Play Store listing management (manual via dashboard)
- Firebase App Distribution (not needed; Play Console internal track is sufficient)
- Automated Play Store submission for review (v1.1)

**Notes for future readers:**

Android builds are simpler than iOS for two reasons: no 2FA during upload, and no certificate expiration. The Google service account JSON key handles auth cleanly.

The keystore is the "identity" of the Android app. Play Store uses it to sign AABs for distribution. If the keystore is lost, you can't push updates — the app is orphaned. Back it up securely (in a password manager plus an offline backup).

Play Console's upload API is stable. Google doesn't require 2FA on API keys (unlike Apple's Fastlane session). Uploads via service account just work.

The ProGuard mapping file is critical for debugging crashes. Without it, production crash reports are unreadable (`a.a.a.java:1234` instead of `com.atoll.chat.MessageComposer.send:1234`). Upload it alongside the AAB.

Android AAB (Android App Bundle) is a build format, not an installable file. Play Console uses it to generate device-specific APKs. Users never download an AAB — they download a generated APK. This is why the pipeline produces AABs and Play handles the rest.

Debug builds have `.debug` suffix on the package ID (`chat.atoll.client.debug`). This lets developers install debug and release versions side by side. Staging has `.staging` suffix. All three can coexist on one device.

The build number strategy matches iOS: `versionCode` from GitHub run number, `versionName` from git tag. Play Console enforces monotonic versionCode — a lower number than the previous build is rejected. GitHub run numbers satisfy this.

---

### V2-59 Tauri build pipeline (macOS + Windows + Linux)

**Size:** L
**Spec reference:** Client Spec §19.2 (Tauri)

**Deliverables:**

```
.github/
└── workflows/
    ├── build-macos.yml
    ├── build-windows.yml
    └── build-linux.yml

src-tauri/
├── tauri.conf.json                    (bundle config; signing hooks)
└── capabilities/
    └── default.json                   (updated if needed for shell plugin)
```

**Requirements:**

Tauri is used for three desktop OSes. Each has different signing and packaging requirements:

| OS | Signing | Packaging | Distribution |
|---|---|---|---|
| macOS | Apple Developer ID + notarization | `.dmg` (or `.pkg`) | GitHub Releases + direct download |
| Windows | EV codesigning cert | `.msi` (WiX) or `.exe` (NSIS) | GitHub Releases |
| Linux | GPG signing (optional) | `.AppImage` + `.deb` | GitHub Releases + APT repo (v1.1) |

This task is **L-sized but can split into three tasks** if coordination is complex. Recommended split: `V2-59a macOS`, `V2-59b Windows`, `V2-59c Linux`. Each ~M-sized with its own workflow.

For this document, all three are described as one task; the implementer splits if needed.

**macOS requirements:**

1. **Build workflow** (`.github/workflows/build-macos.yml`):

   ```yaml
   name: Build macOS

   on:
     push:
       tags:
         - 'v*.*.*'

   jobs:
     build:
       runs-on: macos-14
       timeout-minutes: 40

       steps:
         - uses: actions/checkout@v4
         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }
         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - name: Setup Rust
           uses: dtolnay/rust-toolchain@stable
           with:
             targets: aarch64-apple-darwin,x86_64-apple-darwin

         - uses: Swatinem/rust-cache@v2
           with:
             workspaces: 'src-tauri -> target'

         - run: pnpm install --frozen-lockfile
         - run: pnpm --filter @atoll/app build

         - name: Build Tauri app (universal binary)
           env:
             APPLE_SIGNING_IDENTITY: ${{ secrets.MACOS_SIGNING_IDENTITY }}
             APPLE_CERTIFICATE: ${{ secrets.MACOS_CERTIFICATE_BASE64 }}
             APPLE_CERTIFICATE_PASSWORD: ${{ secrets.MACOS_CERTIFICATE_PASSWORD }}
           run: |
             cd packages/app
             pnpm tauri build --target universal-apple-darwin

         - name: Notarize
           env:
             APPLE_ID: ${{ secrets.APPLE_ID }}
             APPLE_PASSWORD: ${{ secrets.MACOS_NOTARIZATION_PASSWORD }}
             APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
           run: |
             # Tauri's bundler notarizes automatically when APPLE_* vars are set
             # Verify notarization succeeded
             xcrun stapler validate "src-tauri/target/universal-apple-darwin/release/bundle/dmg/Atoll Chat_${VERSION}_universal.dmg"

         - name: Upload DMG
           uses: actions/upload-artifact@v4
           with:
             name: macos-dmg-${{ github.ref_name }}
             path: src-tauri/target/universal-apple-darwin/release/bundle/dmg/*.dmg
   ```

2. **Certificate setup** — the macOS Developer ID Application certificate and its password are stored in GitHub Secrets. Tauri's bundler imports them to a temporary keychain during build.

3. **Notarization** — Apple requires notarization for distribution outside the App Store. Tauri's `bundle.macOS.signingIdentity` triggers signing; the `notarize` feature (built into Tauri 2) uploads to Apple for scanning. This requires:
   - Developer ID Application cert (not App Store cert)
   - App-specific password for the Apple ID
   - Team ID

4. **Universal binary** — `--target universal-apple-darwin` produces a single DMG that runs on both Intel and Apple Silicon Macs. This is standard for v1.

5. **DMG signing** — the `.dmg` itself is signed, not just the `.app`. Tauri handles this.

6. **Stapler validation** — after notarization, `xcrun stapler validate` confirms the ticket is attached. Without this, macOS Gatekeeper may still warn on first launch.

**Windows requirements:**

1. **Build workflow** (`.github/workflows/build-windows.yml`):

   ```yaml
   name: Build Windows

   on:
     push:
       tags:
         - 'v*.*.*'

   jobs:
     build:
       runs-on: windows-latest
       timeout-minutes: 40

       steps:
         - uses: actions/checkout@v4
         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }
         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - name: Setup Rust
           uses: dtolnay/rust-toolchain@stable

         - uses: Swatinem/rust-cache@v2
           with:
             workspaces: 'src-tauri -> target'

         - run: pnpm install --frozen-lockfile
         - run: pnpm --filter @atoll/app build

         - name: Import signing certificate
           env:
             WINDOWS_CERTIFICATE_BASE64: ${{ secrets.WINDOWS_CERTIFICATE_BASE64 }}
             WINDOWS_CERTIFICATE_PASSWORD: ${{ secrets.WINDOWS_CERTIFICATE_PASSWORD }}
           run: |
             $certBytes = [Convert]::FromBase64String($env:WINDOWS_CERTIFICATE_BASE64)
             [IO.File]::WriteAllBytes("cert.pfx", $certBytes)
             $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2
             $cert.Import("cert.pfx", $env:WINDOWS_CERTIFICATE_PASSWORD, "DefaultKeySet")
             
             # Import to cert store
             $store = New-Object System.Security.Cryptography.X509Certificates.X509Store("My", "CurrentUser")
             $store.Open("ReadWrite")
             $store.Add($cert)
             $store.Close()
             
             # Clean up
             Remove-Item cert.pfx

         - name: Build Tauri app
           env:
             TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
             TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
           run: |
             cd packages/app
             pnpm tauri build

         - name: Upload MSI + EXE
           uses: actions/upload-artifact@v4
           with:
             name: windows-installers-${{ github.ref_name }}
             path: |
               src-tauri/target/release/bundle/msi/*.msi
               src-tauri/target/release/bundle/nsis/*.exe
   ```

2. **Certificate setup** — the Windows EV codesigning certificate is stored as base64 in GitHub Secrets. The workflow imports it to the Windows certificate store.

3. **Authenticode signing** — Windows signs with the certificate. Users see "Atoll Chat, verified publisher" instead of "Unknown publisher" on install.

4. **Tauri updater keys** — `TAURI_SIGNING_PRIVATE_KEY` is used for Tauri's auto-updater signature. This is separate from the Windows Authenticode cert. Used to sign updater manifests so the updater can verify updates.

5. **MSI vs EXE:**
   - MSI (WiX): standard Windows installer, supports Group Policy, MSI deployment tools
   - EXE (NSIS): standalone installer, smaller, faster, no admin required

   Both are produced. Users download either.

6. **Test on Windows 11 VM** — after build, the installer is tested on a fresh Windows 11 VM (per Phase B's native test infrastructure).

**Linux requirements:**

1. **Build workflow** (`.github/workflows/build-linux.yml`):

   ```yaml
   name: Build Linux

   on:
     push:
       tags:
         - 'v*.*.*'

   jobs:
     build:
       runs-on: ubuntu-22.04
       timeout-minutes: 40

       steps:
         - uses: actions/checkout@v4
         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }
         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - name: Install system dependencies
           run: |
             sudo apt-get update
             sudo apt-get install -y \
               libwebkit2gtk-4.1-dev \
               libappindicator3-dev \
               librsvg2-dev \
               patchelf \
               build-essential \
               curl \
               wget \
               file \
               libssl-dev \
               libgtk-3-dev \
               libayatana-appindicator3-dev

         - name: Setup Rust
           uses: dtolnay/rust-toolchain@stable

         - uses: Swatinem/rust-cache@v2
           with:
             workspaces: 'src-tauri -> target'

         - run: pnpm install --frozen-lockfile
         - run: pnpm --filter @atoll/app build

         - name: Build Tauri app
           env:
             TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
             TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
           run: |
             cd packages/app
             pnpm tauri build

         - name: Upload AppImage + DEB
           uses: actions/upload-artifact@v4
           with:
             name: linux-packages-${{ github.ref_name }}
             path: |
               src-tauri/target/release/bundle/appimage/*.AppImage
               src-tauri/target/release/bundle/deb/*.deb
   ```

2. **Ubuntu 22.04** — the build runner. Glibc 2.35 is the baseline. Older distros (20.04) may need a build on the older runner for compatibility. For v1, 22.04 baseline is acceptable.

3. **AppImage** — self-contained Linux package. Runs on most modern distros without installation. `chmod +x` and run. No dependencies.

4. **DEB** — Debian package for `apt install`. Target distros: Ubuntu 22.04+, Debian 12+.

5. **GPG signing** (optional for v1) — Linux packages can be signed with GPG to allow repository verification. This is v1.1 if we add an APT repo. For v1, unsigned packages from GitHub Releases are acceptable (users verify via SHA-256 checksums).

6. **WebKitGTK dependency** — Tauri on Linux uses WebKitGTK. The `.deb` should declare it as a dependency:
   ```gradle
   linux: {
     deb: {
       depends: ["libwebkit2gtk-4.1-0", "libgtk-3-0"]
     }
   }
   ```

**Common requirements for all three:**

1. **Version sync** — all three artifacts must have the same version. The `tauri.conf.json`'s `version` field is updated from the git tag before build.

2. **Artifact upload** — each workflow uploads its artifacts. A separate `release.yml` workflow (part of V2-61) collects them into a GitHub Release.

3. **Test on native OS** — after each build, verify the installer works on the target OS. This is part of V2-61's integration test.

4. **Auto-updater** — Tauri's auto-updater is not enabled in v1 (per Phase P). The signing keys exist for future use but the updater config is disabled.

**Constraints:**

- Do not skip notarization for macOS. Unnotarized apps trigger Gatekeeper warnings and may be blocked on newer macOS versions.
- Do not skip Authenticode signing for Windows. Unsigned apps trigger SmartScreen warnings.
- Do not produce unsigned Linux packages if the target audience expects signed. For v1, acceptable.
- Do not hardcode version numbers. Read from git tag.

**Acceptance criteria:**

1. macOS DMG built, signed, notarized, uploaded.
2. Windows MSI + EXE built, signed, uploaded.
3. Linux AppImage + DEB built, uploaded.
4. Version numbers consistent across all three.
5. Installers run on target OS without warnings (macOS Gatekeeper, Windows SmartScreen).
6. All artifacts uploaded as GitHub Actions artifacts.

**Verification steps:**

```bash
# Push tag
git tag v0.0.1-desktop
git push origin v0.0.1-desktop

# Wait for all three workflows
# Download artifacts
# Test on target OS:
#   macOS: open DMG, drag app, run — no warnings
#   Windows: run MSI, install — no SmartScreen warning
#   Linux: chmod +x AppImage, run
```

**Out of scope:**

- Auto-updater (v1.1)
- Windows Store / MSIX packaging (v1.1)
- macOS App Store distribution (v1.1 if at all)
- Linux APT repository (v1.1)
- Snap / Flatpak (v1.1)
- Linux ARM64 builds (v1.1)

**Notes for future readers:**

Desktop build pipelines are simpler than iOS because there's no 2FA and no TestFlight equivalent. Just build, sign, upload to GitHub Releases.

macOS notarization is the biggest hurdle. Apple's servers may take minutes to scan; the workflow must wait. Tauri's `notarize` feature handles this. If notarization fails (rare), the DMG still works but triggers Gatekeeper warnings.

Windows EV certificates are expensive ($100-500/year) because they require identity verification (a physical USB dongle or cloud HSM). The cert is a physical asset. Cloud-based EV certs (via Azure Key Vault) are increasingly common but add complexity. For v1, use the standard `.pfx` file approach.

Linux packaging is fragmented. `.deb` works on Debian/Ubuntu. `.rpm` works on Fedora/RHEL. `.AppImage` works on almost everything. For v1, `.deb` + `.AppImage` is a reasonable baseline. Users on other distros use the AppImage.

The universal binary for macOS (`--target universal-apple-darwin`) doubles build time but produces a single artifact that works on Intel and Apple Silicon. Alternative: separate builds for each architecture. Universal is cleaner UX.

Tauri's updater uses its own signing keys (separate from OS codesigning). This allows secure updates over HTTPS. For v1, the updater is disabled but the keys are configured for future use.

CI minutes for desktop builds: macOS ~$0.08/min × 40 min = $3.20 per build. Windows ~$0.016/min × 40 min = $0.64. Linux ~$0.008/min × 40 min = $0.32. Total per release: ~$4. Plus iOS (~$3) and Android (~$0.32). Total per release: ~$7-8. Manageable.

The CI cost is why nightly native tests are separate from release builds. Nightly runs test suites (cheaper, shorter). Releases run full builds (more expensive, longer). Both are budgeted.

---

## 6. Wave 3 — CI/CD orchestration

---

### V2-61 CI/CD orchestrator

**Size:** M
**Spec reference:** Continuation Guide §10 (CI/CD), Client Spec §19 (Build model)

**Deliverables:**

```
.github/
├── workflows/
│   ├── release.yml                      (tag → all platform builds + GitHub Release)
│   ├── test-pr.yml                      (PR → web tests + simulator builds)
│   └── nightly.yml                      (nightly → all native tests)
└── scripts/
    ├── release.sh                       (local orchestration)
    └── version-bump.sh                  (version bumping across files)
```

**Requirements:**

1. **`release.yml`** — the orchestrator workflow. Triggered by git tag:

   ```yaml
   name: Release

   on:
     push:
       tags:
         - 'v*.*.*'

   jobs:
     validate:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - name: Verify tag format
           run: |
             if ! [[ "${{ github.ref_name }}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
               echo "Invalid tag format. Expected vX.Y.Z"
               exit 1
             fi

         - name: Verify version consistency
           run: |
             TAG_VERSION="${{ github.ref_name }}"
             VERSION="${TAG_VERSION#v}"
             
             # Check package.json
             PKG_VERSION=$(node -p "require('./packages/app/package.json').version")
             if [ "$PKG_VERSION" != "$VERSION" ]; then
               echo "package.json version ($PKG_VERSION) != tag ($VERSION)"
               exit 1
             fi
             
             # Check tauri.conf.json
             TAURI_VERSION=$(node -p "require('./packages/app/src-tauri/tauri.conf.json').version")
             if [ "$TAURI_VERSION" != "$VERSION" ]; then
               echo "tauri.conf.json version ($TAURI_VERSION) != tag ($VERSION)"
               exit 1
             fi

     build-web:
       needs: validate
       uses: ./.github/workflows/deploy-web.yml

     build-ios:
       needs: validate
       uses: ./.github/workflows/build-ios.yml
       secrets: inherit

     build-android:
       needs: validate
       uses: ./.github/workflows/build-android.yml
       secrets: inherit

     build-macos:
       needs: validate
       uses: ./.github/workflows/build-macos.yml
       secrets: inherit

     build-windows:
       needs: validate
       uses: ./.github/workflows/build-windows.yml
       secrets: inherit

     build-linux:
       needs: validate
       uses: ./.github/workflows/build-linux.yml
       secrets: inherit

     create-release:
       needs: [build-macos, build-windows, build-linux]
       runs-on: ubuntu-latest
       permissions:
         contents: write
       steps:
         - uses: actions/checkout@v4

         - name: Download macOS artifacts
           uses: actions/download-artifact@v4
           with:
             name: macos-dmg-${{ github.ref_name }}
             path: artifacts/macos/

         - name: Download Windows artifacts
           uses: actions/download-artifact@v4
           with:
             name: windows-installers-${{ github.ref_name }}
             path: artifacts/windows/

         - name: Download Linux artifacts
           uses: actions/download-artifact@v4
           with:
             name: linux-packages-${{ github.ref_name }}
             path: artifacts/linux/

         - name: Compute checksums
           run: |
             cd artifacts
             find . -type f \( -name "*.dmg" -o -name "*.msi" -o -name "*.exe" -o -name "*.AppImage" -o -name "*.deb" \) -exec sha256sum {} \; > SHA256SUMS.txt

         - name: Create GitHub Release
           uses: softprops/action-gh-release@v2
           with:
             tag_name: ${{ github.ref_name }}
             name: "Atoll Chat ${{ github.ref_name }}"
             draft: true
             prerelease: false
             generate_release_notes: true
             files: |
               artifacts/macos/*.dmg
               artifacts/windows/*.msi
               artifacts/windows/*.exe
               artifacts/linux/*.AppImage
               artifacts/linux/*.deb
               artifacts/SHA256SUMS.txt
   ```

   The release is created as a **draft**. Publishing (turning it into a public release) is a manual step after testing.

2. **`test-pr.yml`** — PR validation workflow:

   ```yaml
   name: Test PR

   on:
     pull_request:
       branches: [main]

   jobs:
     web-tests:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }
         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'

         - run: pnpm install --frozen-lockfile
         - run: pnpm typecheck
         - run: pnpm lint
         - run: pnpm --filter @atoll/app build
         - run: pnpm check-batches
         - run: pnpm test:batch smoke
         - run: pnpm test:batch foundation
         - run: pnpm test:batch accessibility

     ios-simulator:
       runs-on: macos-14
       steps:
         - uses: actions/checkout@v4
         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }
         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'
         - run: pnpm install --frozen-lockfile
         - run: pnpm --filter @atoll/app build
         - run: npx cap sync ios
         - run: cd ios && bundle install
         - run: cd ios && bundle exec fastlane simulator_build

     android-emulator:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: pnpm/action-setup@v4
           with: { version: 10.30.3 }
         - uses: actions/setup-node@v4
           with:
             node-version-file: '.nvmrc'
             cache: 'pnpm'
         - uses: actions/setup-java@v4
           with:
             distribution: 'temurin'
             java-version: '17'
         - run: pnpm install --frozen-lockfile
         - run: pnpm --filter @atoll/app build
         - run: npx cap sync android
         - run: cd android && ./gradlew assembleDebug
   ```

   PRs run:
   - Web: full test suite (smoke, foundation, accessibility)
   - iOS: simulator build only (no signing, fast)
   - Android: debug build only (no signing, fast)

3. **`nightly.yml`** — native test suite, runs on schedule:

   ```yaml
   name: Nightly Tests

   on:
     schedule:
       - cron: '0 6 * * *'  # 6 AM UTC daily

   jobs:
     web-e2e:
       runs-on: ubuntu-latest
       steps:
         # ... full test suite

     ios-native:
       runs-on: macos-14
       steps:
         # ... build + run Appium tests

     android-native:
       runs-on: ubuntu-latest
       steps:
         # ... build + run Appium tests on emulator

     desktop-native:
       strategy:
         matrix:
           os: [macos-14, windows-latest, ubuntu-22.04]
       runs-on: ${{ matrix.os }}
       steps:
         # ... build + run tauri-driver tests
   ```

   Nightly runs all native tests (Phase B infrastructure) against the current `main`. If a test fails, the team is notified via Slack.

4. **`release.sh`** — local orchestration script:

   ```bash
   #!/bin/bash
   set -euo pipefail

   VERSION=${1:-}
   if [ -z "$VERSION" ]; then
     echo "Usage: ./scripts/release.sh <version>"
     echo "Example: ./scripts/release.sh 1.0.0"
     exit 1
   fi

   # Validate
   if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
     echo "Invalid version. Expected X.Y.Z"
     exit 1
   fi

   # Bump versions
   ./scripts/version-bump.sh "$VERSION"

   # Commit
   git add -A
   git commit -m "Release v$VERSION"

   # Tag
   git tag -a "v$VERSION" -m "Release v$VERSION"

   # Push
   git push origin main
   git push origin "v$VERSION"

   echo "Release v$VERSION pushed. Watch CI at: https://github.com/org/repo/actions"
   ```

5. **`version-bump.sh`** — updates version in all files:

   ```bash
   #!/bin/bash
   set -euo pipefail

   VERSION=$1

   # package.json (root)
   node -e "const fs = require('fs'); const p = JSON.parse(fs.readFileSync('package.json')); p.version = '$VERSION'; fs.writeFileSync('package.json', JSON.stringify(p, null, 2) + '\n')"

   # packages/app/package.json
   node -e "const fs = require('fs'); const p = JSON.parse(fs.readFileSync('packages/app/package.json')); p.version = '$VERSION'; fs.writeFileSync('packages/app/package.json', JSON.stringify(p, null, 2) + '\n')"

   # tauri.conf.json
   node -e "const fs = require('fs'); const p = JSON.parse(fs.readFileSync('packages/app/src-tauri/tauri.conf.json')); p.version = '$VERSION'; fs.writeFileSync('packages/app/src-tauri/tauri.conf.json', JSON.stringify(p, null, 2) + '\n')"

   # CHANGELOG.md (prepend new section)
   if [ -f CHANGELOG.md ]; then
     TEMP=$(mktemp)
     echo "## [$VERSION] - $(date +%Y-%m-%d)" > "$TEMP"
     echo "" >> "$TEMP"
     cat CHANGELOG.md >> "$TEMP"
     mv "$TEMP" CHANGELOG.md
   fi

   echo "Version bumped to $VERSION"
   ```

6. **Release process** (documented in V2-203):

   **Step 1: Prepare**
   - Ensure `main` is green (all tests passing)
   - Update CHANGELOG.md with release notes (or let the version bump script add the header)
   - Review the changes since last release

   **Step 2: Bump version**
   ```bash
   ./scripts/release.sh 1.0.0
   ```

   This updates versions, commits, tags, and pushes. Triggers all workflows.

   **Step 3: Monitor CI**
   - Watch the GitHub Actions dashboard
   - All platform builds should complete within 60 minutes
   - If any fails, fix and re-tag (delete tag, bump, re-push)

   **Step 4: Test**
   - iOS: install from TestFlight on a physical device
   - Android: install from Play Console internal track
   - Desktop: download from GitHub Release draft
   - Web: verify deploy at `chat.atoll.example`

   **Step 5: Publish**
   - Publish GitHub Release (removes draft status)
   - Submit iOS build to App Store review (via App Store Connect)
   - Promote Android from internal track to production (via Play Console)
   - Web is already live (deployed on tag)

   **Step 6: Announce**
   - Update changelog on website
   - Post to social channels

7. **Rollback procedures** (documented in V2-203):

   **Web rollback** — Cloudflare Pages dashboard → previous deployment → rollback (one click, ~30 seconds)

   **iOS rollback** — not possible on App Store (only forward releases); TestFlight can have multiple builds so old builds remain accessible to testers

   **Android rollback** — Play Console supports rollout halts and version downgrades (limited); for full rollback, push a new version with the previous code

   **Desktop rollback** — unpublish GitHub Release, notify users to reinstall previous version (no auto-updater in v1)

8. **Notification strategy:**
   - Slack notification on every workflow failure
   - Slack notification on successful release (with links to artifacts)
   - No notification on individual PRs (too noisy)

9. **Secrets rotation** — signing certificates have expiration dates:
   - iOS distribution cert: 1 year
   - iOS provisioning profile: 1 year
   - APNs key: no expiration (until revoked)
   - macOS Developer ID cert: 5 years
   - Windows EV cert: 1-3 years (varies)
   - Android keystore: no expiration
   - Tauri updater key: no expiration

   Playbook documents the renewal calendar and procedures.

10. **Concurrency control** — limit release workflows to one at a time:

    ```yaml
    concurrency:
      group: release
      cancel-in-progress: false
    ```

    If a tag is pushed while a release is in progress, the new one queues. This prevents two releases racing.

11. **Changelog generation** — GitHub's `generate_release_notes` auto-generates from commit messages. Format the PR titles so the auto-generated notes are useful (conventional commits).

**Constraints:**

- Do not skip the validation step. Version mismatches waste CI time.
- Do not auto-publish releases. Drafts must be manually reviewed.
- Do not release from feature branches. Only from `main` (tagged).
- Do not skip any platform. All six must succeed for the release to publish.
- Do not hardcode secrets in workflows. Use GitHub Secrets.

**Acceptance criteria:**

1. `./scripts/release.sh 1.0.0` updates versions, commits, tags, pushes.
2. All six workflows trigger on the tag.
3. All six complete within 60 minutes.
4. GitHub Release is created as draft with all artifacts.
5. Draft release has SHA256SUMS.txt.
6. Release notes are auto-generated from PR titles.
7. TestFlight build appears.
8. Play Console internal track gets AAB.
9. Slack notifies on completion.
10. Failed build blocks the release.
11. Rollback procedures documented.

**Verification steps:**

```bash
# Dry run (using a test version)
./scripts/release.sh 0.0.1-test
# Watch all workflows
# Verify GitHub Release draft is created
# Delete the test release and tag
```

**Out of scope:**

- Automated Play Store submission for review (manual)
- Automated App Store submission (manual)
- Automated rollback on failed deploy (manual)
- Multi-release parallel execution (single release at a time)
- Pre-release channels (alpha, beta tags) — v1.1

**Notes for future readers:**

The orchestrator ties everything together. Without it, each platform requires manual triggering, version bumping, and verification. With it, one command produces all artifacts.

The version consistency check in `validate` prevents the most common release bug: a tag that says `v1.0.0` but the package.json says `1.0.1`. This is caught before any build starts.

The draft release pattern is deliberate. All artifacts are collected automatically, but publishing is manual. This allows the team to test before announcing. Users who happen to see the draft (rare) can't download it.

The `test-pr.yml` workflow is intentionally minimal. PRs run web tests (fast) and simulator builds (no signing). Full native tests run nightly. This balance keeps PR feedback fast (~15 minutes) without skipping real testing.

Concurrency control prevents race conditions. If two tags are pushed quickly (rare but possible during emergencies), the second queues. This ensures deterministic release artifacts.

Rollback is a manual process. Automated rollback (e.g., "if crash rate > X% within Y hours, revert") is v1.1. The playbook documents the manual procedures clearly.

**The playbook (V2-203) is critical.** Without it, cutting a release requires someone who's done it before. With it, any team member can release by following the steps. The playbook covers:
- Normal release flow
- Hotfix flow (emergency security patches)
- Certificate renewal
- Secret rotation
- Rollback scenarios
- Post-release verification

The `release.sh` script is the "one command" that makes releases routine. The validation ensures the release won't fail due to a typo. The tag push triggers all workflows. When everything succeeds, the draft release is ready.

---

## 7. Wave 4 — Documentation

---

### V2-203 Release playbook

**Size:** S
**Spec reference:** Continuation Guide §10 (Release process)

**Deliverables:**

```
docs/
├── release-playbook.md
├── release-checklist.md
└── certificate-renewal.md
```

**Requirements:**

1. **`release-playbook.md`** — the complete release process:

   Sections:
   - **Pre-release checklist** — items to verify before starting a release
   - **Release procedure** — step-by-step commands
   - **Monitoring** — how to watch CI, what to look for
   - **Testing** — per-platform verification steps
   - **Publishing** — how to publish the draft release, submit to App Store, promote Play
   - **Post-release** — announcing, monitoring for issues
   - **Hotfix procedure** — emergency patch flow
   - **Rollback procedure** — per platform

2. **`release-checklist.md`** — one-page checklist for the release manager:

   ```
   [ ] All PRs merged, main is green
   [ ] CHANGELOG.md is up to date
   [ ] Version bump script run: ./scripts/release.sh X.Y.Z
   [ ] All six CI workflows green
   [ ] TestFlight build installs and works
   [ ] Android internal build installs and works
   [ ] macOS DMG installs and works
   [ ] Windows installer installs and works
   [ ] Linux AppImage runs
   [ ] Web deploy is live
   [ ] GitHub Release draft published
   [ ] App Store submission started
   [ ] Play Console internal → closed track promoted
   [ ] Announcement posted
   ```

3. **`certificate-renewal.md`** — certificate calendar and renewal procedures:

   Calendar table (updated with actual dates):
   | Certificate | Expiration | Renewal lead time | Procedure |
   |---|---|---|---|
   | iOS Distribution | 2027-01-15 | 30 days | `fastlane match appstore --force` |
   | iOS Provisioning Profile | 2027-01-15 | 30 days | Regenerate in Developer portal |
   | APNs Key | Never expires | N/A | Re-key if compromised |
   | macOS Developer ID | 2031-03-20 | 90 days | Regenerate in Developer portal |
   | Windows EV Cert | 2027-06-10 | 60 days | Contact CA for renewal |
   | Android Keystore | Never expires | N/A | Backup annually |
   | Tauri Updater Key | Never expires | N/A | Rotate if compromised |

   Each has a "how to renew" section with commands and links.

4. **`release-playbook.md`** content outline:

   ```markdown
   # Release Playbook

   ## Roles
   - **Release manager:** drives the release, coordinates the team
   - **Reviewers:** verify per-platform functionality
   - **Communications:** post announcements

   ## Normal Release Flow

   ### Step 1: Prepare (T-minus 2 days)
   - Ensure `main` is green
   - Update CHANGELOG.md
   - Notify team of upcoming release

   ### Step 2: Pre-release verification (T-minus 1 day)
   - Manual testing on all platforms
   - Security review of changes since last release
   - Sign-off from reviewers

   ### Step 3: Release (T-0)
   - Run `./scripts/release.sh X.Y.Z`
   - Monitor CI

   ### Step 4: Distribution (T+1 hour)
   - TestFlight: install and verify
   - Play Console: install and verify
   - Desktop: download and verify
   - Web: smoke test

   ### Step 5: Publish (T+2 hours)
   - Publish GitHub Release
   - Submit iOS to App Store review
   - Promote Android to production
   - Post announcement

   ### Step 6: Post-release monitoring (T+1 day to T+7 days)
   - Monitor crash rates
   - Monitor support channels
   - Hotfix if needed

   ## Hotfix Flow
   [Emergency patch procedure]

   ## Rollback Procedure
   ### Web
   [Cloudflare rollback steps]

   ### iOS
   [Not possible on App Store; TestFlight workaround]

   ### Android
   [Play Console rollout halt]

   ### Desktop
   [GitHub Release unpublish + notify]

   ## Common Issues
   - CI failure on iOS: check FASTLANE_SESSION expiration
   - CI failure on Android: check keystore secrets
   - Notarization stuck: Apple's servers can take 20 minutes
   - Play Console rejection: check policy requirements
   ```

5. **Access rights** — document who has access to:
   - GitHub repository (admin, write)
   - Apple Developer portal (admin, member)
   - Google Play Console (admin, release)
   - Windows certificate CA portal
   - Cloudflare CDN dashboard
   - GitHub Secrets (admin only)

   This is a security requirement — losing access to a cert or secret is a release blocker. At least 2 people must have access to each.

6. **Emergency contacts** — for each external service:
   - Apple Developer Support
   - Google Play Support
   - Certificate authority support
   - Cloudflare support

7. **Testing the playbook** — before documenting as final, one dry run:
   - Release a `0.0.1-test` version
   - Follow the playbook literally
   - Note any ambiguities or missing steps
   - Fix the playbook

**Constraints:**

- Do not skip the dry run. Playbooks that haven't been tested fail on the first real release.
- Do not leave placeholders. Every command must be runnable.
- Do not assume knowledge. Write for someone who has never done this before.

**Acceptance criteria:**

1. Playbook covers all scenarios (normal release, hotfix, rollback).
2. Checklist is one page, printable.
3. Certificate renewal has dates and procedures.
4. Dry run completed successfully.
5. Access rights documented.
6. Emergency contacts listed.
7. Published at `docs/release-playbook.md` (accessible to team).

**Verification steps:**

```bash
# Have someone unfamiliar with the process follow the playbook
# Release a test version
# Note discrepancies
# Fix the playbook
```

**Out of scope:**

- Team member training sessions (HR, not documentation)
- Automation of post-release announcements (manual in v1)
- Marketing copy for release announcements (product team's job)

**Notes for future readers:**

The release playbook is the last piece. Without it, releases depend on one person's memory. With it, any team member can cut a release by following the steps.

The dry run is essential. Every playbook has ambiguities on first draft. Running through it once with a test release surfaces them. Fixing them makes the real release smooth.

The certificate renewal calendar is often forgotten until a build fails. Documenting expiration dates and adding calendar reminders (for the renewal lead time) prevents last-minute scrambles.

The access rights documentation is a security review. If only one person has access to a critical secret, that's a bus factor of 1. Every critical access should have at least 2 people.

**The playbook is a living document.** After every release, update it with lessons learned. If something went wrong, add it to "Common Issues." If a step changed, update the procedure. A stale playbook is worse than no playbook.

---

## 8. Phase acceptance criteria

The phase is complete when:

1. All 6 tasks have merged and passed their individual acceptance criteria.
2. `client_verification.md` has a Phase Q section documenting:
   - Web deploy URL and CDN provider
   - iOS TestFlight setup and Match configuration
   - Android Play Console setup and keystore storage
   - Desktop release URLs and signing identity
   - Release workflow diagrams
   - Certificate renewal calendar
   - Rollback procedures per platform
3. All pipelines operational:
   - Web deploy works on merge to `main`
   - iOS build works on tag
   - Android build works on tag
   - macOS/Windows/Linux builds work on tag
   - Release orchestrator produces GitHub Release draft
4. PR workflow passes:
   - Web tests green
   - iOS simulator build succeeds
   - Android debug build succeeds
5. Nightly native tests run and pass.
6. Dry run completed:
   - Test version 0.0.1 released
   - All artifacts produced
   - All platforms tested
   - Draft release published, then deleted
7. Playbook published and validated.
8. Certificate renewal calendar established with reminders.
9. Access rights documented.
10. Rollback procedures tested (at least web).
11. No regressions to earlier phases.
12. All tests pass on all platforms.

---

## 9. What this unlocks

- **The app can ship.** Every platform gets signed artifacts from a single git tag.
- **Release cadence is sustainable.** Weekly or daily releases are possible once the pipelines are trusted.
- **Contributor onboarding is easier.** New team members can cut releases from day one with the playbook.
- **Rollback is safe.** If a regression ships, the playbook documents the rollback path.
- **Certificate management is proactive.** Renewal calendar prevents "cert expired" surprises.
- **v1.1 features** — auto-updater, staged rollouts, App Store submission automation all build on this foundation.

**The app is production-ready.** Every feature, every platform, every artifact — automated and documented.

---

## 10. Deferred from this phase

- **Auto-updater** — v1.1 (Tauri updater keys configured but updater disabled)
- **Staged rollouts** (Play Console percentages) — v1.1
- **Automated App Store submission** — v1.1 (currently manual review submission)
- **Automated Play Store production promotion** — v1.1 (currently manual promotion from internal track)
- **Multi-region CDN optimization** — v1.1 (Cloudflare handles globally by default)
- **Linux APT repository** — v1.1 (unsigned releases only in v1)
- **Windows Store (MSIX) packaging** — v1.1
- **macOS App Store distribution** — v1.1 if desired
- **Pre-release channels** (alpha, beta tags) — v1.1
- **Automated rollback on regression detection** — v1.1
- **A/B testing infrastructure** — v1.1 (privacy model needs thought)
- **Marketing site** — separate project, not this phase
- **Documentation site** — separate project, not this phase

---

**End of Phase Q.**

---

---

## Amendment register

This document is a verbatim baseline. The authoritative task-level amendments for this phase are in
[amendments-register.md](amendments-register.md). Affected tasks: lint, CSP, working-directory, workflow_call.

Cross-cutting rules: [authoring-rules.md](authoring-rules.md). Component/state inventory:
`packages/design/INVENTORY.md`. Server contract: [server-coordination.md](server-coordination.md).

---

## Execution status

- App, UI and design packages all expose `"lint": "coralite check"`; no `coralite-scripts` remains.
- CSP configured with `media-src blob:`, `worker-src blob:`, `img-src https:` + S3 origin, and
  matching `connect-src`. S3 origin is `process.env.S3_ORIGIN` with a default.
- Reusable workflows: `build-web.yml` and `build-native.yml` both declare `workflow_call:` and set
  `working-directory: packages/app`; `ci.yml` calls both.
- Native job is scaffold-only: wrapper configs are validated, but toolchain provisioning remains
  blocked by V2-V-16. No signing or store submission in v1.
- Note: root `pnpm lint` still fails on pre-existing `@atoll/bot` eslint errors; client CI uses
  filtered `coralite check` invocations instead.
