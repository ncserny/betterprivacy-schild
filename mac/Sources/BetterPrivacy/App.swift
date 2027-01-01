// BetterPrivacy for Mac: a menu bar app that hides personal data in the clipboard before it is pasted.
//
//   ⌃⌘V anywhere          hides what is in the clipboard (and pastes it, if switched on)
//   Services ▸ Hide Personal Data   replaces the selected text in any app
//   the menu bar window   settings, a try-it box and the account
import AppKit
import SwiftUI

@main
struct BetterPrivacyApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var shield = Shield.shared

    var body: some Scene {
        MenuBarExtra {
            MenuView().environmentObject(shield)
        } label: {
            Image(nsImage: AppDelegate.menuBarIcon).accessibilityLabel("BetterPrivacy")
        }
        .menuBarExtraStyle(.window)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var hotKey: HotKey?
    private let services = ServiceProvider()

    /// The shield as a template image, so the menu bar tints it for light, dark and highlighted states.
    static let menuBarIcon: NSImage = {
        let image = NSImage(named: "MenuBarIcon") ?? NSImage(systemSymbolName: "lock.shield", accessibilityDescription: nil) ?? NSImage()
        image.isTemplate = true
        image.size = NSSize(width: 18, height: 18)
        return image
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        Notifier.shared.start()
        NSApp.servicesProvider = services
        NSUpdateDynamicServices()
        // ⌃⌘V: next to ⌘V, and not taken by the system or the common editors.
        hotKey = HotKey(keyCode: HotKey.keyV, control: true, command: true) {
            Shield.shared.hideClipboard()
        }
        Shield.shared.hotKeyRegistered = hotKey != nil
        Shield.shared.refreshAccount(force: false)
    }
}
