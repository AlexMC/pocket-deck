import Foundation

/// What this Mac does: runs the plugins for its own Stream Deck, or shows another Mac's panel.
enum Role: String {
    /// "This Mac has the Stream Deck": runs the host and the plugins.
    case station
    /// "Connect to my Stream Deck Mac": shows the station's panel over Tailscale.
    case remote
}

/// The app's preferences in UserDefaults.
enum Settings {
    private static let roleKey = "role"
    private static let remoteHostKey = "remoteHost"
    private static let useAnywayKey = "useWhileStreamDeckConnected"

    /// Nil until the user has chosen in the setup window.
    static var role: Role? {
        get { UserDefaults.standard.string(forKey: roleKey).flatMap(Role.init(rawValue:)) }
        set { UserDefaults.standard.set(newValue?.rawValue, forKey: roleKey) }
    }

    /// The station's Tailscale name or IP, with ":<port>" when not the default (remote role).
    static var remoteHost: String? {
        get { UserDefaults.standard.string(forKey: remoteHostKey).flatMap { $0.isEmpty ? nil : $0 } }
        set { UserDefaults.standard.set(newValue, forKey: remoteHostKey) }
    }

    /// "Use while Stream Deck+ is connected" (station role).
    static var useAnyway: Bool {
        get { UserDefaults.standard.bool(forKey: useAnywayKey) }
        set { UserDefaults.standard.set(newValue, forKey: useAnywayKey) }
    }
}
