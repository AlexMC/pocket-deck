import Carbon

/// Global ⌃⌥Space via Carbon's RegisterEventHotKey (no accessibility permission needed).
@MainActor
final class HotKey {
    fileprivate let action: () -> Void
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?

    init(action: @escaping () -> Void) {
        self.action = action
    }

    func register() {
        var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        var status = InstallEventHandler(GetApplicationEventTarget(), hotKeyPressed, 1, &eventType, refcon, &handler)
        if status != noErr { Log.write("installing the hotkey handler failed: \(status)") }

        let id = EventHotKeyID(signature: OSType(0x504B_4443), id: 1) // 'PKDC'
        status = RegisterEventHotKey(UInt32(kVK_Space), UInt32(controlKey | optionKey), id, GetApplicationEventTarget(), 0, &hotKey)
        if status != noErr { Log.write("registering ⌃⌥Space failed: \(status)") }
    }
}

private func hotKeyPressed(_ call: EventHandlerCallRef?, _ event: EventRef?, _ refcon: UnsafeMutableRawPointer?) -> OSStatus {
    guard let refcon else { return OSStatus(eventNotHandledErr) }
    let hotKey = Unmanaged<HotKey>.fromOpaque(refcon).takeUnretainedValue()
    MainActor.assumeIsolated { hotKey.action() }
    return noErr
}
