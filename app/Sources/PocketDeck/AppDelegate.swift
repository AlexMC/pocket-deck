import AppKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, StatusMenuDelegate {
    private let host = HostProcess()
    private let hardware = HardwareMonitor()
    private let panel = PanelController()
    private let statusItem = StatusItemController()
    private let setup = SetupWindowController()
    private let pairing = PairingWindowController()
    private let systemCommands = SystemCommands()
    private let webPlugins = WebPlugins()
    private lazy var hotKey = HotKey { [weak self] in self?.panel.toggle() }
    private var signalSources: [any DispatchSourceSignal] = []
    private var lastSentHardware: (connected: Bool, useAnyway: Bool)?
    /// The role running now; nil until the user has chosen one.
    private var activeRole: Role?
    /// The setup window opened once for the current token after the station rejected it.
    private var rejectionHandled = false
    /// The profiles the station's host can show, as it last reported them.
    private(set) var profiles: [ChoosableProfile] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        // A dead host's stdin pipe must not kill the app.
        signal(SIGPIPE, SIG_IGN)
        // Route kill/Ctrl-C through normal termination so the host is stopped too.
        for signalNumber in [SIGTERM, SIGINT, SIGHUP] {
            signal(signalNumber, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
            source.setEventHandler {
                // Leave this main-queue block first: .terminateLater runs a nested run loop that
                // can't drain the main queue (the host's exit callbacks) from inside one of its blocks.
                RunLoop.main.perform {
                    MainActor.assumeIsolated { NSApp.terminate(nil) }
                }
            }
            source.resume()
            signalSources.append(source)
        }

        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
        Log.write("Pocket Deck \(version) starting")

        installMainMenu()
        panel.onUseAnyway = { [weak self] value in self?.setUseAnyway(value) }
        panel.onAttention = { [weak self] count, urgent in self?.statusItem.setAttention(count: count, urgent: urgent) }
        panel.onUnauthorized = { [weak self] in self?.stationRejectedToken() }
        statusItem.delegate = self
        setup.onStation = { [weak self] in self?.choseStation() }
        setup.onRemote = { [weak self] remoteHost in self?.choseRemote(remoteHost) }
        pairing.onNewCode = { [weak self] in self?.pairMac() }
        hotKey.register()

        hardware.onChange = { [weak self] in
            guard let self else { return }
            Log.write("Stream Deck+ \(hardware.connected ? "connected" : "disconnected")")
            sendHardware()
        }
        host.onLaunch = { [weak self] in self?.sendHardware(force: true) }
        host.onMessage = { [weak self] message in self?.handle(message) }
        // Pages connect to the host's port; a host that exited (and every relaunch follows an exit) took it with it.
        host.onExit = { [weak self] in self?.webPlugins.stopAll() }
        webPlugins.onFailure = { [weak self] uuid, error in
            self?.host.send(["type": "webPluginFailed", "uuid": uuid, "error": error])
        }

        if let role = Settings.role {
            run(role)
        } else {
            Log.write("no role chosen yet; opening setup")
            setup.show(choice: nil, host: nil, notice: nil, canCancel: false)
        }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme?.lowercased() == "pocketdeck" {
            guard activeRole == .station else {
                Log.write("ignoring \(url.absoluteString): plugins run on the Stream Deck Mac, not here")
                continue
            }
            host.send(["type": "openURL", "url": url.absoluteString], queueWhileDown: true)
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        host.stop { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        panel.saveFrame()
        Log.write("Pocket Deck quit")
    }

    // MARK: - Roles

    /// Starts what `role` needs and stops what it doesn't.
    private func run(_ role: Role) {
        activeRole = role
        Log.write(role == .remote ? "role: remote (station \(Settings.remoteHost ?? "not set"))" : "role: station")
        switch role {
        case .station:
            hardware.start()
            host.start()
        case .remote:
            host.stop {}
            hardware.stop()
            lastSentHardware = nil
            connectToStation()
        }
    }

    private func connectToStation() {
        guard let remoteHost = Settings.remoteHost, let station = StationAddress(remoteHost) else {
            Log.write("remote role without a station; opening setup")
            setup.show(choice: .remote, host: nil, notice: "Pair this Mac with your Stream Deck Mac.", canCancel: false)
            return
        }
        // Off the main thread: the Keychain may ask the user first (e.g. after an unsigned rebuild).
        Task {
            let token = await Task.detached { Keychain.token(for: remoteHost) }.value
            guard activeRole == .remote, Settings.remoteHost == remoteHost else { return }
            guard let token else {
                Log.write("no pairing token for \(remoteHost); opening setup")
                setup.show(choice: .remote, host: remoteHost, notice: "This Mac has no pairing for \(remoteHost). Pair it again.", canCancel: false)
                return
            }
            rejectionHandled = false
            Log.write("connecting to \(remoteHost) (\(station.socket))")
            panel.configure(PanelConfig(socket: station.socket, token: token, remote: true, station: remoteHost))
        }
    }

    private func choseStation() {
        if let remoteHost = Settings.remoteHost {
            Keychain.deleteToken(for: remoteHost)
            Settings.remoteHost = nil
        }
        Settings.role = .station
        if activeRole != .station { run(.station) }
    }

    /// Pairing succeeded: the token for `remoteHost` is in the Keychain.
    private func choseRemote(_ remoteHost: String) {
        if let previous = Settings.remoteHost, previous != remoteHost { Keychain.deleteToken(for: previous) }
        Settings.remoteHost = remoteHost
        Settings.role = .remote
        run(.remote)
    }

    private func stationRejectedToken() {
        guard activeRole == .remote, !rejectionHandled else { return }
        rejectionHandled = true
        let name = Settings.remoteHost ?? "The Stream Deck Mac"
        Log.write("\(name) rejected this Mac's pairing token; opening setup")
        setup.show(
            choice: .remote,
            host: Settings.remoteHost,
            notice: "\(name) no longer recognises this Mac. Pair it again: on the Stream Deck Mac, choose Pair a Mac… in the Pocket Deck menu.",
            canCancel: true
        )
    }

    // MARK: - Host messages

    private func handle(_ message: [String: Any]) {
        guard activeRole == .station else { return }
        switch message["type"] as? String {
        case "ready":
            guard let socket = message["socket"] as? String else { return }
            panel.configure(PanelConfig(socket: socket, token: nil, remote: false, station: "this Mac"))
        case "pairing":
            pairing.show(message)
        case "paired":
            pairing.paired(name: message["name"] as? String ?? "")
        case "profiles":
            profiles = (message["profiles"] as? [[String: Any]] ?? []).compactMap(ChoosableProfile.init)
        case "system":
            systemCommands.perform(message)
        case "webPlugin":
            webPlugins.handle(message)
        default:
            break
        }
    }

    private func sendHardware(force: Bool = false) {
        guard activeRole == .station else { return }
        let state = (connected: hardware.connected, useAnyway: Settings.useAnyway)
        if !force, let last = lastSentHardware, last == state { return }
        lastSentHardware = state
        host.send(["type": "hardware", "connected": state.connected, "useAnyway": state.useAnyway])
    }

    // MARK: - Menu

    var role: Role? { activeRole }
    var isPanelShown: Bool { panel.wantsVisible }
    var useAnyway: Bool { Settings.useAnyway }
    var skin: Skin { panel.skin }
    var opacity: CGFloat { panel.opacity }
    var displays: [DisplayChoice] { panel.displayChoices }
    var hostProblem: String? { activeRole == .station ? host.problem : nil }

    func togglePanel() {
        panel.toggle()
    }

    func setUseAnyway(_ value: Bool) {
        Settings.useAnyway = value
        sendHardware()
    }

    func setSkin(_ skin: Skin) {
        panel.requestSkin(skin)
    }

    func setOpacity(_ value: CGFloat) {
        panel.setOpacity(value)
    }

    func moveToDisplay(_ id: String) {
        panel.moveToDisplay(id)
    }

    /// Shows `id` or stops showing it: the host saves the choice and restarts with it, and the panel reconnects.
    func setProfile(_ id: String, shown: Bool) {
        var chosen = profiles.filter(\.shown).map(\.id).filter { $0 != id }
        if shown { chosen.append(id) }
        guard host.send(["type": "profiles", "ids": chosen]) else {
            showHostDownAlert("Can't change the profiles right now")
            return
        }
        Log.write("\(shown ? "showing" : "no longer showing") profile \(id)")
        profiles = profiles.map { profile in
            var profile = profile
            profile.shown = chosen.contains(profile.id)
            return profile
        }
    }

    func retryHost() {
        host.start()
    }

    func pairMac() {
        guard host.send(["type": "pair"]) else {
            showHostDownAlert("Can't pair a Mac right now")
            return
        }
    }

    func forgetPairedMacs() {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = "Forget all paired Macs?"
        alert.informativeText = "They stop showing this deck at once. To connect again, each one needs a new pairing code."
        alert.addButton(withTitle: "Forget")
        alert.addButton(withTitle: "Cancel")
        alert.buttons.first?.hasDestructiveAction = true
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        if host.send(["type": "forgetPaired"]) {
            Log.write("forgetting paired Macs")
        } else {
            showHostDownAlert("Can't forget paired Macs right now")
        }
    }

    func changeSetup() {
        setup.show(choice: activeRole, host: Settings.remoteHost, notice: nil, canCancel: activeRole != nil)
    }

    private func showHostDownAlert(_ title: String) {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = "Pocket Deck's host isn't running" + (host.problem.map { ": \($0)." } ?? ". Try again in a moment.")
        alert.runModal()
    }

    /// Hidden (menu bar app), but it routes ⌘C/⌘V/⌘A/⌘Z/⌘W to text fields and windows.
    private func installMainMenu() {
        let appItem = NSMenuItem()
        appItem.submenu = NSMenu(title: "Pocket Deck")

        let fileItem = NSMenuItem()
        let file = NSMenu(title: "File")
        file.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileItem.submenu = file

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit

        let menu = NSMenu()
        [appItem, fileItem, editItem].forEach(menu.addItem)
        NSApp.mainMenu = menu
    }
}
