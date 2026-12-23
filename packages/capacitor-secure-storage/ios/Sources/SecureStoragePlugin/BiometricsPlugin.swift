import Foundation
import Capacitor

@objc(BiometricsPlugin)
public class BiometricsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BiometricsPlugin"
    public let jsName = "Biometrics"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enrolled", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enrol", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "verify", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wipePIN", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "chat.atoll.biometrics", qos: .userInitiated)

    @objc func available(_ call: CAPPluginCall) {
        call.resolve(["value": SecureStorageVault.shared.isBiometricAvailable()])
    }

    @objc func enrolled(_ call: CAPPluginCall) {
        call.resolve(["value": SecureStorageVault.shared.isBiometricEnrolled()])
    }

    @objc func enrol(_ call: CAPPluginCall) {
        queue.async {
            let enrolled = SecureStorageVault.shared.authenticateAndEnrolBiometrics(reason: "Enable biometric unlock")
            call.resolve(["value": enrolled])
        }
    }

    @objc func verify(_ call: CAPPluginCall) {
        queue.async {
            let verified = SecureStorageVault.shared.verifyBiometric(reason: "Unlock Atoll Chat")
            call.resolve(["value": verified])
        }
    }

    @objc func wipePIN(_ call: CAPPluginCall) {
        queue.async {
            do {
                let disabled = try SecureStorageVault.shared.disableBiometrics()
                call.resolve(["value": disabled])
            } catch {
                call.resolve(["value": false])
            }
        }
    }
}
