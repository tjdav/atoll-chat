import Foundation
import Capacitor

@objc(SecureStoragePlugin)
public class SecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecureStoragePlugin"
    public let jsName = "SecureStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "delete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lock", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "chat.atoll.securestorage", qos: .userInitiated)

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("key is required")
            return
        }
        queue.async {
            do {
                if let value = try SecureStorageVault.shared.getSecret(key: key, reason: "Unlock Atoll Chat") {
                    call.resolve(["value": value])
                } else {
                    call.resolve(["value": NSNull()])
                }
            } catch {
                // Fail closed: no secret is returned and no fallback store is used.
                call.resolve(["value": NSNull()])
            }
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty, let value = call.getString("value") else {
            call.reject("key and value are required")
            return
        }
        queue.async {
            do {
                try SecureStorageVault.shared.setSecret(key: key, value: value)
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func delete(_ call: CAPPluginCall) {
        if let key = call.getString("key"), !key.isEmpty {
            SecureStorageVault.shared.deleteSecret(key: key)
        }
        call.resolve()
    }

    @objc func clear(_ call: CAPPluginCall) {
        SecureStorageVault.shared.clearSecrets()
        call.resolve()
    }

    @objc func lock(_ call: CAPPluginCall) {
        SecureStorageVault.shared.lockVault()
        call.resolve()
    }
}
