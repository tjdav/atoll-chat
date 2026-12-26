# Release Checklist

One page for the release manager. Full detail: [release-playbook.md](release-playbook.md).

```
Release: vX.Y.Z        Manager: ______        Date: ______

[ ] All PRs merged, main is green
[ ] CHANGELOG.md is up to date
[ ] Credits verified: Solar Icons / 480 Design CC BY 4.0 attribution, THIRD_PARTY_NOTICES.md, /licenses and Settings -> About present and current
[ ] Version bumped everywhere (package.json, tauri.conf.json, Cargo.toml,
    Android versionName/versionCode, iOS CFBundleShortVersionString/CFBundleVersion)
[ ] Local gate green: test:unit / test / check / cargo check
[ ] Tag pushed (vX.Y.Z) and the Native build workflow finished
[ ] TestFlight build installs and works
[ ] Android internal build installs and works
[ ] macOS DMG installs and works
[ ] Windows installer installs and works
[ ] Linux AppImage runs
[ ] Web deploy is live and reachable
[ ] GitHub Release draft published
[ ] App Store submission started
[ ] Play Console internal -> closed -> production promoted
[ ] Announcement posted

Post-release (T+1 day):
[ ] Crash rates normal
[ ] Support channels quiet
```
