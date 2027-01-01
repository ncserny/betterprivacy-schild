// Notification Centre: what was hidden, with "Restore Original", and the notice that the free allowance is used up.
import AppKit
import UserNotifications

final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NSObject.isBundled ? Notifier() : Notifier(disabled: true)
    private let enabled: Bool
    private var asked = false

    private init(disabled: Bool = false) { enabled = !disabled }

    func start() {
        guard enabled else { return }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let restore = UNNotificationAction(identifier: "restore", title: L("restore"))
        let signIn = UNNotificationAction(identifier: "signin", title: L("signIn"), options: [.foreground])
        center.setNotificationCategories([
            UNNotificationCategory(identifier: "hidden", actions: [restore], intentIdentifiers: []),
            UNNotificationCategory(identifier: "limit", actions: [signIn], intentIdentifiers: []),
            UNNotificationCategory(identifier: "info", actions: [], intentIdentifiers: []),
        ])
    }

    func show(title: String, body: String, category: String = "info") {
        guard enabled else { return }
        let center = UNUserNotificationCenter.current()
        let post = {
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.categoryIdentifier = category
            // One notice at a time: a new one replaces the last.
            center.add(UNNotificationRequest(identifier: "betterprivacy", content: content, trigger: nil))
        }
        if asked { return post() }
        asked = true
        // macOS asks the person once; after that this returns at once.
        center.requestAuthorization(options: [.alert]) { _, _ in post() }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let action = response.actionIdentifier
        await MainActor.run {
            if action == "restore" { Shield.shared.restoreOriginal() }
            if action == "signin" { Shield.shared.signIn() }
        }
    }
}

extension NSObject {
    /// `swift run` starts the program without an app bundle, where Notification Centre is not available.
    static var isBundled: Bool { Bundle.main.bundleIdentifier != nil }
}

/// The app's texts: shared/strings.json, the same file the Windows app uses, in the person's language.
private let strings: [String: String] = {
    struct Table: Decodable { let languages: [String]; let strings: [String: [String]] }
    guard let url = Bundle.main.url(forResource: "strings", withExtension: "json") ?? Optional(URL(fileURLWithPath: "../shared/strings.json")),
          let data = try? Data(contentsOf: url), let table = try? JSONDecoder().decode(Table.self, from: data) else { return [:] }
    let wanted = Bundle.preferredLocalizations(from: table.languages, forPreferences: Locale.preferredLanguages).first ?? "en"
    let column = table.languages.firstIndex(of: wanted) ?? 0
    return table.strings.mapValues { $0[column] }
}()

/// A text in the person's language, with {0}, {1} filled in, and {shortcut} and {paste} as this system writes them.
func L(_ key: String, _ args: CustomStringConvertible...) -> String {
    var text = (strings[key] ?? key).replacingOccurrences(of: "{shortcut}", with: "⌃⌘V").replacingOccurrences(of: "{paste}", with: "⌘V")
    for (i, arg) in args.enumerated() {
        let value = (arg as? Int).map { $0.formatted() } ?? arg.description
        text = text.replacingOccurrences(of: "{\(i)}", with: value)
    }
    return text
}
