import Foundation
import UIKit
import CryptoKit
import Capacitor
import whisper

private final class CancelFlag {
    private let lock = NSLock()
    private var cancelled = false
    func reset() { lock.lock(); cancelled = false; lock.unlock() }
    func cancel() { lock.lock(); cancelled = true; lock.unlock() }
    var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return cancelled }
}

private func whisperAbortCallback(_ userData: UnsafeMutableRawPointer?) -> Bool {
    guard let userData = userData else { return false }
    let flag = Unmanaged<CancelFlag>.fromOpaque(userData).takeUnretainedValue()
    return flag.isCancelled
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
        CAPPluginMethod(name: "modelInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createTempAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeTempAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteTempAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "transcribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelTranscribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unloadModel", returnType: CAPPluginReturnPromise)
    ]

    private let worker = DispatchQueue(label: "chat.atoll.whisper", qos: .userInitiated)
    private let stateLock = NSLock()
    private let cancelFlag = CancelFlag()
    private var context: OpaquePointer?
    private var loadedModelPath: String?
    private var contextUsesGPU = false
    private var transcribing = false
    private var destroyed = false
    private var downloads: [String: WhisperDownload] = [:]

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(appWillResignActive), name: UIApplication.willResignActiveNotification, object: nil)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        if let context = context {
            whisper_free(context)
        }
    }

    @objc private func appWillResignActive() {
        cancelActiveTranscription()
        worker.async { [weak self] in self?.releaseContextIfIdle() }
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
            if let loaded = self.loadedModelPath, loaded.hasPrefix(self.nativeRoot().appendingPathComponent("models/\(modelId)").path) {
                self.releaseContextIfIdle(force: true)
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
        let language = call.getString("language") ?? "auto"
        let threads = max(1, min(8, call.getInt("threads") ?? defaultThreads()))
        let beamSize = max(1, call.getInt("beamSize") ?? 1)
        cancelFlag.reset()
        worker.async { [weak self] in
            guard let self = self else { return }
            do {
                if !FileManager.default.fileExists(atPath: modelPath) {
                    throw NSError(domain: "whisper", code: 404, userInfo: [NSLocalizedDescriptionKey: "transcription_model_download_failed:missing"])
                }
                if self.cancelFlag.isCancelled {
                    throw NSError(domain: "whisper", code: 499, userInfo: [NSLocalizedDescriptionKey: "transcription_aborted"])
                }
                let samples = try self.readPcm(url: audioURL)
                if samples.isEmpty {
                    throw NSError(domain: "whisper", code: 400, userInfo: [NSLocalizedDescriptionKey: "transcription_audio_decode_failed"])
                }
                let useGPU = !self.isSimulator()
                self.ensureContext(path: modelPath, useGPU: useGPU)
                guard let ctx = self.context else {
                    throw NSError(domain: "whisper", code: 500, userInfo: [NSLocalizedDescriptionKey: "transcription_model_load_failed"])
                }
                var result: (String, String)? = self.runWhisper(ctx: ctx, samples: samples, language: language, threads: threads, beamSize: beamSize)
                if result == nil && !self.cancelFlag.isCancelled && self.contextUsesGPU {
                    self.releaseContextIfIdle(force: true)
                    self.ensureContext(path: modelPath, useGPU: false)
                    if let fallback = self.context {
                        result = self.runWhisper(ctx: fallback, samples: samples, language: language, threads: threads, beamSize: beamSize)
                    }
                }
                if self.cancelFlag.isCancelled {
                    throw NSError(domain: "whisper", code: 499, userInfo: [NSLocalizedDescriptionKey: "transcription_aborted"])
                }
                guard let output = result else {
                    throw NSError(domain: "whisper", code: 500, userInfo: [NSLocalizedDescriptionKey: "transcription_failed"])
                }
                self.resolve(call, ["text": output.0, "language": output.1])
            } catch {
                self.reject(call, (error as NSError).localizedDescription)
            }
        }
    }

    @objc func cancelTranscribe(_ call: CAPPluginCall) {
        cancelActiveTranscription()
        call.resolve(["cancelled": true])
    }

    @objc func unloadModel(_ call: CAPPluginCall) {
        worker.async { [weak self] in
            self?.releaseContextIfIdle(force: true)
            self?.resolve(call, ["unloaded": true])
        }
    }

    private func cancelActiveTranscription() {
        cancelFlag.cancel()
    }

    private func ensureContext(path: String, useGPU: Bool) {
        if let loaded = loadedModelPath, loaded == path, context != nil { return }
        releaseContextIfIdle(force: true)
        var ctx = createContext(path: path, useGPU: useGPU)
        var actualGPU = useGPU
        if ctx == nil && useGPU {
            ctx = createContext(path: path, useGPU: false)
            actualGPU = false
        }
        context = ctx
        loadedModelPath = ctx == nil ? nil : path
        contextUsesGPU = actualGPU
    }

    private func createContext(path: String, useGPU: Bool) -> OpaquePointer? {
        var params = whisper_context_default_params()
        params.use_gpu = useGPU
        params.flash_attn = useGPU
        return whisper_init_from_file_with_params(path, params)
    }

    private func releaseContextIfIdle(force: Bool = false) {
        if transcribing && !force { return }
        if let ctx = context {
            whisper_free(ctx)
        }
        context = nil
        loadedModelPath = nil
        contextUsesGPU = false
    }

    private func runWhisper(ctx: OpaquePointer, samples: [Float], language: String, threads: Int, beamSize: Int) -> (String, String)? {
        var params = whisper_full_default_params(WHISPER_SAMPLING_BEAM_SEARCH)
        params.n_threads = Int32(threads)
        params.translate = false
        params.no_context = true
        params.no_timestamps = true
        params.single_segment = false
        params.print_realtime = false
        params.print_progress = false
        params.print_timestamps = false
        params.print_special = false
        params.beam_search.beam_size = Int32(beamSize)
        params.detect_language = false
        let durationMs = Int64(samples.count) * 1000 / 16000
        if durationMs <= 10000 {
            params.audio_ctx = 576
        } else if durationMs <= 15000 {
            params.audio_ctx = 768
        } else if durationMs <= 20000 {
            params.audio_ctx = 1024
        }
        params.abort_callback = whisperAbortCallback
        params.abort_callback_user_data = Unmanaged.passUnretained(cancelFlag).toOpaque()

        let run: () -> Int32 = {
            samples.withUnsafeBufferPointer { buffer in
                guard let base = buffer.baseAddress else { return -1 }
                return whisper_full(ctx, params, base, Int32(samples.count))
            }
        }
        transcribing = true
        defer { transcribing = false }
        let rc: Int32
        if language == "auto" || language.isEmpty {
            params.language = nil
            rc = run()
        } else {
            rc = language.withCString { pointer -> Int32 in
                params.language = pointer
                return run()
            }
        }
        if rc != 0 { return nil }
        var text = ""
        let count = Int(whisper_full_n_segments(ctx))
        for index in 0..<count {
            if let segment = whisper_full_get_segment_text(ctx, Int32(index)) {
                text += String(cString: segment)
            }
        }
        let langId = whisper_full_lang_id(ctx)
        let lang = langId >= 0 ? String(cString: whisper_lang_str(langId)) : ""
        return (text, lang)
    }

    private func readPcm(url: URL) throws -> [Float] {
        let data = try Data(contentsOf: url)
        if data.isEmpty || data.count % 4 != 0 || data.count > 256 * 1024 * 1024 {
            throw NSError(domain: "whisper", code: 400, userInfo: [NSLocalizedDescriptionKey: "transcription_audio_decode_failed"])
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

    private func defaultThreads() -> Int {
        return max(1, min(4, ProcessInfo.processInfo.processorCount - 1))
    }

    private func isSimulator() -> Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return false
        #endif
    }
}
