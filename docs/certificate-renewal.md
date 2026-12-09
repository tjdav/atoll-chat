# Certificate Renewal

Signing credentials and their renewal procedures. **Record the real expiration date when a certificate is issued** - the date comes from the developer portal, so this file tracks where to find it rather than guessing it. Add a calendar reminder at the renewal lead time.

## Calendar

| Certificate | Where to read the expiration | Lead time | Procedure |
|---|---|---|---|
| iOS Distribution | Apple Developer portal → Certificates → Apple Distribution | 30 days | Regenerate, then `fastlane match appstore --force` once the Fastlane pipeline (V2-57) exists |
| iOS Provisioning Profile | Apple Developer portal → Profiles | 30 days | Regenerate in the portal, re-download, update the signing settings |
| APNs Key | Apple Developer portal → Keys | Never expires | Re-key only if compromised; update the push secrets |
| macOS Developer ID Application | Apple Developer portal → Certificates | 90 days | Regenerate, re-import into the keychain, update the notarization credentials |
| macOS Developer ID Installer | same | 90 days | Same as above (installer packages) |
| Windows code-signing certificate | The CA portal that issued it | 60 days | Contact the CA; update the signing secret |
| Android upload keystore | Local / secret storage | Never expires | Back it up annually (losing it blocks updates) |
| Tauri updater key | `~/.tauri/` | Never expires | Rotate only if compromised |

## Reading the actual dates

- **Apple**: `security find-certificate -c "Apple Distribution" -p | openssl x509 -noout -enddate` on the release Mac, or the portal listing.
- **Windows**: `certutil -store My` on the signing machine, or the CA portal.
- **Android**: keystores do not expire; the Play App Signing key is managed by Google.
- **Tauri updater**: a keypair, not a certificate.

## Renewal procedures

### iOS / macOS (Apple)

1. Developer portal → Certificates → create a new certificate with the same type; download and double-click to install.
2. Export the `.p12` from Keychain Access and replace the stored secret.
3. Revoke the old certificate only after the new one is stored.
4. Re-run a signed build to confirm.

### Windows

1. Follow the CA's renewal instructions (email from the CA, or the portal).
2. Install the new certificate on the signing machine.
3. Update the CI secret.
4. Sign and verify a test installer (`signtool verify /pa installer.exe`).

### Android keystore

1. Confirm the backup is current: the keystore, its password and the key alias/password are stored in two secure places.
2. If the upload key is lost, request an upload-key reset in Play Console (the app-signing key stays with Google).

## Reminders to set

- iOS Distribution: 30 days before expiration
- macOS Developer ID: 90 days before expiration
- Windows certificate: 60 days before expiration
- Android keystore backup review: yearly
