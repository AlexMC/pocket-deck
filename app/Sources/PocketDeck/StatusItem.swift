import AppKit
import ServiceManagement

/// A plugin the station's host can run, and whether it hosts it.
struct HostablePlugin: Equatable {
    let uuid: String
    let name: String
    var hosted: Bool

    init?(_ object: [String: Any]) {
        guard let uuid = object["uuid"] as? String, let name = object["name"] as? String else { return nil }
        self.uuid = uuid
        self.name = name
        hosted = object["hosted"] as? Bool ?? false
    }
}

/// What the menu bar menu reads and does.
@MainActor
protocol StatusMenuDelegate: AnyObject {
    var role: Role? { get }
    var isPanelShown: Bool { get }
    var useAnyway: Bool { get }
    /// The panel's skin, as the UI last reported it.
    var skin: Skin { get }
    /// Why the station's host can't run (shown in the menu), if it can't.
    var hostProblem: String? { get }
    /// The installed plugins the station's host can run, as it last reported them.
    var plugins: [HostablePlugin] { get }
    func togglePanel()
    func setUseAnyway(_ value: Bool)
    func setSkin(_ skin: Skin)
    func setPlugin(_ uuid: String, hosted: Bool)
    func retryHost()
    func pairMac()
    func forgetPairedMacs()
    func changeSetup()
}

