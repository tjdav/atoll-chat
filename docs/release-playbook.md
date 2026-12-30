# Release Playbook

How to cut an Atoll Chat release. Written to be followed literally by someone who has never done it.

Related: [release-checklist.md](release-checklist.md) (one page, print it), [certificate-renewal.md](certificate-renewal.md) (signing credentials).

## Roles

- **Release manager** - drives the release, coordinates the team, owns the checklist.
- **Reviewers** - verify each platform after distribution (at least one per platform).
- **Communications** - posts the announcement.

## Platforms

| Platform | Artifact | Current pipeline |
|---|---|---|
| Web | `packages/app/dist` on Cloudflare Pages | `.github/workflows/deploy-web.yml` (manual) |
| Desktop (Linux/Windows/macOS) | Tauri bundles | `.github/workflows/build-native.yml` (tag `v*` or manual) |
| Android | APK / AAB | `build-native.yml` (unsigned debug APK so far) |
| iOS | Simulator build | `build-native.yml` (unsigned simulator build so far) |

Signing and store submission are not automated yet (tracked as V2-57/V2-58/V2-59). Until then, mobile store builds are produced locally with the signed toolchains described below.

## Versioning

Versions live in:

- `packages/app/package.json` (`version`)
- `packages/app/src-tauri/tauri.conf.json` (`version`)
- `packages/app/src-tauri/Cargo.toml` (`version`)
- `packages/app/android/app/build.gradle` (`versionName`/`versionCode`)
- `packages/app/ios/App/App.xcodeproj/project.pbxproj` (`MARKETING_VERSION`/`CURRENT_PROJECT_VERSION`, read by `Info.plist`)

Bump all of them together in the release PR; a platform reporting a different version makes store uploads fail.

## Normal release flow

### Step 1 - Prepare (T-2 days)

```bash
git switch main && git pull --ff-only
pnpm install --frozen-lockfile
```

- Confirm `main` is green (CI is currently manual-only; run the local gate below).
- Update the changelog with the release section.
- Open a `release/x.y.z` PR with the version bumps above and the changelog.

Local gate (must pass before the release PR merges):

```bash
pnpm --filter @atoll/app test:unit
pnpm --filter @atoll/app test
CI=true pnpm --filter @atoll/app check
cargo check --manifest-path packages/app/src-tauri/Cargo.toml
```

E2E (needs the Rust server):

```bash
pnpm --filter @atoll/app test:e2e
```

### Step 2 - Pre-release verification (T-1 day)

- Review every change since the last tag for security impact (`git log vPREV..main`).
- Reviewers sign off on the platforms they can test.
- Confirm the [certificate-renewal.md](certificate-renewal.md) calendar has nothing expiring inside this release window.

### Step 3 - Release (T-0)

1. Merge the release PR.
2. Tag and push - the native workflow builds on `v*` tags:

   ```bash
   git tag -a vX.Y.Z -m "Atoll Chat X.Y.Z"
   git push origin vX.Y.Z
   ```

3. Deploy the web build from the Actions tab (`Deploy Web` → Run workflow), or locally:

   ```bash
   ./.github/scripts/build-web.sh
   ```

4. Watch the `Native build` run for the tag; download the artifacts from the run page.

### Step 4 - Distribution (T+1 hour)

Install and check each build before publishing anything:

- **Web**: open the deployment URL, send a message in a room (see [release-checklist.md](release-checklist.md)).
- **Desktop**: install the bundle for each OS produced, launch, log in, send a message.
- **Android**: install the APK/AAB (`adb install app-debug.apk` or internal track), launch, log in.
- **iOS**: install through TestFlight (requires a signed archive, see below), launch, log in.

### Step 5 - Publish (T+2 hours)

- Publish the GitHub release draft with the notes from the changelog:

  ```bash
  gh release create vX.Y.Z --draft --notes-file CHANGELOG.md
  gh release edit vX.Y.Z --draft=false
  ```

- iOS: submit the signed archive to App Store Connect.
- Android: promote the internal track to production in Play Console.
- Post the announcement.

### Step 6 - Post-release monitoring (T+1 day to T+7 days)

- Watch crash reports and support channels.
- If the issue is user-visible and data-safe, release a hotfix (below).
- If data could be lost or the app is unusable, consider a rollback (below) before a hotfix is ready.

## Signing (current manual flow)

Signing material is documented in [certificate-renewal.md](certificate-renewal.md). Never commit keystores or certificates; they live in `~/.android`, the macOS keychain, and CI secrets.

