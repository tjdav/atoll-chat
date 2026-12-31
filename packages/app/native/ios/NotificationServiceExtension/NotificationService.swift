import UserNotifications

/// Rewrites generic APNs message notifications with the decrypted preview
/// encrypted for this device subscription.
final class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttemptContent: UNMutableNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        self.contentHandler = contentHandler
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        self.bestAttemptContent = content
        let info = request.content.userInfo
        if (info["type"] as? String) == "message" {
            var applied = false
            if NotificationPreviewCrypto.previewsEnabled(),
               let encrypted = info["encrypted_payload"] as? String, !encrypted.isEmpty,
               let subscriptionId = info["subscription_id"] as? String, !subscriptionId.isEmpty,
               let previewId = info["preview_id"] as? String, !previewId.isEmpty,
               let roomId = info["room_id"] as? String,
               let preview = NotificationPreviewCrypto.decrypt(
                   envelopeJson: encrypted,
                   kind: "message",
                   subscriptionId: subscriptionId,
                   targetId: previewId,
                   roomId: roomId,
                   mode: ""
               ),
               NotificationService.isFresh(preview) {
                applied = NotificationService.apply(preview, to: content)
            }
            if !applied {
                content.title = "Atoll Chat"
                content.body = NotificationService.localized("new_message")
            }
            content.sound = UNNotificationSound(named: UNNotificationSoundName("notification-message.wav"))
        }
        finish(with: content)
    }

    override func serviceExtensionTimeWillExpire() {
        if let content = bestAttemptContent {
            finish(with: content)
        }
    }

    private func finish(with content: UNNotificationContent) {
        guard let handler = contentHandler else { return }
        contentHandler = nil
        handler(content)
    }

    private static func isFresh(_ preview: [String: Any]) -> Bool {
        guard let expires = preview["expiresAt"] as? String, !expires.isEmpty else { return false }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        guard let date = fractional.date(from: expires) ?? plain.date(from: expires) else { return false }
        return date > Date()
    }

    private static func localized(_ key: String) -> String {
        let fr = NotificationPreviewCrypto.preferredLanguage() == "fr"
        switch key {
        case "new_message": return fr ? "Nouveau message" : "New message"
        case "sent_photo": return fr ? "Photo envoyée" : "Sent a photo"
        case "sent_video": return fr ? "Vidéo envoyée" : "Sent a video"
        case "sent_voice": return fr ? "Message vocal envoyé" : "Sent a voice message"
        case "sent_attachment": return fr ? "Pièce jointe envoyée" : "Sent an attachment"
        default: return key
        }
    }

    private static func snippet(_ preview: [String: Any]) -> String {
        let kind = preview["previewKind"] as? String ?? "generic"
        switch kind {
        case "text":
            let text = (preview["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? localized("new_message") : text
        case "photo": return localized("sent_photo")
        case "video": return localized("sent_video")
        case "voice": return localized("sent_voice")
        case "attachment": return localized("sent_attachment")
        default: return localized("new_message")
        }
    }

    @discardableResult
    private static func apply(_ preview: [String: Any], to content: UNMutableNotificationContent) -> Bool {
        let sender = (preview["senderName"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let room = (preview["roomName"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if sender.isEmpty && room.isEmpty { return false }
        let direct = preview["direct"] as? Bool ?? false
        if sender.isEmpty {
            content.title = room
            content.body = localized("new_message")
            return true
        }
        let bodySnippet = snippet(preview)
        content.title = sender
        if !room.isEmpty && !direct {
            content.body = "\(room): \(bodySnippet)"
        } else {
            content.body = bodySnippet
        }
        return true
    }
}
