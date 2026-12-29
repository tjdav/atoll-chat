import Foundation
import CryptoKit
import Security

/// Device-bound P-256 notification-preview key and `notification-preview-v1`
/// decryption shared by the app and its Notification Service Extension.
enum NotificationPreviewCrypto {
    static let service = "chat.atoll.app"
    static let keyAccount = "atoll_notification_preview_key"
    static let prefsAccount = "atoll_notification_preview_prefs"
    static let info = Data("atoll-notification-preview-v1".utf8)
    static let envelopeVersion = 2

    private static var accessGroup: String? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "AtollKeychainAccessGroup") as? String else {
            return nil
        }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed.contains("$(") { return nil }
        return trimmed
    }

    private static func keychainQuery(account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        if let group = accessGroup {
            query[kSecAttrAccessGroup as String] = group
        }
        return query
    }

    private static func readData(account: String) -> Data? {
        var query = keychainQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess else { return nil }
        return item as? Data
    }

    private static func writeData(_ data: Data, account: String) {
        let deleteQuery = keychainQuery(account: account)
        SecItemDelete(deleteQuery as CFDictionary)
        var query = keychainQuery(account: account)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(query as CFDictionary, nil)
    }

    private static func deleteData(account: String) {
        let query = keychainQuery(account: account)
        SecItemDelete(query as CFDictionary)
    }

    static func loadOrCreatePrivateKey() -> P256.KeyAgreement.PrivateKey? {
        if let raw = readData(account: keyAccount),
           let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw) {
            return key
        }
        let key = P256.KeyAgreement.PrivateKey()
        writeData(key.rawRepresentation, account: keyAccount)
        return key
    }

    static func loadPrivateKey() -> P256.KeyAgreement.PrivateKey? {
        guard let raw = readData(account: keyAccount) else { return nil }
        return try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw)
    }

    static func resetKey() {
        deleteData(account: keyAccount)
    }

    static func saveSharedPreferences(previews: Bool, language: String) {
        let payload: [String: Any] = [
            "previews": previews,
            "language": language
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return }
        writeData(data, account: prefsAccount)
    }

    private static func sharedPreferences() -> [String: Any] {
        guard let data = readData(account: prefsAccount),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return [:]
        }
        return json
    }

    static func previewsEnabled() -> Bool {
        let prefs = sharedPreferences()
        if let value = prefs["previews"] as? Bool { return value }
        return true
    }

    /// App-selected locale when shared, otherwise the device language; only
    /// English and French catalogs exist.
    static func preferredLanguage() -> String {
        let prefs = sharedPreferences()
        let shared = (prefs["language"] as? String ?? "").lowercased()
        let candidate: String
        if shared.hasPrefix("fr") || shared.hasPrefix("en") {
            candidate = shared
        } else {
            candidate = (Locale.preferredLanguages.first ?? "en").lowercased()
        }
        return candidate.hasPrefix("fr") ? "fr" : "en"
    }

    private static func base64Url(_ data: Data) -> String {
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func fromBase64Url(_ value: String) -> Data? {
        var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while base64.count % 4 != 0 { base64 += "=" }
        return Data(base64Encoded: base64)
    }

    private static func spki(_ publicKey: P256.KeyAgreement.PublicKey) -> Data {
        let prefix: [UInt8] = [
            0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
            0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
        ]
        return Data(prefix) + publicKey.x963Representation
    }

    private static func parseSpki(_ data: Data) -> P256.KeyAgreement.PublicKey? {
        guard data.count == 91 || data.count == 65 else { return nil }
        let x963 = data.count == 91 ? data.suffix(65) : data
        return try? P256.KeyAgreement.PublicKey(x963Representation: x963)
    }

    static func publicKeyBase64Url() -> String? {
        guard let privateKey = loadOrCreatePrivateKey() else { return nil }
        return base64Url(spki(privateKey.publicKey))
    }

    static func aad(kind: String, subscriptionId: String, targetId: String, roomId: String, mode: String) -> Data {
        return Data("atoll-notification-preview-v1|\(kind)|\(subscriptionId)|\(targetId)|\(roomId)|\(mode)".utf8)
    }

    static func decrypt(
        envelopeJson: String,
        kind: String,
        subscriptionId: String,
        targetId: String,
        roomId: String,
        mode: String
    ) -> [String: Any]? {
        guard !envelopeJson.isEmpty,
              let envelopeData = envelopeJson.data(using: .utf8),
              let envelope = try? JSONSerialization.jsonObject(with: envelopeData) as? [String: Any],
              (envelope["v"] as? Int) == envelopeVersion,
              (envelope["kind"] as? String ?? kind) == kind,
              let epkString = envelope["epk"] as? String,
              let epkData = fromBase64Url(epkString),
              let ephemeral = parseSpki(epkData),
              let ivString = envelope["iv"] as? String,
              let ivData = fromBase64Url(ivString),
              let ctString = envelope["ct"] as? String,
              let ctData = fromBase64Url(ctString),
              ctData.count >= 16,
              let privateKey = loadPrivateKey()
        else { return nil }
        guard let shared = try? privateKey.sharedSecretFromKeyAgreement(with: ephemeral) else { return nil }
        let symmetric = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data(),
            sharedInfo: info,
            outputByteCount: 32
        )
        let aad = aad(kind: kind, subscriptionId: subscriptionId, targetId: targetId, roomId: roomId, mode: mode)
        let ciphertext = ctData.prefix(ctData.count - 16)
        let tag = ctData.suffix(16)
        guard let nonce = try? AES.GCM.Nonce(data: ivData),
              let box = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag),
              let plaintext = try? AES.GCM.open(box, using: symmetric, authenticating: aad),
              let text = String(data: plaintext, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              let json = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else { return nil }
        return json
    }
}
