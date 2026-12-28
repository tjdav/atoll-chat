import Foundation
import Capacitor
import PushKit
import CallKit
import UserNotifications
import AVFoundation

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
        CAPPluginMethod(name: "startIncomingRingtone", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopIncomingRingtone", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "showIncomingCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissIncomingCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumePendingAction", returnType: CAPPluginReturnPromise)
    ]

    private var pushRegistry: PKPushRegistry?
    private var provider: CXProvider?
    private var voipToken: String?
    private var pendingAction: [String: Any]?
    private var activeCalls: [String: UUID] = [:]
    private var ringtonePlayer: AVAudioPlayer?
    private let defaults = UserDefaults.standard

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
        let type = info["type"] as? String ?? ""
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier && type == "message" {
            if let roomId = info["room_id"] as? String, !roomId.isEmpty {
                notifyListeners(
                    "notificationAction",
                    data: ["type": "message", "room_id": roomId],
                    retainUntilConsumed: true
                )
            }
            completionHandler()
            return
        }
        var callData: [String: Any] = [:]
        for key in ["call_id", "room_id", "mode", "caller_name", "room_name", "action_token", "expires_at"] {
            if let value = info[key] { callData[key] = value }
        }
        if response.actionIdentifier == "ATOLL_CALL_ANSWER" {
            callData["action"] = "answer"
            pendingAction = callData
            notifyListeners("callAction", data: callData, retainUntilConsumed: true)
        } else if type == "call" && (response.actionIdentifier == "ATOLL_CALL_DECLINE" || response.actionIdentifier == UNNotificationDismissActionIdentifier) {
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

    // MARK: - Notification preview key

    private func decryptPreview(_ encrypted: String, subscriptionId: String, callId: String, roomId: String, mode: String) -> [String: Any]? {
        return NotificationPreviewCrypto.decrypt(
            envelopeJson: encrypted,
            kind: "call",
            subscriptionId: subscriptionId,
            targetId: callId,
            roomId: roomId,
            mode: mode
        )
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
        guard let publicKey = NotificationPreviewCrypto.publicKeyBase64Url() else {
            call.reject("Unable to create notification preview key")
            return
        }
        call.resolve(["publicKey": publicKey])
    }

    @objc func getVoipToken(_ call: CAPPluginCall) {
        if let token = voipToken { call.resolve(["token": token]) }
        else { call.resolve([:]) }
    }

    @objc func resetPreviewKey(_ call: CAPPluginCall) {
        NotificationPreviewCrypto.resetKey()
        call.resolve()
    }

    @objc func setAlertPreferences(_ call: CAPPluginCall) {
        let ringtone = call.getBool("ringtone", true)
        let sound = call.getBool("sound", true)
        let vibration = call.getBool("vibration", true)
        let previews = call.getBool("previews", true)
        let language = call.getString("language") ?? "en"
        defaults.set(ringtone, forKey: "atoll_call_ringtone")
        defaults.set(sound, forKey: "atoll_call_sound")
        defaults.set(vibration, forKey: "atoll_call_vibration")
        defaults.set(previews, forKey: "atoll_notification_previews")
        defaults.set(language, forKey: "atoll_notification_language")
        if let ringtoneSound = call.getString("ringtoneSound"), !ringtoneSound.isEmpty {
            defaults.set(ringtoneSound, forKey: "atoll_call_ringtone_sound")
        }
        NotificationPreviewCrypto.saveSharedPreferences(previews: previews, language: language)
        call.resolve()
    }

    private func normalizeRingtoneSound(_ sound: String?) -> String {
        let clean = (sound ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if clean == "atoll-chime" || clean == "soft-pulse" || clean == "classic-bell" {
            return clean
        }
        return "atoll-chime"
    }

    private func stopIncomingRingtonePlayer() {
        ringtonePlayer?.stop()
        ringtonePlayer = nil
    }

    @objc func startIncomingRingtone(_ call: CAPPluginCall) {
        let preview = call.getBool("preview", false)
        let sound = normalizeRingtoneSound(call.getString("sound"))
        stopIncomingRingtonePlayer()
        let ringEnabled = defaults.object(forKey: "atoll_call_ringtone") == nil
            ? true
            : defaults.bool(forKey: "atoll_call_ringtone")
        let soundEnabled = defaults.object(forKey: "atoll_call_sound") == nil
            ? true
            : defaults.bool(forKey: "atoll_call_sound")
        if !preview && !(ringEnabled && soundEnabled) {
            call.resolve(["handled": true])
            return
        }
        guard let url = Bundle.main.url(forResource: "ringtone-\(sound)", withExtension: "m4a") else {
            call.reject("Ringtone asset not found")
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try? session.setCategory(.ambient, mode: .default, options: [])
            try? session.setActive(true)
            let player = try AVAudioPlayer(contentsOf: url)
            player.numberOfLoops = preview ? 0 : -1
            player.prepareToPlay()
            player.play()
            ringtonePlayer = player
            call.resolve(["handled": true])
        } catch {
            stopIncomingRingtonePlayer()
            call.reject("Unable to play ringtone", error)
        }
    }

    @objc func stopIncomingRingtone(_ call: CAPPluginCall) {
        stopIncomingRingtonePlayer()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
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
        stopIncomingRingtonePlayer()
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
