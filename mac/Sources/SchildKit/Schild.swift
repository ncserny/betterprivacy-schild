// The Rust core (../core) as Swift types. Everything that finds or replaces personal data, counts the free
// allowance or talks to BetterPrivacy happens in Rust; this file only converts strings.
import CSchild
import Foundation

/// The groups a person can switch on and off. The raw value is the bit the core expects.
public enum Group: UInt32, CaseIterable, Identifiable {
    case names = 1, contact = 2, addresses = 4, numbers = 8, companies = 16, places = 32
    public var id: UInt32 { rawValue }
    public var key: String { String(describing: self) }
    /// Companies and places stay visible unless switched on: "a cover letter for Siemens in Munich" needs both.
    public static let defaults: UInt32 = 0b001111
}

public struct Hidden: Equatable {
    public let text: String
    public let total: Int
    /// Details per group, in the order of `Group.allCases`, without the empty ones.
    public let counts: [(group: Group, count: Int)]
    public static func == (a: Hidden, b: Hidden) -> Bool { a.text == b.text && a.total == b.total }
}

public enum HideError: Error, Equatable {
    case tooLong
    case model(String)
}

private func decode<T: Decodable>(_ raw: UnsafeMutablePointer<CChar>?, as type: T.Type) -> T? {
    guard let raw else { return nil }
    defer { schild_string_free(raw) }
    return try? JSONDecoder().decode(T.self, from: Data(String(cString: raw).utf8))
}

private func string(_ raw: UnsafeMutablePointer<CChar>?) -> String {
    guard let raw else { return "" }
    defer { schild_string_free(raw) }
    return String(cString: raw)
}

/// The Tarnkappe model. Loads on first use (about 0.2 s) and can be unloaded to give its memory back.
public final class Engine: @unchecked Sendable {
    private let pointer: OpaquePointer

    /// `modelDirectory` holds the files written by `cargo run -p schild-assets`.
    public init?(modelDirectory: URL) {
        let runtime = modelDirectory.appendingPathComponent("libonnxruntime.dylib")
        guard let p = schild_engine_new(modelDirectory.path, runtime.path) else { return nil }
        pointer = p
    }

    deinit { schild_engine_free(pointer) }

    private struct Answer: Decodable {
        let ok: Bool
        let text: String?
        let total: Int?
        let counts: [String: Int]?
        let error: String?
        let message: String?
    }

    /// Safe to call from any thread; calls run one at a time.
    public func hide(_ text: String, groups: UInt32) -> Result<Hidden, HideError> {
        // A C string ends at the first NUL, so one inside the text would cut it short.
        let clean = text.contains("\0") ? text.replacingOccurrences(of: "\0", with: "") : text
        guard let a = decode(schild_hide(pointer, clean, groups), as: Answer.self) else {
            return .failure(.model("no answer"))
        }
        guard a.ok, let hidden = a.text else {
            return .failure(a.error == "too_long" ? .tooLong : .model(a.message ?? ""))
        }
        let counts = Group.allCases.compactMap { g in (a.counts?[g.key]).flatMap { $0 > 0 ? (group: g, count: $0) : nil } }
        return .success(Hidden(text: hidden, total: a.total ?? 0, counts: counts))
    }

    public func unload() { schild_unload(pointer) }
}

/// "Check for updates": which release is the newest. Nothing is downloaded.
public struct Update: Decodable, Equatable {
    public let ok: Bool
    /// This app's version.
    public let current: String
    /// The newest release's version; nil when the check failed.
    public let latest: String?
    public let newer: Bool?
    /// The page to download the newest version from.
    public let url: String

    /// Asks GitHub. Blocks for up to 15 seconds.
    public static func check() -> Update {
        decode(schild_update_check(), as: Update.self) ?? Update(ok: false, current: "", latest: nil, newer: nil, url: "")
    }
}

/// The free monthly allowance and the BetterPrivacy account behind it.
public enum Account {
    public enum Gate: String, Decodable { case paid, free, limit }

    public struct Status: Decodable, Equatable {
        public let gate: Gate
        /// Free uses left this month.
        public let left: Int
        public let used: Int
        public let free: Int
        /// The plan BetterPrivacy last reported, "" when not connected.
        public let plan: String
        /// Time to ask BetterPrivacy again.
        public let stale: Bool
    }

    public struct Check: Decodable {
        public let ok: Bool
        /// "offline", "rejected", "cancelled" or "unexpected".
        public let error: String
        public let message: String
        public let state: String
        public let credentials: String
    }

    public struct SignIn: Decodable {
        public let ok: Bool
        public let credentials: String?
        public let error: String?
        public let message: String?
    }

    /// `state` is the string the app keeps in its settings, "" at first start.
    public static func status(state: String) -> Status {
        decode(schild_account_status(state), as: Status.self)
            ?? Status(gate: .limit, left: 0, used: 0, free: 0, plan: "", stale: false)
    }

    /// Counts one use and returns the state to store.
    public static func count(state: String) -> String { string(schild_account_count(state)) }

    /// Opens the sign-in page in the browser and waits for the person. Blocks for up to five minutes.
    public static func signIn(appName: String) -> SignIn {
        decode(schild_account_sign_in(appName), as: SignIn.self)
            ?? SignIn(ok: false, credentials: nil, error: "unexpected", message: nil)
    }

    /// Asks BetterPrivacy for the plan. Blocks for up to 15 seconds.
    public static func check(credentials: String, state: String) -> Check {
        decode(schild_account_check(credentials, state), as: Check.self)
            ?? Check(ok: false, error: "unexpected", message: "", state: state, credentials: credentials)
    }

    /// The credentials string for an API key from betterprivacy.me/developers/keys.
    public static func credentials(apiKey: String) -> String {
        let key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let data = (try? JSONSerialization.data(withJSONObject: ["api_key": key])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }
}
