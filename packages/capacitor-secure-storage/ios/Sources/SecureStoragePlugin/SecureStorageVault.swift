import Foundation
import Security
import LocalAuthentication
import CryptoKit

/**
 * Device-bound encrypted vault shared by the SecureStorage and Biometrics
 * plugins.
 *
 * A random 256-bit vault key encrypts every stored secret. The vault key is a
 * Keychain generic-password item under `chat.atoll.app`: accessible when
 * unlocked on this device only by default, or protected with
 * `SecAccessControl` biometryCurrentSet once the user enables biometric
 * unlock. The key is cached in native memory only until the app is locked, so
 * the user sees one biometric prompt per unlock session.
 */
final class SecureStorageVault {

    enum VaultError: LocalizedError {
        case keychain(OSStatus)
        case vaultKeyMissing
        case invalidVaultKey
        case malformedRecord

        var errorDescription: String? {
            switch self {
            case .keychain(let status):
                return "Keychain operation failed (\(status))"
            case .vaultKeyMissing:
                return "Vault key is unavailable"
            case .invalidVaultKey:
                return "Invalid vault key"
            case .malformedRecord:
                return "Malformed secure storage record"
            }
        }
    }

    static let shared = SecureStorageVault()

    private let service = "chat.atoll.app"
    private let vaultAccount = "vault-key"
    private let secretPrefix = "secret:"
    private let enrolledDefaultsKey = "atoll.biometric_enrolled"
    private let lock = NSLock()
    private var cachedKeyData: Data?

    private init() {}

    func isBiometricEnrolled() -> Bool {
        return UserDefaults.standard.bool(forKey: enrolledDefaultsKey)
    }

    func lockVault() {
        lock.lock()
        cachedKeyData = nil
        lock.unlock()
    }

    func isBiometricAvailable() -> Bool {
        let context = LAContext()
        var error: NSError?
        return context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    }

    func getSecret(key: String, reason: String) throws -> String? {
        let keyData = try ensureUnlockedKeyData(reason: reason)
        guard let stored = try readItem(account: secretPrefix + key, reason: nil) else {
            return nil
        }
        let box = try AES.GCM.SealedBox(combined: stored)
        let plaintext = try AES.GCM.open(box, using: SymmetricKey(data: keyData))
        return String(data: plaintext, encoding: .utf8)
    }

    func setSecret(key: String, value: String) throws {
        let keyData = try ensureUnlockedKeyData(reason: "Unlock Atoll Chat")
        let sealed = try AES.GCM.seal(Data(value.utf8), using: SymmetricKey(data: keyData))
        guard let combined = sealed.combined else {
            throw VaultError.malformedRecord
        }
        try writeItem(account: secretPrefix + key, data: combined, biometric: false)
    }

    func deleteSecret(key: String) {
        try? deleteItem(account: secretPrefix + key)
    }

    func clearSecrets() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let items = result as? [[String: Any]] else {
            return
        }
        for item in items {
            guard let account = item[kSecAttrAccount as String] as? String,
                  account.hasPrefix(secretPrefix) else {
                continue
            }
            try? deleteItem(account: account)
        }
    }

    func enableBiometrics() throws -> Bool {
        let keyData = try ensureUnlockedKeyData(reason: "Unlock Atoll Chat")
        try writeItem(account: vaultAccount, data: keyData, biometric: true)
        UserDefaults.standard.set(true, forKey: enrolledDefaultsKey)
        return true
    }

    func disableBiometrics() throws -> Bool {
        let keyData = try ensureUnlockedKeyData(reason: "Unlock Atoll Chat")
        try writeItem(account: vaultAccount, data: keyData, biometric: false)
        UserDefaults.standard.set(false, forKey: enrolledDefaultsKey)
        return true
    }

    /// Verifies the user with biometrics and unlocks the vault in one prompt.
    func verifyBiometric(reason: String) -> Bool {
        if isBiometricEnrolled() {
            do {
                // Always read the gated item with a fresh context so the OS
                // prompts even when the key is already cached.
                let data = try readItem(account: vaultAccount, reason: reason)
                guard let keyData = data, keyData.count == 32 else {
                    return false
                }
                cacheKeyData(keyData)
                return true
            } catch {
                return false
            }
        }
        let context = LAContext()
        context.localizedFallbackTitle = "Use password"
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            return false
        }
        let semaphore = DispatchSemaphore(value: 0)
        var success = false
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { ok, _ in
            success = ok
            semaphore.signal()
        }
        semaphore.wait()
        return success
    }

    func authenticateAndEnrolBiometrics(reason: String) -> Bool {
        if !isBiometricEnrolled() {
            let context = LAContext()
            context.localizedFallbackTitle = "Cancel"
            var error: NSError?
            guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
                return false
            }
            let semaphore = DispatchSemaphore(value: 0)
            var success = false
            context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { ok, _ in
                success = ok
                semaphore.signal()
            }
            semaphore.wait()
            guard success else { return false }
        }
        do {
            return try enableBiometrics()
        } catch {
            return false
        }
    }

    private func ensureUnlockedKeyData(reason: String) throws -> Data {
        lock.lock()
        if let cached = cachedKeyData {
            lock.unlock()
            return cached
        }
        lock.unlock()

        if isBiometricEnrolled() {
            guard let data = try readItem(account: vaultAccount, reason: reason) else {
                throw VaultError.vaultKeyMissing
            }
            guard data.count == 32 else {
                throw VaultError.invalidVaultKey
            }
            cacheKeyData(data)
            return data
        }

        if let existing = try readItem(account: vaultAccount, reason: nil) {
            guard existing.count == 32 else {
                throw VaultError.invalidVaultKey
            }
            cacheKeyData(existing)
            return existing
        }

        var bytes = [UInt8](repeating: 0, count: 32)
        let randomStatus = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard randomStatus == errSecSuccess else {
            throw VaultError.keychain(randomStatus)
        }
        let keyData = Data(bytes)
        try writeItem(account: vaultAccount, data: keyData, biometric: false)
        cacheKeyData(keyData)
        return keyData
    }

    private func cacheKeyData(_ data: Data) {
        lock.lock()
        cachedKeyData = data
        lock.unlock()
    }

    private func baseQuery(account: String) -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    private func readItem(account: String, reason: String?) throws -> Data? {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        if let reason = reason {
            let context = LAContext()
            context.localizedFallbackTitle = "Use password"
            query[kSecUseAuthenticationContext as String] = context
            query[kSecUseOperationPrompt as String] = reason
        }
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            return nil
        }
        if status != errSecSuccess {
            throw VaultError.keychain(status)
        }
        return item as? Data
    }

    private func writeItem(account: String, data: Data, biometric: Bool) throws {
        try? deleteItem(account: account)
        var query = baseQuery(account: account)
        query[kSecValueData as String] = data
        if biometric {
            var accessError: Unmanaged<CFError>?
            guard let access = SecAccessControlCreateWithFlags(
                nil,
                kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                .biometryCurrentSet,
                &accessError
            ) else {
                throw VaultError.keychain(errSecAuthFailed)
            }
            query[kSecAttrAccessControl as String] = access
        } else {
            query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        }
        let status = SecItemAdd(query as CFDictionary, nil)
        if status != errSecSuccess {
            throw VaultError.keychain(status)
        }
    }

    private func deleteItem(account: String) throws {
        let status = SecItemDelete(baseQuery(account: account) as CFDictionary)
        if status != errSecSuccess && status != errSecItemNotFound {
            throw VaultError.keychain(status)
        }
    }
}
