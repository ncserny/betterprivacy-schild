// A system-wide keyboard shortcut. Carbon's hot keys are still the way to do this on macOS: they need no
// Accessibility permission and the key press does not reach the app in front.
import Carbon.HIToolbox

final class HotKey {
    static let keyV = UInt32(kVK_ANSI_V)
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private let action: () -> Void

    init?(keyCode: UInt32, control: Bool = false, option: Bool = false, shift: Bool = false, command: Bool = false, action: @escaping () -> Void) {
        self.action = action
        var modifiers: UInt32 = 0
        if control { modifiers |= UInt32(controlKey) }
        if option { modifiers |= UInt32(optionKey) }
        if shift { modifiers |= UInt32(shiftKey) }
        if command { modifiers |= UInt32(cmdKey) }

        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let callback: EventHandlerUPP = { _, _, userData in
            guard let userData else { return noErr }
            Unmanaged<HotKey>.fromOpaque(userData).takeUnretainedValue().action()
            return noErr
        }
        guard InstallEventHandler(GetEventDispatcherTarget(), callback, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), &handler) == noErr else { return nil }
        let id = EventHotKeyID(signature: OSType(0x4250_5348), id: 1)   // "BPSH"
        guard RegisterEventHotKey(keyCode, modifiers, id, GetEventDispatcherTarget(), 0, &ref) == noErr, ref != nil else {
            if let handler { RemoveEventHandler(handler) }
            return nil     // another app holds the shortcut
        }
    }

    deinit {
        if let ref { UnregisterEventHotKey(ref) }
        if let handler { RemoveEventHandler(handler) }
    }
}
