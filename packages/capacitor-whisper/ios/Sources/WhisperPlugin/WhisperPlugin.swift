import Foundation
import UIKit
import CryptoKit
import Capacitor
import TinyAsr

private func pluginError(_ message: String, code: Int = 1) -> NSError {
    return NSError(domain: "whisper", code: code, userInfo: [NSLocalizedDescriptionKey: message])
}

private func withOptionalCString<T>(_ value: String?, _ body: (UnsafePointer<CChar>?) -> T) -> T {
    guard let value = value, !value.isEmpty else { return body(nil) }
    return value.withCString { pointer in body(pointer) }
}

private final class CancelFlag {
    private let lock = NSLock()
    private var cancelled = false
    func cancel() { lock.lock(); cancelled = true; lock.unlock() }
    var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return cancelled }
}

private final class WhisperDownload: NSObject, URLSessionDownloadDelegate {
    let requestId: String
    let notify: ([String: Any]) -> Void
    let completion: (Result<String, Error>) -> Void
    var session: URLSession?
    var task: URLSessionDownloadTask?

    init(requestId: String, notify: @escaping ([String: Any]) -> Void, completion: @escaping (Result<String, Error>) -> Void) {
        self.requestId = requestId
        self.notify = notify
        self.completion = completion
    }

    func start(url: URL) {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 600
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        let session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
        self.session = session
        let task = session.downloadTask(with: url)
        self.task = task
        task.resume()
    }

