// The window under the menu bar icon.
import SchildKit
import SwiftUI

struct MenuView: View {
    @EnvironmentObject private var shield: Shield
    @State private var sample = ""
    @State private var result: String?
    @State private var apiKey = ""
    @State private var showKey = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 28, height: 28)
                Text("BetterPrivacy").font(.headline)
                Spacer()
                Text("⌃⌘V").font(.system(.body, design: .rounded)).foregroundStyle(.secondary)
                    .help(L("shortcutHelp"))
            }
            Text(shield.hotKeyRegistered ? L("intro") : L("shortcutTaken")).font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if shield.canRestore {
                Button(L("restore")) { shield.restoreOriginal() }
            }

            Divider()
            section(L("whatToHide")) {
                LazyVGrid(columns: [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)], alignment: .leading, spacing: 6) {
                    ForEach(SchildKit.Group.allCases) { group in
                        Toggle(L("group_" + group.key), isOn: Binding(get: { shield.isOn(group) }, set: { shield.set(group, $0) }))
                    }
                }
            }

            Divider()
            Toggle(L("pasteRightAway"), isOn: Binding(get: { shield.pasteRightAway }, set: { shield.setPasteRightAway($0) }))
            if shield.accessibilityMissing {
                Text(L("accessibilityHint")).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            }
            Toggle(L("openAtLogin"), isOn: Binding(get: { shield.opensAtLogin }, set: { shield.opensAtLogin = $0 }))

            Divider()
            section(L("tryIt")) {
                TextField(L("tryPlaceholder"), text: $sample, axis: .vertical).lineLimit(2...4).textFieldStyle(.roundedBorder)
                HStack {
                    Button(L("tryButton")) { tryIt() }.disabled(sample.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    if let result, result != L("nothingFound"), result != L("failed") {
                        Button(L("copy")) {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(result, forType: .string)
                        }
                    }
                }
                if let result {
                    Text(result).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(8)
                        .background(.quaternary, in: RoundedRectangle(cornerRadius: 6))
                }
            }

            Divider()
            account

            Divider()
            HStack(alignment: .firstTextBaseline) {
                Button(L("checkUpdates")) { shield.checkForUpdates() }.buttonStyle(.link).disabled(shield.checkingForUpdates)
                if let message = shield.updateMessage {
                    Text(message).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if let link = shield.updateLink {
                    Link(L("updateDownload"), destination: link)
                }
            }

            Divider()
            HStack {
                Text(L("local")).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button(L("quit")) { NSApp.terminate(nil) }.keyboardShortcut("q")
            }
        }
        .toggleStyle(.checkbox)
        .padding(14)
        .frame(width: 340)
        .onAppear { shield.refreshAccount(force: false) }
    }

    @ViewBuilder private var account: some View {
        section(L("account")) {
            Text(allowance).font(.callout).fixedSize(horizontal: false, vertical: true)
            if shield.status.gate != .paid {
                ProgressView(value: Double(shield.status.used), total: Double(max(shield.status.free, 1)))
                    .tint(shield.status.gate == .limit ? .orange : .accentColor)
            }
            Text(L("statTotal", shield.hiddenTotal)).font(.caption).foregroundStyle(.secondary)
            if let message = shield.accountMessage {
                Text(message).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if shield.connected {
                HStack {
                    if shield.status.gate != .paid {
                        Link(L("seePlans"), destination: URL(string: "https://betterprivacy.me/developers?utm_source=mac-app")!)
                    }
                    Spacer()
                    Button(L("signOut")) { shield.signOut() }
                }
            } else {
                HStack {
                    Button(L("signIn")) { shield.signIn() }.disabled(shield.signingIn)
                        .keyboardShortcut(shield.status.gate == .limit ? .defaultAction : nil)
                    Button(L("useKey")) { showKey.toggle() }.buttonStyle(.link)
                }
                if showKey {
                    HStack {
                        SecureField(L("keyPlaceholder"), text: $apiKey).textFieldStyle(.roundedBorder)
                        Button(L("connect")) { shield.useKey(apiKey); apiKey = "" }.disabled(apiKey.isEmpty)
                    }
                }
            }
        }
    }

    private var allowance: String {
        switch shield.status.gate {
        case .paid: return L("planPaid", shield.status.plan)
        case .free: return L("freeLeft", shield.status.left, shield.status.free)
        case .limit: return L("limitBody", shield.status.free)
        }
    }

    private func tryIt() {
        switch shield.hideNow(sample, counts: false) {
        case .hidden(let hidden): result = hidden.text
        case .nothing: result = L("nothingFound")
        case .limit: result = nil
        case .failed(let message): result = message
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            content()
        }
    }
}
