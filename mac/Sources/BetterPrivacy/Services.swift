// The Services menu: select text in any app, choose Services ▸ Hide Personal Data, and the selection is replaced.
// Declared under NSServices in Info.plist.
import AppKit

@MainActor
final class ServiceProvider: NSObject {
    @objc func hidePersonalData(_ pasteboard: NSPasteboard, userData: String, error: AutoreleasingUnsafeMutablePointer<NSString>) {
        guard let text = pasteboard.string(forType: .string), !text.isEmpty else { return }
        switch Shield.shared.hideNow(text) {
        case .hidden(let hidden):
            pasteboard.clearContents()
            pasteboard.setString(hidden.text, forType: .string)
        case .nothing:
            break                         // the selection stays as it is
        case .limit:
            error.pointee = L("limitTitle") as NSString
        case .failed(let message):
            error.pointee = message as NSString
        }
    }
}