    func cancel() {
        task?.cancel()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        notify([
            "requestId": requestId,
            "loadedBytes": totalBytesWritten,
            "totalBytes": max(0, totalBytesExpectedToWrite),
            "done": false
        ])
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        if status != 200 {
            completion(.failure(NSError(domain: "whisper", code: status, userInfo: [NSLocalizedDescriptionKey: "transcription_model_download_failed:\(status)"])))
            return
        }
        do {
            let dest = URL(fileURLWithPath: downloadTask.taskDescription ?? location.path)
            let parent = dest.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            let temp = parent.appendingPathComponent(dest.lastPathComponent + ".part")
            try? FileManager.default.removeItem(at: temp)
            try FileManager.default.moveItem(at: location, to: temp)
            completion(.success(temp.path))
        } catch {
            completion(.failure(NSError(domain: "whisper", code: 1, userInfo: [NSLocalizedDescriptionKey: "transcription_model_download_failed:move"])))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        session.finishTasksAndInvalidate()
        if let error = error {
            let ns = error as NSError
            if ns.code == NSURLErrorCancelled {
                completion(.failure(NSError(domain: "whisper", code: 2, userInfo: [NSLocalizedDescriptionKey: "transcription_aborted"])))
            } else {
                completion(.failure(NSError(domain: "whisper", code: 3, userInfo: [NSLocalizedDescriptionKey: "transcription_model_download_failed:network"])))
            }
        }
    }
}

@objc(WhisperPlugin)
public class WhisperPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WhisperPlugin"
    public let jsName = "Whisper"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "modelInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createTempAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeTempAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteTempAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transcribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelTranscribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unloadModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "detectLanguage", returnType: CAPPluginReturnPromise)
    ]

    private let worker = DispatchQueue(label: "chat.atoll.whisper", qos: .userInitiated)
    private let stateLock = NSLock()
    private var activeCancel: CancelFlag?
    private var models: OpaquePointer?
    private var modelsKey: String?
    private var lid: OpaquePointer?
    private var lidKey: String?
    private var transcribing = false
    private var downloads: [String: WhisperDownload] = [:]

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(appWillResignActive), name: UIApplication.willResignActiveNotification, object: nil)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        cancelActiveTranscription()
        worker.sync {
            self.releaseEngine()
        }
    }

    @objc private func appWillResignActive() {
        cancelActiveTranscription()
        worker.async { [weak self] in self?.releaseEngineIfIdle() }
    }

    @objc func capabilities(_ call: CAPPluginCall) {
        call.resolve(["tinyasr": true])
    }

    @objc func modelInfo(_ call: CAPPluginCall) {
        guard let modelId = call.getString("modelId"),
              let fileName = call.getString("fileName") else {
            call.reject("invalid_model_path")
            return
        }
        let version = call.getInt("version", 1)
        guard let file = try? modelFile(modelId: modelId, version: version, fileName: fileName) else {
            call.reject("invalid_model_path")
            return
        }
        let exists = FileManager.default.fileExists(atPath: file.path)
        let size = exists ? ((try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value ?? 0) : 0
        call.resolve([
            "path": file.path,
            "exists": exists,
            "sizeBytes": size
        ])
    }

    @objc func deleteModel(_ call: CAPPluginCall) {
        guard let modelId = call.getString("modelId") else {
            call.reject("invalid_model_path")
            return
        }
        let version = call.getInt("version", 1)
        worker.async { [weak self] in
            guard let self = self else { return }
            let modelPrefix = self.nativeRoot().appendingPathComponent("models/\(modelId)").path + "/"
            if (self.modelsKey?.hasPrefix(modelPrefix) ?? false) || (self.lidKey?.hasPrefix(modelPrefix) ?? false) {
                self.releaseEngineIfIdle(force: true)
            }
            let dir = self.nativeRoot().appendingPathComponent("models/\(modelId)/\(version)")
            try? FileManager.default.removeItem(at: dir)
            self.resolve(call, ["deleted": true])
        }
    }

    @objc func downloadModel(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"),
              let url = URL(string: urlString),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let modelId = call.getString("modelId"),
              let fileName = call.getString("fileName"),
              validFilename(fileName) else {
            call.reject("invalid_download_request")
            return
        }
        let version = call.getInt("version", 1)
        let requestId = call.getString("requestId") ?? UUID().uuidString
        let expectedSize = Int64(call.getInt("sizeBytes") ?? 0)
        let expectedSha = call.getString("sha256") ?? ""
        guard let target = try? modelFile(modelId: modelId, version: version, fileName: fileName) else {
            call.reject("invalid_download_request")
            return
        }
        let temp = target.deletingLastPathComponent().appendingPathComponent(target.lastPathComponent + ".part")
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let download = WhisperDownload(requestId: requestId, notify: { [weak self] data in
                DispatchQueue.main.async { self?.notifyListeners("whisperDownloadProgress", data: data) }
            }) { [weak self] result in
                guard let self = self else { return }
                self.downloads.removeValue(forKey: requestId)
                switch result {
                case .failure(let error):
                    try? FileManager.default.removeItem(at: temp)
                    DispatchQueue.main.async { call.reject((error as NSError).localizedDescription) }
                case .success(let tempPath):
                    self.worker.async {
                        do {
                            let tempURL = URL(fileURLWithPath: tempPath)
                            let actualSize = ((try FileManager.default.attributesOfItem(atPath: tempURL.path)[.size] as? NSNumber)?.int64Value ?? 0)
                            if expectedSize > 0 && actualSize != expectedSize {
                                throw NSError(domain: "whisper", code: 4, userInfo: [NSLocalizedDescriptionKey: "transcription_model_size_mismatch"])
                            }
                            if !expectedSha.isEmpty {
                                let actualSha = try self.sha256(file: tempURL)
                                if actualSha.lowercased() != expectedSha.lowercased() {
                                    throw NSError(domain: "whisper", code: 5, userInfo: [NSLocalizedDescriptionKey: "transcription_model_download_failed:sha256"])
                                }
                            }
                            if FileManager.default.fileExists(atPath: target.path) {
                                try FileManager.default.removeItem(at: target)
                            }
                            try FileManager.default.moveItem(at: tempURL, to: target)
                            self.notifyDownloadDone(requestId: requestId, loaded: actualSize, total: actualSize)
                            self.resolve(call, ["path": target.path, "sizeBytes": actualSize])
                        } catch {
                            try? FileManager.default.removeItem(at: tempURL)
                            DispatchQueue.main.async { call.reject((error as NSError).localizedDescription) }
                        }
                    }
                }
            }
            self.downloads[requestId] = download
            download.start(url: url)
        }
    }

    @objc func cancelDownload(_ call: CAPPluginCall) {
        let requestId = call.getString("requestId") ?? ""
        DispatchQueue.main.async { [weak self] in
            self?.downloads[requestId]?.cancel()
        }
        call.resolve(["cancelled": true])
    }

    @objc func createTempAudio(_ call: CAPPluginCall) {
        do {
            let dir = try tempAudioDir()
            let url = dir.appendingPathComponent("audio-\(UUID().uuidString).f32")
            call.resolve(["path": url.path])
        } catch {
            call.reject("transcription_temp_audio_failed")
        }
    }

    @objc func writeTempAudio(_ call: CAPPluginCall) {
        guard let path = call.getString("path"),
              let dataString = call.getString("data"),
              let data = Data(base64Encoded: dataString),
              let fileURL = try? checkedTempAudioFile(path) else {
            call.reject("transcription_audio_decode_failed")
            return
        }
        let append = call.getBool("append", true)
        do {
            if !FileManager.default.fileExists(atPath: fileURL.path) {
                FileManager.default.createFile(atPath: fileURL.path, contents: nil)
            }
            let handle = try FileHandle(forWritingTo: fileURL)
            defer { try? handle.close() }
            if append {
                try handle.seekToEnd()
            } else {
                try handle.truncate(atOffset: 0)
            }
            try handle.write(contentsOf: data)
            let size = ((try FileManager.default.attributesOfItem(atPath: fileURL.path)[.size] as? NSNumber)?.int64Value ?? 0)
            call.resolve(["sizeBytes": size])
        } catch {
            call.reject("transcription_audio_decode_failed")
        }
    }

    @objc func deleteTempAudio(_ call: CAPPluginCall) {
        if let path = call.getString("path"), let fileURL = try? checkedTempAudioFile(path) {
            try? FileManager.default.removeItem(at: fileURL)
        }
        call.resolve(["deleted": true])
    }

    @objc func transcribe(_ call: CAPPluginCall) {
        guard let path = call.getString("path"),
              let modelPath = call.getString("modelPath"),
              let audioURL = try? checkedTempAudioFile(path) else {
            call.reject("transcription_audio_decode_failed")
            return
        }
        let language = call.getString("language") ?? ""
        let vadPath = call.getString("vadPath") ?? ""
        let paraPath = call.getString("paraPath") ?? ""
        let threads = normalizedThreads(call.getInt("threads"))
        let beamSize = max(1, call.getInt("beamSize") ?? 4)
        let contextTitle = call.getString("contextTitle")
        let contextDescription = call.getString("contextDescription")
        let contextCaption = call.getString("contextCaption")
        let requestId = call.getString("requestId") ?? ""
        let cancel = beginOperation()
        worker.async { [weak self] in
            guard let self = self else { return }
            defer { self.finishOperation(cancel) }
            do {
                if !FileManager.default.fileExists(atPath: modelPath) {
                    throw pluginError("transcription_model_download_failed:missing")
                }
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                if language.isEmpty || language.lowercased() == "auto" {
                    throw pluginError("transcription_language_required")
                }
                if vadPath.isEmpty || !FileManager.default.fileExists(atPath: vadPath) {
                    throw pluginError("transcription_model_download_failed:missing_vad")
                }
                try self.ensureModels(modelPath: modelPath, vadPath: vadPath, paraPath: paraPath, threads: threads)
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                let samples = try self.readPcm(url: audioURL)
                if samples.isEmpty {
                    throw pluginError("transcription_audio_decode_failed")
                }
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                self.transcribing = true
                defer { self.transcribing = false }
                guard let loadedModels = self.models else {
                    throw pluginError("transcription_model_load_failed")
                }
                let text = try self.transcribeWithTinyAsr(
                    models: loadedModels,
                    samples: samples,
                    language: language,
                    beamSize: beamSize,
                    contextTitle: contextTitle,
                    contextDescription: contextDescription,
                    contextCaption: contextCaption,
                    requestId: requestId,
                    cancel: cancel
                )
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                self.resolve(call, ["text": text, "language": language])
            } catch {
                let ns = error as NSError
                let message = ns.domain == "whisper" ? ns.localizedDescription : "transcription_failed"
                self.reject(call, message)
            }
        }
    }

    @objc func detectLanguage(_ call: CAPPluginCall) {
        guard let path = call.getString("path"),
              let lidPath = call.getString("lidPath"),
              let vadPath = call.getString("vadPath"),
              let audioURL = try? checkedTempAudioFile(path) else {
            call.reject("transcription_audio_decode_failed")
            return
        }
        let candidates = call.getString("candidates") ?? ""
        let threads = normalizedThreads(call.getInt("threads"))
        let cancel = beginOperation()
        worker.async { [weak self] in
            guard let self = self else { return }
            defer { self.finishOperation(cancel) }
            do {
                if !FileManager.default.fileExists(atPath: lidPath) || !FileManager.default.fileExists(atPath: vadPath) {
                    throw pluginError("transcription_model_download_failed:missing_lid")
                }
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                try self.ensureLid(lidPath: lidPath, vadPath: vadPath, threads: threads)
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                let samples = try self.readPcm(url: audioURL)
                if samples.isEmpty {
                    throw pluginError("transcription_audio_decode_failed")
                }
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                self.transcribing = true
                defer { self.transcribing = false }
                guard let loadedLid = self.lid else {
                    throw pluginError("transcription_model_load_failed")
                }
                var languageBuffer = [CChar](repeating: 0, count: 32)
                var probability: Float = 0
                let rc: Int32 = samples.withUnsafeBufferPointer { sampleBuffer in
                    withOptionalCString(candidates) { candidatesPtr in
                        languageBuffer.withUnsafeMutableBufferPointer { languagePtr in
                            tinylid_detect(
                                loadedLid,
                                sampleBuffer.baseAddress,
                                sampleBuffer.count,
                                candidatesPtr,
                                languagePtr.baseAddress,
                                languagePtr.count,
                                &probability
                            )
                        }
                    }
                }
                if cancel.isCancelled {
                    throw pluginError("transcription_aborted")
                }
                guard rc == 1 else {
                    throw pluginError("transcription_language_detect_failed")
                }
                let language: String = languageBuffer.withUnsafeBufferPointer { buffer in
                    guard let base = buffer.baseAddress else { return "" }
                    return String(cString: base)
                }
                self.resolve(call, ["language": language, "probability": Double(probability)])
            } catch {
                let ns = error as NSError
                let message = ns.domain == "whisper" ? ns.localizedDescription : "transcription_language_detect_failed"
                self.reject(call, message)
            }
        }
    }

    @objc func cancelTranscribe(_ call: CAPPluginCall) {
        cancelActiveTranscription()
        call.resolve(["cancelled": true])
    }

    @objc func unloadModel(_ call: CAPPluginCall) {
        worker.async { [weak self] in
            self?.releaseEngineIfIdle(force: true)
            self?.resolve(call, ["unloaded": true])
        }
    }

    private func transcribeWithTinyAsr(
        models: OpaquePointer,
        samples: [Float],
        language: String,
        beamSize: Int,
        contextTitle: String?,
        contextDescription: String?,
        contextCaption: String?,
        requestId: String,
        cancel: CancelFlag
    ) throws -> String {
        var errorBuffer = [CChar](repeating: 0, count: 512)
        let created: OpaquePointer? = language.withCString { languagePtr in
            errorBuffer.withUnsafeMutableBufferPointer { errorPtr in
                tinyasr_session_new(
                    models,
                    languagePtr,
                    nil,
                    UInt32(beamSize),
                    0,
                    errorPtr.baseAddress,
                    errorPtr.count
                )
            }
        }
        guard let session = created else {
            throw pluginError("transcription_failed")
        }
        defer { tinyasr_session_free(session) }
        if (contextTitle?.isEmpty == false) || (contextDescription?.isEmpty == false) || (contextCaption?.isEmpty == false) {
            withOptionalCString(contextTitle) { titlePtr in
                withOptionalCString(contextDescription) { descriptionPtr in
                    withOptionalCString(contextCaption) { captionPtr in
                        tinyasr_session_set_context(session, titlePtr, descriptionPtr, captionPtr, 0.0)
                    }
                }
            }
        }

        var committed = ""
        var lastDisplay = ""
        var lastEmitted = ""
        var lastEmitAt: TimeInterval = 0

        let chunkSize = 8000
        var offset = 0
        while offset < samples.count {
            if cancel.isCancelled {
                throw pluginError("transcription_aborted")
            }
            let end = min(offset + chunkSize, samples.count)
            let count = end - offset
            let events: String? = samples.withUnsafeBufferPointer { buffer -> String? in
                guard let base = buffer.baseAddress else { return nil }
                guard let eventsPtr = tinyasr_session_push(session, base.advanced(by: offset), count) else {
                    return nil
                }
                return String(cString: eventsPtr)
            }
            offset = end
            if cancel.isCancelled {
                throw pluginError("transcription_aborted")
            }
            let current = self.applyTinyAsrEvents(events, committed: &committed)
            if let current = current {
                lastDisplay = current
            }
            let lastChunk = offset >= samples.count
            if let current = current, !current.isEmpty, current != lastEmitted {
                let now = Date().timeIntervalSinceReferenceDate
                if (now - lastEmitAt) >= 0.05 || lastChunk {
                    lastEmitted = current
                    lastEmitAt = now
                    self.notifyTranscribeProgress(requestId: requestId, text: current)
                }
            }
        }
        if cancel.isCancelled {
            throw pluginError("transcription_aborted")
        }
        let finalEventsPtr: UnsafePointer<CChar>? = tinyasr_session_finish(session)
        let finalEvents = finalEventsPtr.map { String(cString: $0) }
        if cancel.isCancelled {
            throw pluginError("transcription_aborted")
        }
        let finalDisplay = self.applyTinyAsrEvents(finalEvents, committed: &committed)
        if let finalDisplay = finalDisplay {
            lastDisplay = finalDisplay
        }
        var finalText = committed.trimmingCharacters(in: .whitespacesAndNewlines)
        if finalText.isEmpty {
            finalText = lastDisplay
        }
        if !finalText.isEmpty && finalText != lastEmitted {
            self.notifyTranscribeProgress(requestId: requestId, text: finalText)
        }
        return finalText
    }

    private func applyTinyAsrEvents(_ eventsJSON: String?, committed: inout String) -> String? {
        guard let eventsJSON = eventsJSON, !eventsJSON.isEmpty,
              let data = eventsJSON.data(using: .utf8),
              let parsed = try? JSONSerialization.jsonObject(with: data, options: []),
              let events = parsed as? [Any] else {
            return nil
        }
        var display: String? = nil
        for item in events {
            guard let event = item as? [String: Any],
                  let type = event["type"] as? String else { continue }
            if type == "commit" {
                self.appendTinyAsrWords(event["words"] as? [Any], to: &committed)
                display = committed.trimmingCharacters(in: .whitespacesAndNewlines)
            } else if type == "replace" {
                committed = ""
                self.appendTinyAsrWords(event["words"] as? [Any], to: &committed)
                display = committed.trimmingCharacters(in: .whitespacesAndNewlines)
            } else if type == "partial" {
                var combined = committed
                self.appendTinyAsrWords(event["open"] as? [Any], to: &combined)
                self.appendTinyAsrWords(event["tail"] as? [Any], to: &combined)
                display = combined.trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return display
    }

    private func appendTinyAsrWords(_ words: [Any]?, to text: inout String) {
        guard let words = words else { return }
        for item in words {
            guard let word = item as? [String: Any],
                  let value = word["text"] as? String,
                  !value.isEmpty else { continue }
            let join = (word["join"] as? Bool) ?? false
            if !text.isEmpty && !join {
                text.append(" ")
            }
            text.append(value)
        }
    }

    private func notifyTranscribeProgress(requestId: String, text: String) {
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("whisperTranscribeProgress", data: [
                "requestId": requestId,
                "text": text
            ])
        }
    }

    private func beginOperation() -> CancelFlag {
        let flag = CancelFlag()
        stateLock.lock()
        let previous = activeCancel
        activeCancel = flag
        stateLock.unlock()
        previous?.cancel()
        return flag
    }

    private func finishOperation(_ flag: CancelFlag) {
        stateLock.lock()
        if activeCancel === flag {
            activeCancel = nil
        }
        stateLock.unlock()
    }

    private func cancelActiveTranscription() {
        stateLock.lock()
        let flag = activeCancel
        stateLock.unlock()
        flag?.cancel()
    }

    private func ensureModels(modelPath: String, vadPath: String, paraPath: String, threads: Int) throws {
        let resolvedPara = (paraPath.isEmpty || !FileManager.default.fileExists(atPath: paraPath)) ? "" : paraPath
        let key = modelPath + "|" + vadPath + "|" + resolvedPara
        if let current = models, modelsKey == key {
            tinyasr_set_threads(current, UInt32(threads))
            return
        }
        releaseEngine()
        guard let loaded = loadModels(
            modelPath: modelPath,
            vadPath: vadPath,
            paraPath: resolvedPara.isEmpty ? nil : resolvedPara,
            threads: threads
        ) else {
            throw pluginError("transcription_model_load_failed")
        }
        models = loaded
        modelsKey = key
    }

    private func ensureLid(lidPath: String, vadPath: String, threads: Int) throws {
        let key = lidPath + "|" + vadPath
        if let current = lid, lidKey == key {
            tinylid_set_threads(current, UInt32(threads))
            return
        }
        releaseEngine()
        guard let loaded = loadLid(lidPath: lidPath, vadPath: vadPath, threads: threads) else {
            throw pluginError("transcription_model_load_failed")
        }
        lid = loaded
        lidKey = key
    }

    private func loadModels(modelPath: String, vadPath: String, paraPath: String?, threads: Int) -> OpaquePointer? {
        guard let asrData = try? readFileBytes(modelPath),
              let vadData = try? readFileBytes(vadPath) else {
            return nil
        }
        var errorBuffer = [CChar](repeating: 0, count: 512)
        let loaded: OpaquePointer? = asrData.withUnsafeBytes { asrRaw in
            vadData.withUnsafeBytes { vadRaw in
                errorBuffer.withUnsafeMutableBufferPointer { errorPtr in
                    tinyasr_load(
                        asrRaw.bindMemory(to: UInt8.self).baseAddress,
                        asrData.count,
                        vadRaw.bindMemory(to: UInt8.self).baseAddress,
                        vadData.count,
                        errorPtr.baseAddress,
                        errorPtr.count
                    )
                }
            }
        }
        guard let models = loaded else { return nil }
        if let paraPath = paraPath, !paraPath.isEmpty, let paraData = try? readFileBytes(paraPath) {
            var paraError = [CChar](repeating: 0, count: 512)
            _ = paraData.withUnsafeBytes { raw in
                paraError.withUnsafeMutableBufferPointer { errorPtr in
                    tinyasr_set_para(
                        models,
                        raw.bindMemory(to: UInt8.self).baseAddress,
                        paraData.count,
                        errorPtr.baseAddress,
                        errorPtr.count
                    )
                }
            }
        }
        tinyasr_set_threads(models, UInt32(threads))
        return models
    }

    private func loadLid(lidPath: String, vadPath: String, threads: Int) -> OpaquePointer? {
        guard let lidData = try? readFileBytes(lidPath),
              let vadData = try? readFileBytes(vadPath) else {
            return nil
        }
        let loaded: OpaquePointer? = lidData.withUnsafeBytes { raw in
            tinylid_load(raw.bindMemory(to: UInt8.self).baseAddress, lidData.count)
        }
        guard let lid = loaded else { return nil }
        _ = vadData.withUnsafeBytes { raw in
            tinylid_set_vad(lid, raw.bindMemory(to: UInt8.self).baseAddress, vadData.count)
        }
        tinylid_set_threads(lid, UInt32(threads))
        return lid
    }

    private func readFileBytes(_ path: String) throws -> Data {
        let data: Data
        do {
            data = try Data(contentsOf: URL(fileURLWithPath: path))
        } catch {
            throw pluginError("transcription_model_load_failed")
        }
        if data.isEmpty {
            throw pluginError("transcription_model_load_failed")
        }
        return data
    }

    private func releaseEngine() {
        if let models = models {
            tinyasr_free(models)
        }
        models = nil
        modelsKey = nil
        if let lid = lid {
            tinylid_free(lid)
        }
        lid = nil
        lidKey = nil
    }

    private func releaseEngineIfIdle(force: Bool = false) {
        if transcribing && !force { return }
        releaseEngine()
    }

    private func readPcm(url: URL) throws -> [Float] {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            throw pluginError("transcription_audio_decode_failed")
        }
        if data.isEmpty || data.count % 4 != 0 || data.count > 256 * 1024 * 1024 {
            throw pluginError("transcription_audio_decode_failed")
        }
        let count = data.count / 4
        var samples = [Float](repeating: 0, count: count)
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            for index in 0..<count {
                var value: UInt32 = 0
                memcpy(&value, base.advanced(by: index * 4), 4)
                samples[index] = Float(bitPattern: UInt32(littleEndian: value))
            }
        }
        return samples
    }

    private func sha256(file: URL) throws -> String {
        var hasher = SHA256()
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        while true {
            let chunk = try handle.read(upToCount: 1024 * 1024) ?? Data()
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private func notifyDownloadDone(requestId: String, loaded: Int64, total: Int64) {
        DispatchQueue.main.async { [weak self] in
            self?.notifyListeners("whisperDownloadProgress", data: [
                "requestId": requestId,
                "loadedBytes": loaded,
                "totalBytes": total,
                "done": true
            ])
        }
    }

    private func resolve(_ call: CAPPluginCall, _ data: [String: Any]) {
        DispatchQueue.main.async { call.resolve(data) }
    }

    private func reject(_ call: CAPPluginCall, _ message: String) {
        DispatchQueue.main.async { call.reject(message) }
    }

    private func nativeRoot() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSHomeDirectory())
        return base.appendingPathComponent("atoll-whisper", isDirectory: true)
    }

    private func modelFile(modelId: String, version: Int, fileName: String) throws -> URL {
        guard validSegment(modelId), version >= 1, validFilename(fileName) else {
            throw NSError(domain: "whisper", code: 400, userInfo: [NSLocalizedDescriptionKey: "invalid_model_path"])
        }
        let dir = nativeRoot().appendingPathComponent("models/\(modelId)/\(version)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var root = nativeRoot()
        try? root.setResourceValues(values)
        return dir.appendingPathComponent(fileName)
    }

    private func tempAudioDir() throws -> URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
        let dir = base.appendingPathComponent("atoll-whisper-tmp", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])
        let cutoff = Date().addingTimeInterval(-24 * 60 * 60)
        for file in files ?? [] {
            if let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, date < cutoff {
                try? FileManager.default.removeItem(at: file)
            }
        }
        return dir
    }

    private func checkedTempAudioFile(_ path: String) throws -> URL {
        let dir = try tempAudioDir().standardizedFileURL.path
        let file = URL(fileURLWithPath: path).standardizedFileURL
        if !file.path.hasPrefix(dir + "/") {
            throw NSError(domain: "whisper", code: 400, userInfo: [NSLocalizedDescriptionKey: "invalid_temp_audio_path"])
        }
        return file
    }

    private func validSegment(_ value: String) -> Bool {
        return !value.isEmpty && !value.contains("..") && value.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil
    }

    private func validFilename(_ value: String) -> Bool {
        return validSegment(value) && !value.contains("/") && !value.contains("\\")
    }

    private func normalizedThreads(_ requested: Int?) -> Int {
        let maxThreads = max(1, min(4, ProcessInfo.processInfo.processorCount))
        let value = requested ?? defaultThreads()
        return max(1, min(maxThreads, value))
    }

    private func defaultThreads() -> Int {
        return max(1, min(4, ProcessInfo.processInfo.processorCount - 1))
    }
}
