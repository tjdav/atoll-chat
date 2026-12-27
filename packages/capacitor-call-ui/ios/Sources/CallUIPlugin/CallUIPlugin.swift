import Foundation
import Capacitor
import PushKit
import CallKit
import CryptoKit
import UserNotifications

@objc(CallUIPlugin)
public class CallUIPlugin: CAPPlugin, CAPBridgedPlugin, PKPushRegistryDelegate, CXProviderDelegate, UNUserNotificationCenterDelegate {
    public let identifier = "CallUIPlugin"
    public let jsName = "CallUI"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pushAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPreviewKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVoipToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resetPreviewKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAlertPreferences", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "showIncomingCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissIncomingCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumePendingAction", returnType: CAPPluginReturnPromise)
    ]

    private var pushRegistry: PKPushRegistry?
    private var provider: CXProvider?
    private var voipToken: String?
    private var pendingAction: [String: Any]?
    private var activeCalls: [String: UUID] = [:]
    private let defaults = UserDefaults.standard
    private let keyAccount = "atoll_call_preview_key"
    private let service = "chat.atoll.app"

    public override func load() {
        super.load()
        setupPushKit()
        setupCallKit()
        setupNotificationCategory()
    }

    private func setupNotificationCategory() {
        let answer = UNNotificationAction(identifier: "ATOLL_CALL_ANSWER", title: "Answer", options: [.foreground])
        let decline = UNNotificationAction(identifier: "ATOLL_CALL_DECLINE", title: "Decline", options: [])
        let category = UNNotificationCategory(
            identifier: "ATOLL_CALL",
            actions: [decline, answer],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
        let center = UNUserNotificationCenter.current()
        center.setNotificationCategories([category])
        center.delegate = self
    }

    public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        var callData: [String: Any] = [:]
        for key in ["call_id", "room_id", "mode", "caller_name", "room_name", "action_token", "expires_at"] {
            if let value = info[key] { callData[key] = value }
        }
        if response.actionIdentifier == "ATOLL_CALL_ANSWER" {
            callData["action"] = "answer"
            pendingAction = callData
            notifyListeners("callAction", data: callData, retainUntilConsumed: true)
        } else if response.actionIdentifier == "ATOLL_CALL_DECLINE" || response.actionIdentifier == UNNotificationDismissActionIdentifier {
            if let token = callData["action_token"] as? String { declineInBackground(token: token) }
            let actionData = callData.merging(["action": "decline"]) { _, new in new }
            pendingAction = actionData
            notifyListeners("callAction", data: actionData, retainUntilConsumed: true)
        }
        completionHandler()
    }

    private func setupPushKit() {
        let registry = PKPushRegistry(queue: DispatchQueue.main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        pushRegistry = registry
        if let stored = defaults.string(forKey: "atoll_voip_token") {
            voipToken = stored
        }
    }

    private func setupCallKit() {
        let config = CXProviderConfiguration(localizedName: "Atoll Chat")
        config.supportsVideo = true
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        let provider = CXProvider(configuration: config)
        provider.setDelegate(self, queue: nil)
        self.provider = provider
    }

    // MARK: - Keychain call-preview key

    private func base64Url(_ data: Data) -> String {
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func fromBase64Url(_ value: String) -> Data? {
        var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while base64.count % 4 != 0 { base64 += "=" }
        return Data(base64Encoded: base64)
    }

    private func readKeychain() -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: keyAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess else { return nil }
        return item as? Data
    }

    private func writeKeychain(_ data: Data) {
        let delete: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: keyAccount
        ]
        SecItemDelete(delete as CFDictionary)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: keyAccount,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    private func loadOrCreatePrivateKey() -> P256.KeyAgreement.PrivateKey? {
        if let raw = readKeychain(), let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw) {
            return key
        }
        let key = P256.KeyAgreement.PrivateKey()
        writeKeychain(key.rawRepresentation)
        return key
    }

    private func spki(_ publicKey: P256.KeyAgreement.PublicKey) -> Data {
        let prefix: [UInt8] = [
            0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
            0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
        ]
        return Data(prefix) + publicKey.x963Representation
    }

    private func parseSpki(_ data: Data) -> P256.KeyAgreement.PublicKey? {
        guard data.count == 91 || data.count == 65 else { return nil }
        let x963 = data.count == 91 ? data.suffix(65) : data
        return try? P256.KeyAgreement.PublicKey(x963Representation: x963)
    }

    private func decryptPreview(_ encrypted: String, subscriptionId: String, callId: String, roomId: String, mode: String) -> [String: Any]? {
        guard let privateKey = loadOrCreatePrivateKey(),
              let envelopeData = encrypted.data(using: .utf8),
              let envelope = try? JSONSerialization.jsonObject(with: envelopeData) as? [String: Any],
              let epkString = envelope["epk"] as? String,
              let epkData = fromBase64Url(epkString),
              let ephemeral = parseSpki(epkData),
              let ivString = envelope["iv"] as? String,
              let ivData = fromBase64Url(ivString),
              let ctString = envelope["ct"] as? String,
              let ctData = fromBase64Url(ctString),
              ctData.count >= 16 else { return nil }
        let shared = try? privateKey.sharedSecretFromKeyAgreement(with: ephemeral)
        guard let sharedSecret = shared else { return nil }
        let symmetric = sharedSecret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data(),
            sharedInfo: Data("atoll-call-preview-v1".utf8),
            outputByteCount: 32
        )
        let aad = Data("atoll-call-preview-v1|\(subscriptionId)|\(callId)|\(roomId)|\(mode)".utf8)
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

    // MARK: - Capacitor methods

    @objc func pushAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": true])
    }

    @objc func configure(_ call: CAPPluginCall) {
        if let serverUrl = call.getString("serverUrl"), !serverUrl.isEmpty {
            defaults.set(serverUrl, forKey: "atoll_call_server_url")
        }
        call.resolve()
    }

    @objc func getPreviewKey(_ call: CAPPluginCall) {
        guard let privateKey = loadOrCreatePrivateKey() else {
            call.reject("Unable to create call preview key")
            return
        }
        call.resolve(["publicKey": base64Url(spki(privateKey.publicKey))])
    }

    @objc func getVoipToken(_ call: CAPPluginCall) {
        if let token = voipToken { call.resolve(["token": token]) }
        else { call.resolve([:]) }
    }

    @objc func resetPreviewKey(_ call: CAPPluginCall) {
        let delete: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: keyAccount
        ]
        SecItemDelete(delete as CFDictionary)
        call.resolve()
    }

    @objc func setAlertPreferences(_ call: CAPPluginCall) {
        defaults.set(call.getBool("ringtone", true), forKey: "atoll_call_ringtone")
        defaults.set(call.getBool("sound", true), forKey: "atoll_call_sound")
        defaults.set(call.getBool("vibration", true), forKey: "atoll_call_vibration")
        call.resolve()
    }

    @objc func showIncomingCall(_ call: CAPPluginCall) {
        var data: [String: Any] = [
            "call_id": call.getString("callId") ?? call.getString("call_id") ?? "",
            "room_id": call.getString("roomId") ?? call.getString("room_id") ?? "",
            "mode": call.getString("mode") ?? "voice",
            "caller_name": call.getString("callerName") ?? call.getString("caller_name") ?? "Atoll Chat",
            "room_name": call.getString("roomName") ?? call.getString("room_name") ?? "",
            "action_token": call.getString("actionToken") ?? call.getString("action_token") ?? ""
        ]
        reportIncoming(data)
        call.resolve()
    }

    @objc func dismissIncomingCall(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? call.getString("call_id") ?? ""
        dismissCall(callId)
        call.resolve()
    }

    @objc func consumePendingAction(_ call: CAPPluginCall) {
        guard let action = pendingAction else {
            call.resolve([:])
            return
        }
        pendingAction = nil
        call.resolve(action)
    }

    // MARK: - PushKit

    public func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        voipToken = token
        defaults.set(token, forKey: "atoll_voip_token")
        notifyListeners("voipToken", data: ["token": token])
    }

    public func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        voipToken = nil
        defaults.removeObject(forKey: "atoll_voip_token")
    }

    public func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        let data = payload.dictionaryPayload
        let type = data["type"] as? String ?? ""
        if type == "call.cancel" || type == "call.answered" {
            if let callId = data["call_id"] as? String { dismissCall(callId) }
            completion()
            return
        }
        if type != "call" {
            completion()
            return
        }
        var callData = data
        let callId = data["call_id"] as? String ?? UUID().uuidString
        let roomId = data["room_id"] as? String ?? ""
        let mode = data["mode"] as? String ?? "voice"
        let subscriptionId = data["subscription_id"] as? String ?? ""
        let encrypted = data["encrypted_payload"] as? String ?? ""
        if let preview = decryptPreview(encrypted, subscriptionId: subscriptionId, callId: callId, roomId: roomId, mode: mode) {
            if let caller = preview["callerName"] as? String { callData["caller_name"] = caller }
            if let room = preview["roomName"] as? String { callData["room_name"] = room }
        }
        if callData["caller_name"] == nil { callData["caller_name"] = "Atoll Chat" }
        if callData["room_name"] == nil {
            callData["room_name"] = mode == "video" ? "Incoming video call" : "Incoming voice call"
        }
        reportIncoming(callData)
        completion()
    }

    private func reportIncoming(_ raw: [String: Any]) {
        let callId = raw["call_id"] as? String ?? UUID().uuidString
        let caller = raw["caller_name"] as? String ?? "Atoll Chat"
        let room = raw["room_name"] as? String ?? ""
        let mode = raw["mode"] as? String ?? "voice"
        let uuid = activeCalls[callId] ?? UUID()
        activeCalls[callId] = uuid
        var callData = raw
        callData["call_id"] = callId
        defaults.set(callData, forKey: "atoll_call_pending_\(callId)")
        guard let provider = provider else { return }
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: room.isEmpty ? caller : room)
        update.localizedCallerName = caller
        update.hasVideo = mode == "video"
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        provider.reportNewIncomingCall(with: uuid, update: update) { _ in }
    }

    private func dismissCall(_ callId: String) {
        if let uuid = activeCalls[callId] {
            provider?.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
            activeCalls.removeValue(forKey: callId)
        }
        defaults.removeObject(forKey: "atoll_call_pending_\(callId)")
    }

    private func callData(for uuid: UUID) -> [String: Any]? {
        if let match = activeCalls.first(where: { $0.value == uuid }) {
            let callId = match.key
            if let stored = defaults.dictionary(forKey: "atoll_call_pending_\(callId)") { return stored }
        }
        return nil
    }

    // MARK: - CallKit delegate

    public func providerDidReset(_ provider: CXProvider) {
        activeCalls.removeAll()
    }

    public func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        var data = callData(for: action.callUUID) ?? [:]
        data["action"] = "answer"
        pendingAction = data
        notifyListeners("callAction", data: data, retainUntilConsumed: true)
        action.fulfill()
    }

    public func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        if let data = callData(for: action.callUUID) {
            let callId = data["call_id"] as? String ?? ""
            let token = data["action_token"] as? String ?? ""
            let actionData = data.merging(["action": "decline"]) { _, new in new }
            pendingAction = actionData
            notifyListeners("callAction", data: actionData, retainUntilConsumed: true)
            declineInBackground(token: token)
            activeCalls.removeValue(forKey: callId)
            defaults.removeObject(forKey: "atoll_call_pending_\(callId)")
        }
        action.fulfill()
    }

    public func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        try? audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth])
        try? audioSession.setActive(true)
    }

    private func declineInBackground(token: String) {
        guard !token.isEmpty else { return }
        guard let serverUrl = defaults.string(forKey: "atoll_call_server_url"), !serverUrl.isEmpty else { return }
        guard let url = URL(string: serverUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/v1/calls/decline") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["token": token])
        URLSession.shared.dataTask(with: request).resume()
    }
}
