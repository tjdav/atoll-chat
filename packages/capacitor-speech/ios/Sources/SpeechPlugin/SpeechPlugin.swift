import Foundation
import AVFoundation
import Capacitor

@objc(SpeechPlugin)
public class SpeechPlugin: CAPPlugin, CAPBridgedPlugin, AVSpeechSynthesizerDelegate {
    public let identifier = "SpeechPlugin"
    public let jsName = "Speech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "voices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    private lazy var synthesizer: AVSpeechSynthesizer = {
        let synthesizer = AVSpeechSynthesizer()
        synthesizer.delegate = self
        return synthesizer
    }()
    private var activeUtterance: AVSpeechUtterance?
    private var activeUtteranceId: String?
    private var utteranceCounter = 0

    @objc func available(_ call: CAPPluginCall) {
        call.resolve(["available": true])
    }

    @objc func voices(_ call: CAPPluginCall) {
        let voices = AVSpeechSynthesisVoice.speechVoices()
            .sorted { left, right in
                if left.language == right.language {
                    return left.name < right.name
                }
                return left.language < right.language
            }
            .map { voice -> [String: Any] in
                return [
                    "id": voice.identifier,
                    "name": voice.name,
                    "language": voice.language,
                    "local": true
                ]
            }
        call.resolve(["voices": voices])
    }

    @objc func speak(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.resolve(["started": false])
            return
        }
        let utteranceId = call.getString("utteranceId") ?? "tts-\(nextUtteranceId())"
        let cancel = call.getBool("cancel", true)
        if cancel {
            finishActive(cancelled: true)
        }

        let rate = max(0.25, min(3.0, call.getDouble("rate", 1.0)))
        let pitch = max(0.5, min(2.0, call.getDouble("pitch", 1.0)))
        let utterance = AVSpeechUtterance(string: text)
        utterance.rate = min(
            max(AVSpeechUtteranceDefaultSpeechRate * Float(rate), AVSpeechUtteranceMinimumSpeechRate),
            AVSpeechUtteranceMaximumSpeechRate
        )
        utterance.pitchMultiplier = Float(pitch)

        if let voiceId = call.getString("voice"), !voiceId.isEmpty {
            if let voice = AVSpeechSynthesisVoice.speechVoices().first(where: {
                $0.identifier == voiceId || $0.name == voiceId
            }) {
                utterance.voice = voice
            } else if let language = call.getString("language"), !language.isEmpty {
                utterance.voice = AVSpeechSynthesisVoice(language: language)
            }
        } else if let language = call.getString("language"), !language.isEmpty {
            utterance.voice = AVSpeechSynthesisVoice(language: language)
        }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            try session.setActive(true)
        } catch {
            // Speech can still use the default audio session.
        }

        activeUtterance = utterance
        activeUtteranceId = utteranceId
        synthesizer.speak(utterance)
        call.resolve(["started": true, "utteranceId": utteranceId])
    }

    @objc func stop(_ call: CAPPluginCall) {
        finishActive(cancelled: true)
        call.resolve(["stopped": true])
    }

    private func nextUtteranceId() -> Int {
        utteranceCounter += 1
        return utteranceCounter
    }

    private func finishActive(cancelled: Bool) {
        let id = activeUtteranceId
        activeUtterance = nil
        activeUtteranceId = nil
        if synthesizer.isSpeaking || synthesizer.isPaused {
            synthesizer.stopSpeaking(at: .immediate)
        }
        if let id = id {
            emitEnd(utteranceId: id, cancelled: cancelled, error: nil)
        }
        deactivateAudioSession()
    }

    private func emitEnd(utteranceId: String, cancelled: Bool, error: String?) {
        var data: [String: Any] = [
            "utteranceId": utteranceId,
            "cancelled": cancelled
        ]
        if let error = error {
            data["error"] = error
        }
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("speechEnd", data: data)
        }
    }

    private func deactivateAudioSession() {
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
        } catch {}
    }

    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        guard let active = activeUtterance, active === utterance, let id = activeUtteranceId else { return }
        activeUtterance = nil
        activeUtteranceId = nil
        emitEnd(utteranceId: id, cancelled: false, error: nil)
        deactivateAudioSession()
    }

    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        guard let active = activeUtterance, active === utterance, let id = activeUtteranceId else { return }
        activeUtterance = nil
        activeUtteranceId = nil
        emitEnd(utteranceId: id, cancelled: true, error: nil)
        deactivateAudioSession()
    }
}
