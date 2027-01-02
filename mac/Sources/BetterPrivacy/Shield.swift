// What the app does: hide personal data in the clipboard, keep the settings, count the free allowance and look
// after the account. The work itself happens in the Rust core (SchildKit).
import AppKit
import ApplicationServices
import ServiceManagement
import SchildKit
import SwiftUI

@MainActor
final class Shield: ObservableObject {
    static let shared = Shield()

    enum Outcome {
        case hidden(Hidden)
        case nothing
        case limit
        case failed(String)
    }

    // ---- settings (UserDefaults) ----
    @AppStorage("groups") private var groupBits = Int(SchildKit.Group.defaults)
    @AppStorage("pasteRightAway") var pasteRightAway = false
    @AppStorage("hiddenTotal") private(set) var hiddenTotal = 0
    @AppStorage("account") private var accountState = ""

    @Published private(set) var status: Account.Status
    @Published private(set) var connected: Bool
    @Published private(set) var signingIn = false
    @Published var accountMessage: String?
    @Published private(set) var updateMessage: String?
    /// The download page, once a newer version was found.
    @Published private(set) var updateLink: URL?
    @Published private(set) var checkingForUpdates = false
    @Published var canRestore = false
    @Published var hotKeyRegistered = true

    private let engine: Engine?
    private var unload: DispatchWorkItem?
    /// Everything that was in the clipboard before it was replaced, for "Restore Original". Never written to disk.
    private var original: [[NSPasteboard.PasteboardType: Data]]?
    private var forget: DispatchWorkItem?

    private init() {
        // In the app the model sits in Contents/Resources/model; `swift run` finds the one in the repository.
        let bundled = Bundle.main.resourceURL?.appendingPathComponent("model")
        let directory = [bundled, URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("../model")]
            .compactMap { $0 }
            .first { FileManager.default.fileExists(atPath: $0.appendingPathComponent("tagger.int8.onnx").path) }
        engine = directory.flatMap(Engine.init(modelDirectory:))
        status = Account.status(state: UserDefaults.standard.string(forKey: "account") ?? "")
        connected = Keychain.read() != nil
    }

    // ---- what to hide ----
    func isOn(_ group: SchildKit.Group) -> Bool { UInt32(groupBits) & group.rawValue != 0 }
    func set(_ group: SchildKit.Group, _ on: Bool) {
        objectWillChange.send()
        groupBits = Int(on ? UInt32(groupBits) | group.rawValue : UInt32(groupBits) & ~group.rawValue)
    }

    // ---- hiding ----

    /// Hides personal data in `text` if the free allowance or the plan allows it. `counts` is false for the try-it
    /// box, which is free.
    func hideNow(_ text: String, counts: Bool = true) -> Outcome {
        guard let engine else { return .failed(L("failed")) }
        if counts {
            status = Account.status(state: accountState)
            if status.gate == .limit, connected {
                checkAccount()          // perhaps the plan changed since the last look
            }
            if status.gate == .limit { return .limit }
        }
        // The model gives its memory back after five minutes without use.
        unload?.cancel()
        let work = DispatchWorkItem { engine.unload() }
        unload = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 300, execute: work)

