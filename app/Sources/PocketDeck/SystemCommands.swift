import AppKit

/// One key of a Stream Deck Hotkey action: a macOS virtual key code and the modifiers held with it.
struct HotkeyKey {
    let keyCode: CGKeyCode
    let flags: CGEventFlags

    init?(_ object: [String: Any]) {
        guard let code = object["keyCode"] as? Int, let keyCode = CGKeyCode(exactly: code) else { return nil }
        self.keyCode = keyCode
        var flags: CGEventFlags = []
        if object["command"] as? Bool == true { flags.insert(.maskCommand) }
        if object["control"] as? Bool == true { flags.insert(.maskControl) }
        if object["option"] as? Bool == true { flags.insert(.maskAlternate) }
        if object["shift"] as? Bool == true { flags.insert(.maskShift) }
        self.flags = flags
    }
}

/// The media keys of a Mac keyboard, named as the host sends them.
enum MediaKey: String {
    case playPause, next, previous, stop, mute, volumeUp, volumeDown, brightnessUp, brightnessDown
    case fastForward, rewind, eject, keyboardBrightnessUp, keyboardBrightnessDown, keyboardBacklight

    /// The NX_KEYTYPE code from IOKit's ev_keymap.h.
    var code: Int {
        switch self {
        case .volumeUp: 0
        case .volumeDown: 1
        case .brightnessUp: 2
        case .brightnessDown: 3
        case .mute: 7
        case .eject: 14
        // Macs have no stop key; the play/pause key is the nearest thing a player listens to.
        case .playPause, .stop: 16
        case .next: 17
        case .previous: 18
        case .fastForward: 19
        case .rewind: 20
        case .keyboardBrightnessUp: 21
        case .keyboardBrightnessDown: 22
        case .keyboardBacklight: 23
        }
    }
}

/// What the host asks the app to do for Stream Deck's built-in actions, which need the window server.
enum SystemCommand {
    case hotkey([HotkeyKey])
    case text(String, enter: Bool)
    case media(MediaKey)
    case sleep

    init?(_ object: [String: Any]) {
        switch object["kind"] as? String {
        case "hotkey":
            guard let keys = object["keys"] as? [[String: Any]] else { return nil }
            self = .hotkey(keys.compactMap(HotkeyKey.init))
        case "text":
            guard let text = object["text"] as? String else { return nil }
            self = .text(text, enter: object["enter"] as? Bool ?? false)
        case "media":
            guard let name = object["key"] as? String, let key = MediaKey(rawValue: name) else { return nil }
            self = .media(key)
        case "sleep":
            self = .sleep
        default:
            return nil
        }
    }

    /// Posting keyboard events to other apps needs the Accessibility permission.
    var postsEvents: Bool {
        if case .sleep = self { return false }
        return true
    }
}

/// Performs the host's `system` commands: types hotkeys and text, presses media keys and sleeps the Mac.
@MainActor
final class SystemCommands {
    /// The Accessibility prompt is shown at most once per run, on the first command that needs it.
    private var askedForAccessibility = false

    func perform(_ message: [String: Any]) {
        guard let object = message["command"] as? [String: Any], let command = SystemCommand(object) else {
            Log.write("ignoring an unknown system command")
            return
        }
        if command.postsEvents, !isTrusted() { return }
        switch command {
        case .hotkey(let keys):
            for key in keys { press(key.keyCode, flags: key.flags) }
        case .text(let text, let enter):
            type(text)
            if enter { press(returnKey, flags: []) }
        case .media(let key):
            pressMedia(key)
        case .sleep:
            sleep()
        }
    }

    private let returnKey: CGKeyCode = 36
    /// CGEvent carries at most 20 UTF-16 units of text per event.
    private let unitsPerEvent = 20

    /// Untrusted commands are dropped rather than retried: a key typed seconds later, after the user
    /// answered the prompt, would land wherever focus happens to be by then.
    private func isTrusted() -> Bool {
        if AXIsProcessTrusted() { return true }
        if askedForAccessibility {
            Log.write("dropping a keyboard command: Pocket Deck has no Accessibility permission")
            return false
        }
        askedForAccessibility = true
        // The key's string value: the imported kAXTrustedCheckOptionPrompt is a mutable C global that Swift 6 rejects.
        let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        let trusted = AXIsProcessTrustedWithOptions(options)
        if !trusted {
            Log.write("dropping a keyboard command: Pocket Deck needs Accessibility permission to type hotkeys, text and media keys (asked once)")
        }
        return trusted
    }

    private func press(_ keyCode: CGKeyCode, flags: CGEventFlags) {
        let source = CGEventSource(stateID: .hidSystemState)
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: down) else { continue }
            // Set outright so modifiers the user happens to hold don't join the shortcut.
            event.flags = flags
            event.post(tap: .cghidEventTap)
        }
    }

    /// Line breaks become Return presses: apps ignore a newline sent as typed text.
    private func type(_ text: String) {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
        for (index, line) in lines.enumerated() {
            if index > 0 { press(returnKey, flags: []) }
            for chunk in chunks(of: line) { typeChunk(chunk) }
        }
    }

    /// Splits at scalar boundaries so a surrogate pair never straddles two events.
    private func chunks(of text: Substring) -> [[UniChar]] {
        var chunks: [[UniChar]] = []
        var current: [UniChar] = []
        for scalar in text.unicodeScalars {
            let units = Array(String(scalar).utf16)
            if current.count + units.count > unitsPerEvent {
                chunks.append(current)
                current = []
            }
            current += units
        }
        if !current.isEmpty { chunks.append(current) }
        return chunks
    }

    private func typeChunk(_ units: [UniChar]) {
        let source = CGEventSource(stateID: .hidSystemState)
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down) else { continue }
            event.flags = []
            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            event.post(tap: .cghidEventTap)
        }
    }

    /// Media keys are NSSystemDefined events (subtype 8, NX_SUBTYPE_AUX_CONTROL_BUTTONS): data1 holds
    /// the key code in its high 16 bits and NX_KEYDOWN (0xa) or NX_KEYUP (0xb) in the next byte.
    private func pressMedia(_ key: MediaKey) {
        for state in [0xa, 0xb] {
            let event = NSEvent.otherEvent(
                with: .systemDefined,
                location: .zero,
                modifierFlags: NSEvent.ModifierFlags(rawValue: UInt(state << 8)),
                timestamp: 0,
                windowNumber: 0,
                context: nil,
                subtype: 8,
                data1: key.code << 16 | state << 8,
                data2: -1
            )
            event?.cgEvent?.post(tap: .cghidEventTap)
        }
    }

    /// `pmset sleepnow` sleeps the Mac without root, like the Apple menu's Sleep.
    private func sleep() {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/pmset")
        process.arguments = ["sleepnow"]
        process.standardOutput = FileHandle.nullDevice
        process.terminationHandler = { process in
            if process.terminationStatus != 0 { Log.write("pmset sleepnow failed (status \(process.terminationStatus))") }
        }
        do {
            try process.run()
            Log.write("sleeping the Mac")
        } catch {
            Log.write("can't sleep the Mac: \(error.localizedDescription)")
        }
    }
}
