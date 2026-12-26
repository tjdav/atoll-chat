import Foundation
import Capacitor
import UIKit

@objc(AppearancePlugin)
public class AppearancePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppearancePlugin"
    public let jsName = "Appearance"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "systemTheme", returnType: CAPPluginReturnPromise)
    ]

    @objc func systemTheme(_ call: CAPPluginCall) {
        let dark: Bool
        if #available(iOS 13.0, *) {
            dark = UITraitCollection.current.userInterfaceStyle == .dark
        } else {
            dark = false
        }
        call.resolve(["dark": dark, "authoritative": false])
    }
}