        switch engine.hide(text, groups: UInt32(groupBits)) {
        case .failure(.tooLong): return .failed(L("tooLong"))
        case .failure(.model): return .failed(L("failed"))
        case .success(let hidden):
            guard hidden.total > 0 else { return .nothing }
            if counts {
                hiddenTotal += hidden.total
                if status.gate != .paid {
                    accountState = Account.count(state: accountState)
                    status = Account.status(state: accountState)
                }
            }
            return .hidden(hidden)
        }
    }

    /// ⌃⌘V: replaces the text in the clipboard and, if switched on, pastes it into the app in front.
    func hideClipboard() {
        let pasteboard = NSPasteboard.general
        guard let text = pasteboard.string(forType: .string), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return Notifier.shared.show(title: L("noTextTitle"), body: L("noTextBody"))
        }
        if status.stale { refreshAccount(force: false) }
        switch hideNow(text) {
        case .limit:
            Notifier.shared.show(title: L("limitTitle"), body: L("limitBody", status.free), category: "limit")
        case .failed(let message):
            Notifier.shared.show(title: L("failedTitle"), body: message)
        case .nothing:
            if pasteRightAway && AXIsProcessTrusted() { paste() }
            Notifier.shared.show(title: L("nothingFound"), body: pasteRightAway ? "" : L("pressPaste"))
        case .hidden(let hidden):
            let saved = snapshot(pasteboard)
            pasteboard.clearContents()
            pasteboard.setString(hidden.text, forType: .string)
            let pasted = pasteRightAway && AXIsProcessTrusted()
            if pasted {
                paste()
                // The app in front has read the clipboard by now: put back what was there.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.write(saved) }
            } else {
                remember(saved)
            }
            Notifier.shared.show(title: summaryTitle(hidden), body: summaryBody(hidden, pasted: pasted), category: pasted ? "info" : "hidden")
        }
    }

    func summaryTitle(_ hidden: Hidden) -> String {
        hidden.total == 1 ? L("hidOne") : L("hidMany", hidden.total)
    }

    private func summaryBody(_ hidden: Hidden, pasted: Bool) -> String {
        let parts = hidden.counts.map { "\(L("group_" + $0.group.key)) \($0.count)" }.joined(separator: " · ")
        return pasted ? parts : parts + "\n" + L("pressPaste")
    }

    func restoreOriginal() {
        guard let original else { return }
        write(original)
        remember(nil)
    }

    private func remember(_ items: [[NSPasteboard.PasteboardType: Data]]?) {
        forget?.cancel()
        original = items
        canRestore = items != nil
        guard items != nil else { return }
        // The original is held for two minutes, then dropped.
        let work = DispatchWorkItem { [weak self] in self?.original = nil; self?.canRestore = false }
        forget = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 120, execute: work)
    }

    private func snapshot(_ pasteboard: NSPasteboard) -> [[NSPasteboard.PasteboardType: Data]] {
        (pasteboard.pasteboardItems ?? []).map { item in
            Dictionary(uniqueKeysWithValues: item.types.compactMap { type in item.data(forType: type).map { (type, $0) } })
        }
    }

    private func write(_ items: [[NSPasteboard.PasteboardType: Data]]) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.writeObjects(items.map { entry in
            let item = NSPasteboardItem()
            for (type, data) in entry { item.setData(data, forType: type) }
            return item
        })
    }

    /// Presses ⌘V for the person. Needs the Accessibility permission.
    private func paste() {
        let source = CGEventSource(stateID: .combinedSessionState)
        // Keys the person is still holding (⌃ from the shortcut) must not leak into the paste.
        source?.setLocalEventsFilterDuringSuppressionState([.permitLocalMouseEvents, .permitSystemDefinedEvents], state: .eventSuppressionStateSuppressionInterval)
        let v = CGKeyCode(HotKey.keyV)
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: v, keyDown: down)
            event?.flags = .maskCommand
            event?.post(tap: .cgSessionEventTap)
        }
    }

    /// Switching "paste right away" on asks for the Accessibility permission, which macOS grants in System Settings.
    func setPasteRightAway(_ on: Bool) {
        objectWillChange.send()
        pasteRightAway = on
        if on && !AXIsProcessTrusted() {
            // kAXTrustedCheckOptionPrompt; the constant itself is not safe to use from Swift 6
            _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        }
    }
    var accessibilityMissing: Bool { pasteRightAway && !AXIsProcessTrusted() }

    // ---- open at login (System Settings ▸ General ▸ Login Items) ----
    var opensAtLogin: Bool {
        get { SMAppService.mainApp.status == .enabled }
        set {
            objectWillChange.send()
            do { try newValue ? SMAppService.mainApp.register() : SMAppService.mainApp.unregister() } catch { NSSound.beep() }
        }
    }

    // ---- updates ----

    /// Asks GitHub for the newest release. Only when the person clicks: the app never checks on its own.
    func checkForUpdates() {
        guard !checkingForUpdates else { return }
        checkingForUpdates = true
        updateMessage = L("updateChecking")
        updateLink = nil
        Task.detached {
            let update = Update.check()
            await MainActor.run {
                self.checkingForUpdates = false
                guard update.ok, let latest = update.latest else {
                    self.updateMessage = L("updateFailed")
                    return
                }
                if update.newer == true {
                    self.updateMessage = L("updateAvailable", latest, update.current)
                    self.updateLink = URL(string: update.url)
                } else {
                    self.updateMessage = L("upToDate", update.current)
                }
            }
        }
    }

    // ---- account ----

    /// Opens BetterPrivacy in the browser; the person signs in there and allows this app.
    func signIn() {
        guard !signingIn else { return }
        signingIn = true
        accountMessage = L("signInWaiting")
        Task.detached {
            let answer = Account.signIn(appName: "BetterPrivacy for Mac")
            await MainActor.run {
                self.signingIn = false
                if answer.ok, let credentials = answer.credentials {
                    self.connect(credentials)
                } else {
                    self.accountMessage = answer.error == "cancelled" ? L("signInCancelled") : L("signInFailed")
                }
            }
        }
    }

    /// Connects with an API key from betterprivacy.me/developers/keys instead.
    func useKey(_ key: String) {
        guard !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        connect(Account.credentials(apiKey: key))
    }

    private func connect(_ credentials: String) {
        Keychain.write(credentials)
        connected = true
        checkAccount()
        if connected {
            accountMessage = status.gate == .paid ? nil : L("planNotPaid", status.plan.isEmpty ? "free" : status.plan)
        }
    }

    func signOut() {
        Keychain.delete()
        connected = false
        accountMessage = nil
        // forget the plan, keep this month's count
        let check = Account.check(credentials: "", state: accountState)
        accountState = check.state
        status = Account.status(state: accountState)
    }

    /// Asks BetterPrivacy for the plan, waiting for the answer (at most 15 seconds).
    private func checkAccount() {
        guard let credentials = Keychain.read() else { return }
        apply(Account.check(credentials: credentials, state: accountState))
    }

    /// The same in the background: once a day, and when the window opens.
    func refreshAccount(force: Bool) {
        status = Account.status(state: accountState)
        guard connected, force || status.stale, let credentials = Keychain.read() else { return }
        let state = accountState
        Task.detached {
            let check = Account.check(credentials: credentials, state: state)
            await MainActor.run { self.apply(check, keepCount: true) }
        }
    }

    private func apply(_ check: Account.Check, keepCount: Bool = false) {
        if check.error == "rejected" {
            Keychain.delete()
            connected = false
            accountMessage = L("signedOutByServer")
        } else if !check.credentials.isEmpty, check.credentials != Keychain.read() {
            Keychain.write(check.credentials)       // a renewed sign-in
        }
        if check.ok || check.error == "rejected" {
            // The background check started from an older copy of the state: uses counted since then stay counted.
            accountState = keepCount ? merge(check.state) : check.state
        } else if check.error == "offline" {
            accountMessage = connected && status.gate != .paid ? L("offline") : accountMessage
        }
        status = Account.status(state: accountState)
    }

    private func merge(_ answered: String) -> String {
        guard var new = (try? JSONSerialization.jsonObject(with: Data(answered.utf8))) as? [String: Any],
              let old = (try? JSONSerialization.jsonObject(with: Data(accountState.utf8))) as? [String: Any],
              let data = { new["period"] = old["period"]; new["used"] = old["used"]; return try? JSONSerialization.data(withJSONObject: new) }()
        else { return answered }
        return String(decoding: data, as: UTF8.self)
    }
}