/// Menu bar icon with the deck-attention count, and the app's menu.
@MainActor
final class StatusItemController: NSObject, NSMenuDelegate {
    weak var delegate: StatusMenuDelegate?

    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private let problemItem = NSMenuItem(title: "", action: #selector(retryHost), keyEquivalent: "")
    private let stationItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let toggleItem = NSMenuItem(title: "Show Pocket Deck", action: #selector(toggle), keyEquivalent: " ")
    private let skinItem = NSMenuItem(title: "Skin", action: nil, keyEquivalent: "")
    private let pluginsItem = NSMenuItem(title: "Plugins", action: nil, keyEquivalent: "")
    private let useAnywayItem = NSMenuItem(title: "Use while Stream Deck+ is connected", action: #selector(toggleUseAnyway), keyEquivalent: "")
    private let pairItem = NSMenuItem(title: "Pair a Mac…", action: #selector(pairMac), keyEquivalent: "")
    private let forgetItem = NSMenuItem(title: "Forget Paired Macs…", action: #selector(forgetPairedMacs), keyEquivalent: "")
    private let setupItem = NSMenuItem(title: "Change Setup…", action: #selector(changeSetup), keyEquivalent: "")
    private let loginItem = NSMenuItem(title: "Open at Login", action: #selector(toggleOpenAtLogin), keyEquivalent: "")
    private let quitItem = NSMenuItem(title: "Quit Pocket Deck", action: #selector(quit), keyEquivalent: "q")

    override init() {
        super.init()
        if let button = item.button {
            let image = NSImage(systemSymbolName: "dial.medium", accessibilityDescription: "Pocket Deck")
            image?.isTemplate = true
            button.image = image
            button.imagePosition = .imageLeading
            button.toolTip = "Pocket Deck"
        }

        toggleItem.keyEquivalentModifierMask = [.control, .option]
        problemItem.image = NSImage(systemSymbolName: "exclamationmark.triangle.fill", accessibilityDescription: "Problem")
        stationItem.isEnabled = false
        for menuItem in [problemItem, toggleItem, useAnywayItem, pairItem, forgetItem, setupItem, loginItem, quitItem] {
            menuItem.target = self
        }
        menu.autoenablesItems = false
        menu.delegate = self
        item.menu = menu
        menuNeedsUpdate(menu)
    }

    func setAttention(count: Int, urgent: Bool) {
        guard let button = item.button else { return }
        button.title = count > 0 ? "\(count)" : ""
        button.contentTintColor = count > 0 && urgent ? .systemRed : nil
        button.toolTip = count > 0 ? "Pocket Deck: \(count) waiting" : "Pocket Deck"
    }

    /// Rebuilt on every open: the items depend on the role.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let role = delegate?.role

        switch role {
        case .station:
            if let problem = delegate?.hostProblem {
                problemItem.title = "\(problem) (click to retry)"
                menu.addItem(problemItem)
                menu.addItem(.separator())
            }
        case .remote:
            stationItem.title = "Stream Deck Mac: \(Settings.remoteHost ?? "not paired")"
            menu.addItem(stationItem)
            menu.addItem(.separator())
        case nil:
            break
        }

        if role != nil {
            toggleItem.title = delegate?.isPanelShown == true ? "Hide Pocket Deck" : "Show Pocket Deck"
            menu.addItem(toggleItem)
            let skins = NSMenu(title: "Skin")
            skins.autoenablesItems = false
            Skin.menuItems(checking: delegate?.skin ?? .deck, target: self, action: #selector(pickSkin(_:))).forEach(skins.addItem)
            skinItem.submenu = skins
            menu.addItem(skinItem)
        }
        if role == .station {
            pluginsItem.submenu = pluginsMenu()
            menu.addItem(pluginsItem)
            useAnywayItem.state = delegate?.useAnyway == true ? .on : .off
            menu.addItem(useAnywayItem)
            menu.addItem(.separator())
            menu.addItem(pairItem)
            menu.addItem(forgetItem)
        }
        if role != nil { menu.addItem(.separator()) }

        setupItem.title = role == nil ? "Set Up Pocket Deck…" : "Change Setup…"
        menu.addItem(setupItem)
        switch SMAppService.mainApp.status {
        case .enabled: loginItem.state = .on
        case .requiresApproval: loginItem.state = .mixed
        default: loginItem.state = .off
        }
        menu.addItem(loginItem)
        menu.addItem(.separator())
        menu.addItem(quitItem)
    }

    /// The installed plugins Pocket Deck can run, ticked when it hosts them; ticking one restarts the host with it.
    private func pluginsMenu() -> NSMenu {
        let submenu = NSMenu(title: "Plugins")
        submenu.autoenablesItems = false
        let plugins = delegate?.plugins ?? []
        for plugin in plugins {
            let item = NSMenuItem(title: plugin.name, action: #selector(togglePlugin(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = plugin.uuid
            item.state = plugin.hosted ? .on : .off
            submenu.addItem(item)
        }
        if plugins.isEmpty {
            let none = NSMenuItem(title: "No installed plugin can run here", action: nil, keyEquivalent: "")
            none.isEnabled = false
            submenu.addItem(none)
        }
        submenu.addItem(.separator())
        let note = NSMenuItem(title: "Plugins that run on Node and come with a Stream Deck+ profile", action: nil, keyEquivalent: "")
        note.isEnabled = false
        submenu.addItem(note)
        return submenu
    }

    @objc private func togglePlugin(_ item: NSMenuItem) {
        guard let uuid = item.representedObject as? String else { return }
        delegate?.setPlugin(uuid, hosted: item.state != .on)
    }

    @objc private func retryHost() {
        delegate?.retryHost()
    }

    @objc private func toggle() {
        delegate?.togglePanel()
    }

    @objc private func pickSkin(_ item: NSMenuItem) {
        guard let name = item.representedObject as? String, let skin = Skin(rawValue: name) else { return }
        delegate?.setSkin(skin)
    }

    @objc private func toggleUseAnyway() {
        guard let delegate else { return }
        delegate.setUseAnyway(!delegate.useAnyway)
    }

    @objc private func pairMac() {
        delegate?.pairMac()
    }

    @objc private func forgetPairedMacs() {
        delegate?.forgetPairedMacs()
    }

    @objc private func changeSetup() {
        delegate?.changeSetup()
    }

    @objc private func toggleOpenAtLogin() {
        let service = SMAppService.mainApp
        do {
            switch service.status {
            case .enabled:
                try service.unregister()
            case .requiresApproval:
                SMAppService.openSystemSettingsLoginItems()
            default:
                try service.register()
                if service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
            }
        } catch {
            Log.write("changing Open at Login failed: \(error.localizedDescription)")
        }
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }
}