**Android** (sync the web assets first; FCM push requires the Firebase
`google-services.json` for the app's package name, passed as a generic build
input so credentials stay out of git):

```bash
GOOGLE_SERVICES_JSON=/path/to/google-services.json \
  pnpm --filter @atoll/app cap:sync:android
cd packages/app/android
./gradlew bundleRelease        # signed AAB (needs keystore.properties + the keystore)
```

**iOS** (the app entitlement enables `aps-environment`; use `production` for
release signing and omit it or set `development` for sandbox builds):

```bash
APS_ENVIRONMENT=production pnpm --filter @atoll/app cap:sync:ios
cd packages/app/ios/App
xcodebuild -workspace App.xcworkspace -scheme App -configuration Release \
  -archivePath /tmp/App.xcarchive archive
xcodebuild -exportArchive -archivePath /tmp/App.xcarchive \
  -exportOptionsPlist ExportOptions.plist -exportPath /tmp/App.ipa
```

Server-side push providers are configured with `PUSH_FCM_SERVICE_ACCOUNT_JSON`
and `PUSH_APNS_*`; see [`server/README.md`](../server/README.md#push-subscriptions). Pass
the matching FCM config and APNs credentials in your deployment environment.
For a deployment controller, the controller can inject the same provider
config into every tenant through its Nomad variables.

**Desktop**: `pnpm --filter @atoll/app tauri:build` (the release workflow does this). Notarization/Authenticode are not automated yet (V2-59).

## Hotfix flow

1. Branch from the release tag: `git switch -c hotfix/x.y.z+1 vX.Y.Z`.
2. Fix, test locally with the full gate, open a PR to `main`, and cherry-pick if needed.
3. Repeat the release steps with a patch version. The Android `versionCode` must increase.
4. Note the hotfix in the changelog and keep the original release notes intact.

## Rollback

### Web (Cloudflare Pages)

```bash
npx wrangler pages deployment list --project-name=atoll-chat
npx wrangler pages deployment rollback --project-name=atoll-chat <deployment-id>
```

Or use the Cloudflare dashboard (Deployments → Rollback). Then re-run the reachability check: `curl -sf <url>`.

### Desktop

Unpublish the GitHub release so auto-updaters stop offering it, then publish a fixed build:

```bash
gh release edit vX.Y.Z --draft=true
```

Notify users in the announcement channel.

### Android

Play Console → the release → **Halt rollout**. If it reached production, ship a higher-`versionCode` fix; Play does not allow downgrades.

### iOS

App Store releases cannot be rolled back. Remove the version from sale if needed (App Store Connect → Pricing and Availability), fast-track an expedited review for a fix, and use TestFlight to validate it first.

## Common issues

- **iOS build fails**: signing identity/provisioning profile mismatch - re-check the keychain and [certificate-renewal.md](certificate-renewal.md).
- **Android build fails**: keystore path/password wrong - check `keystore.properties` (never committed) and the CI secrets.
- **Notarization stuck**: Apple's service can take up to ~20-30 minutes; re-check `xcrun notarytool history` before retrying.
- **Play Console rejection**: read the policy note; most are data-safety or target-API declarations.
- **E2E flakiness**: `core.profile` and member-verification are known flaky; rerun once before treating as a real failure.

## Access rights

At least two people must hold each of these. Record actual holders privately (this file only lists the accounts).

| Access | Where | Needed for |
|---|---|---|
| Repository admin | GitHub | tags, releases, workflow triggers |
| Actions secrets | GitHub | deploy and signing credentials |
| Apple Developer | developer.apple.com | certificates, provisioning, App Store Connect |
| Google Play Console | play.google.com/console | Android tracks and releases |
| Windows certificate | CA portal / key storage | desktop signing |
| Cloudflare | dash.cloudflare.com | web deploy and rollback |

## Emergency contacts

- Apple Developer Support: https://developer.apple.com/contact/
- Google Play Developer Support: https://support.google.com/googleplay/android-developer
- Cloudflare Support: https://dash.cloudflare.com/?to=/:account/support
- Certificate authority support: the CA listed on the certificate (see [certificate-renewal.md](certificate-renewal.md))
- Server operator: the person or team who runs the chat instance the release talks to

## Dry run record

The task requires one dry run before this playbook is final. No `0.0.1-test` release has been cut yet, so this section records it as **not done**. When it happens, note ambiguities found and the fixes made to this document here:

- (dry run date, findings, changes)
