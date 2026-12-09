import AppKit
import WebKit

/// Borderless, non-activating floating panel: it can become key for keyboard shortcuts
/// without making Pocket Deck the active app.
final class DeckPanel: NSPanel {
    /// How a drag-region drag moves a skin's window.
    enum SkinDrag {
        /// The skin's anchor fixes it: the press goes to the page.
        case fixed
        /// Up and down only (the `right` anchor).
        case vertical
        case free
    }

    /// Rects in content-view coordinates (top-left origin, points) where a mouse-down drags the panel.
    var dragRegions: [CGRect] = []
    /// nil for the deck, which uses the system's window drag.
    var skinDrag: SkinDrag?
    /// A skin drag ended having moved the window.
    var onSkinDragEnd: (() -> Void)?
    /// Skins are placed exactly, the notch one over the menu bar; the deck lets AppKit constrain it.
    var keepsFrameAsSet = false

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    // Intercept here rather than in the web view so the page's internal hit-testing can't swallow it.
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown, isInDragRegion(event) {
            switch skinDrag {
            case nil:
                performDrag(with: event)
                return
            case .vertical?:
                trackSkinDrag(vertical: true)
                return
            case .free?:
                trackSkinDrag(vertical: false)
                return
            case .fixed?:
                break
            }
        }
        super.sendEvent(event)
    }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        keepsFrameAsSet ? frameRect : super.constrainFrameRect(frameRect, to: screen)
    }

    private func isInDragRegion(_ event: NSEvent) -> Bool {
        guard !dragRegions.isEmpty, let view = contentView else { return false }
        let point = view.convert(event.locationInWindow, from: nil)
        let topLeft = CGPoint(x: point.x, y: view.isFlipped ? point.y : view.bounds.height - point.y)
        return dragRegions.contains { $0.contains(topLeft) }
    }

    /// Follows the pointer until the button is released, kept inside the visible frame of the screen under the
    /// pointer (free) or of the window's screen (vertical).
    private func trackSkinDrag(vertical: Bool) {
        let start = NSEvent.mouseLocation
        let origin = frame.origin
        var moved = false
        while let event = nextEvent(matching: [.leftMouseDragged, .leftMouseUp]), event.type == .leftMouseDragged {
            let mouse = NSEvent.mouseLocation
            var target = CGRect(
                x: vertical ? origin.x : origin.x + mouse.x - start.x,
                y: origin.y + mouse.y - start.y,
                width: frame.width,
                height: frame.height
            )
            let pointerScreen = vertical ? nil : NSScreen.screens.first { $0.frame.contains(mouse) }
            if let bounds = (pointerScreen ?? screen ?? NSScreen.main)?.visibleFrame { target = Self.clamp(target, to: bounds) }
            guard target.origin != frame.origin else { continue }
            setFrameOrigin(target.origin)
            moved = true
        }
        if moved { onSkinDragEnd?() }
    }

    static func clamp(_ frame: CGRect, to bounds: CGRect) -> CGRect {
        var result = frame
        result.origin.x = max(bounds.minX, min(frame.minX, bounds.maxX - frame.width))
        // Too tall for the screen: keep the top visible.
        result.origin.y = min(bounds.maxY - frame.height, max(frame.minY, bounds.minY))
        return result
    }
}

/// How the panel looks: `deck` is the full panel; the others draw each key as a glance, in a window the UI sizes
/// and Swift places by `SkinAnchor`.
enum Skin: String, CaseIterable, Sendable {
    case deck, island, dock, rail, pills, halo, mini

    var title: String { rawValue.capitalized }

    /// The seven skins as menu items, `current` checked; each item's `representedObject` is the skin's name.
    @MainActor
    static func menuItems(checking current: Skin, target: AnyObject, action: Selector) -> [NSMenuItem] {
        allCases.map { skin in
            let item = NSMenuItem(title: skin.title, action: action, keyEquivalent: "")
            item.target = target
            item.representedObject = skin.rawValue
            item.state = skin == current ? .on : .off
            return item
        }
    }
}

enum SkinAnchor: String, Sendable {
    case notch, bottom, right, topRight, free

    var drag: DeckPanel.SkinDrag {
        switch self {
        case .right: .vertical
        case .free: .free
        case .notch, .bottom, .topRight: .fixed
        }
    }
}

/// A `skinLayout` message for a skin other than `deck`. Rects are in window points, top-left origin.
struct SkinLayout {
    /// What decides the window's frame; a layout with the same placement only moves the glass and hit rects.
    struct Placement: Equatable {
        var skin: Skin
        var anchor: SkinAnchor
        var size: CGSize
    }

    var placement: Placement
    /// nil: no native glass (the skin draws its own).
    var glass: (frame: CGRect, radius: CGFloat)?
    /// Where the window takes the mouse; elsewhere clicks go to what's behind it.
    var hit: [CGRect]
}

/// Where the user dragged each movable skin: UserDefaults `skinPositions`, skin name → window origin.
enum SkinPositions {
    private static let key = "skinPositions"

    static func origin(for skin: Skin) -> CGPoint? {
        guard let saved = UserDefaults.standard.dictionary(forKey: key)?[skin.rawValue] as? String else { return nil }
        return NSPointFromString(saved)
    }

    static func store(_ origin: CGPoint, for skin: Skin) {
        var positions = UserDefaults.standard.dictionary(forKey: key) ?? [:]
        positions[skin.rawValue] = NSStringFromPoint(origin)
        UserDefaults.standard.set(positions, forKey: key)
    }
}

/// Transparent web view where the first click acts even when the panel isn't key.
final class DeckWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// What the page gets as `window.pocketDeck`: where its deck lives.
struct PanelConfig: Equatable {
    /// `ws://…/ui`: the station's host.
    var socket: String
    /// The pairing token (remote role only).
    var token: String?
    var remote: Bool
    /// The station's name as shown to the user.
    var station: String

    /// `window.pocketDeck = {…};`, run before the page's own scripts. `preferences` is the stored panel
    /// preferences object, if any.
    fileprivate func script(preferences: [String: Any]?) -> String {
        var object: [String: Any] = ["socket": socket, "remote": remote, "station": station]
        if let token { object["token"] = token }
        if let preferences { object["preferences"] = preferences }
        let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{}".utf8)
        return "window.pocketDeck = \(String(decoding: data, as: UTF8.self));"
    }
}

/// The UI's panel preferences, kept per Mac in UserDefaults `panelPreferences` as a JSON string.
/// Opaque to Swift: the UI owns every field, its scale included.
enum PanelPreferences {
    private static let key = "panelPreferences"

    /// The stored object; also accepts a dictionary written by hand with `defaults write`.
    static var stored: [String: Any]? {
        switch UserDefaults.standard.object(forKey: key) {
        case let dictionary as [String: Any]:
            return dictionary
        case let string as String:
            return (try? JSONSerialization.jsonObject(with: Data(string.utf8))) as? [String: Any]
        default:
            return nil
        }
    }

    static func store(_ preferences: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: preferences, options: [.sortedKeys, .withoutEscapingSlashes]) else { return }
        UserDefaults.standard.set(String(decoding: data, as: UTF8.self), forKey: key)
    }
}

@MainActor
final class PanelController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    var onUseAnyway: ((Bool) -> Void)?
    var onAttention: ((_ count: Int, _ urgent: Bool) -> Void)?
    /// The station rejected this Mac's token.
    var onUnauthorized: (() -> Void)?

    /// Whether the user wants the panel shown; it only appears once the UI has drawn and sized itself.
    private(set) var wantsVisible = true
    /// The skin showing, from the UI's `skinLayout`; the deck until one arrives.
    private(set) var skin: Skin = .deck

    private let panel: DeckPanel
    private let webView: DeckWebView
    /// The native glass case: a sibling behind the full-window transparent web view. It fills the window for the
    /// deck; skins move it to their `glass` rect or hide it.
    private let glass: NSView
    private var config: PanelConfig?
    private var loaded = false
    /// The current skin's layout; nil for the deck.
    private var layout: SkinLayout?
    /// Polls the pointer against `layout.hit` while a skin other than the deck is visible.
    private var clickThroughTimer: Timer?
    /// The deck's case radius, from its last `resize`; restored when the deck comes back.
    private var deckRadius: CGFloat = defaultRadius

    /// The case's corner radius in points; replaced by the UI's on its first `resize`.
    private static let defaultRadius: CGFloat = 16

    /// The bundled UI: `Resources/ui`.
    private static let uiDirectory = Bundle.main.resourceURL?.appending(path: "ui", directoryHint: .isDirectory)

    private static let frameKey = "panelFrame"
    private static let defaultSize = CGSize(width: 420, height: 280)
    private static let margin: CGFloat = 16

    override init() {
        let bounds = CGRect(origin: .zero, size: Self.defaultSize)
        webView = DeckWebView(frame: bounds, configuration: WKWebViewConfiguration())
        panel = DeckPanel(
            contentRect: Self.restoredFrame(),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        glass = Self.makeGlass(frame: bounds)
        super.init()

        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        // Dark glass and dark form controls even when the Mac is in light mode.
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.delegate = self
        panel.onSkinDragEnd = { [weak self] in self?.skinDragEnded() }

        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
        webView.isInspectable = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]
        // The controller lives as long as the app, so the handler's strong reference is harmless.
        webView.configuration.userContentController.add(self, name: "pocket")

        let content = NSView(frame: bounds)
        content.addSubview(glass)
        content.addSubview(webView)
        panel.contentView = content

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(screensChanged),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )
    }

    /// NSGlassEffectView on macOS 26+, else a HUD-material visual effect view; it fills `frame` until a skin moves it.
    private static func makeGlass(frame: CGRect) -> NSView {
        let view: NSView
        if #available(macOS 26, *) {
            let glassView = NSGlassEffectView(frame: frame)
            // The UI tints the case itself; .regular is far too opaque under it.
            glassView.style = .clear
            glassView.cornerRadius = defaultRadius
            view = glassView
        } else {
            let effectView = NSVisualEffectView(frame: frame)
            effectView.material = .hudWindow
            effectView.blendingMode = .behindWindow
            effectView.state = .active
            effectView.wantsLayer = true
            effectView.layer?.cornerRadius = defaultRadius
            effectView.layer?.masksToBounds = true
            view = effectView
        }
        view.autoresizingMask = [.width, .height]
        return view
    }

    /// Loads the bundled UI with `config` injected; reloads only when it changed.
    func configure(_ config: PanelConfig) {
        guard config != self.config else { return }
        self.config = config
        load()
    }

    private func load() {
        guard let config, let directory = Self.uiDirectory else { return }
        let index = directory.appending(path: "index.html")
        guard FileManager.default.fileExists(atPath: index.path) else {
            Log.write("the panel UI is missing: \(index.path)")
            return
        }
        let controller = webView.configuration.userContentController
        controller.removeAllUserScripts()
        let preferences = PanelPreferences.stored
        controller.addUserScript(WKUserScript(source: config.script(preferences: preferences), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView.loadFileURL(index, allowingReadAccessTo: directory)
    }

    func show() {
        wantsVisible = true
        if loaded { panel.orderFrontRegardless() }
        updateClickThrough()
    }

    func hide() {
        wantsVisible = false
        panel.orderOut(nil)
        updateClickThrough()
    }

    func toggle() {
        wantsVisible ? hide() : show()
    }

    /// Keeps the deck's frame; skins place themselves.
    func saveFrame() {
        guard skin == .deck else { return }
        UserDefaults.standard.set(NSStringFromRect(panel.frame), forKey: Self.frameKey)
    }

    /// Asks the UI to switch to `skin`; it answers with `skinLayout`.
    func requestSkin(_ skin: Skin) {
        callNative("setSkin", skin.rawValue)
    }

    /// Calls `window.pocketDeckNative.<function>(argument)` in the page.
    private func callNative(_ function: String, _ argument: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: argument, options: [.fragmentsAllowed]) else { return }
        webView.evaluateJavaScript("window.pocketDeckNative?.\(function)(\(String(decoding: data, as: UTF8.self)));", completionHandler: nil)
    }

    // MARK: - Messages from the UI

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "resize":
            // Only the deck sizes the window this way; a skin's window is its `skinLayout` envelope.
            if let width = body["width"] as? Double, let height = body["height"] as? Double {
                if let radius = body["radius"] as? Double, radius.isFinite, radius >= 0 {
                    deckRadius = radius
                    if skin == .deck { setCornerRadius(radius) }
                }
                if skin == .deck { resize(to: CGSize(width: width, height: height)) }
            }
        case "skinLayout":
            guard let name = body["skin"] as? String, let skin = Skin(rawValue: name) else { return }
            if skin == .deck {
                showDeck()
            } else if let layout = Self.skinLayout(body, skin: skin) {
                apply(layout)
            }
        case "menu":
            let current = (body["skin"] as? String).flatMap(Skin.init(rawValue:)) ?? skin
            let profiles = ((body["profiles"] as? [[String: Any]]) ?? []).compactMap { profile -> MenuProfile? in
                guard let id = profile["id"] as? String, let title = profile["title"] as? String else { return nil }
                return MenuProfile(id: id, title: title, current: profile["current"] as? Bool ?? false)
            }
            // Outside the message callback: the menu runs its own tracking loop until it closes.
            Task { [weak self] in self?.popUpMenu(skin: current, profiles: profiles) }
        case "dragRegions":
            let rects = (body["rects"] as? [Any]) ?? []
            panel.dragRegions = rects.compactMap(Self.rect)
            // Sent after every render: the transparent content's outline may have changed.
            panel.invalidateShadow()
        case "preferences":
            if let preferences = body["preferences"] as? [String: Any] { PanelPreferences.store(preferences) }
        case "haptic":
            NSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)
        case "hide":
            hide()
        case "useAnyway":
            if let value = body["value"] as? Bool { onUseAnyway?(value) }
        case "attention":
            onAttention?(body["count"] as? Int ?? 0, body["urgent"] as? Bool ?? false)
        case "unauthorized":
            onUnauthorized?()
        default:
            break
        }
    }

    /// `{x, y, width, height}` in points.
    private static func rect(_ value: Any) -> CGRect? {
        guard let rect = value as? [String: Any],
              let x = rect["x"] as? Double, let y = rect["y"] as? Double,
              let width = rect["width"] as? Double, let height = rect["height"] as? Double else { return nil }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    /// A `skinLayout` for `skin` (not the deck); nil when malformed.
    private static func skinLayout(_ body: [String: Any], skin: Skin) -> SkinLayout? {
        guard let anchorName = body["anchor"] as? String, let anchor = SkinAnchor(rawValue: anchorName),
              let width = body["width"] as? Double, let height = body["height"] as? Double,
              width.isFinite, height.isFinite, width >= 1, height >= 1 else { return nil }
        var glass: (frame: CGRect, radius: CGFloat)?
        // JSON null arrives as NSNull: no glass.
        if let glassBody = body["glass"] as? [String: Any] {
            guard let frame = rect(glassBody), let radius = glassBody["radius"] as? Double, radius.isFinite, radius >= 0 else { return nil }
            glass = (frame, radius)
        }
        return SkinLayout(
            placement: SkinLayout.Placement(skin: skin, anchor: anchor, size: CGSize(width: width, height: height)),
            glass: glass,
            hit: ((body["hit"] as? [Any]) ?? []).compactMap(rect)
        )
    }

    private func setCornerRadius(_ radius: CGFloat) {
        if #available(macOS 26, *), let glassView = glass as? NSGlassEffectView {
            glassView.cornerRadius = radius
        } else {
            glass.layer?.cornerRadius = radius
        }
    }

    // MARK: - Skins

    /// Today's panel: its saved frame, glass filling the window, shadow, `.floating`, no click-through.
    /// Nothing to do when the deck is already showing (the UI sends this before every deck `resize` series).
    private func showDeck() {
        guard skin != .deck else { return }
        skin = .deck
        layout = nil
        updateClickThrough()
        panel.ignoresMouseEvents = false
        panel.skinDrag = nil
        panel.keepsFrameAsSet = false
        panel.level = .floating
        panel.hasShadow = true
        panel.setFrame(Self.restoredFrame(), display: true)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        glass.isHidden = false
        glass.frame = panel.contentView?.bounds ?? glass.frame
        glass.autoresizingMask = [.width, .height]
        setCornerRadius(deckRadius)
        CATransaction.commit()
        panel.invalidateShadow()
    }

    /// A skin's layout: a new skin, anchor or envelope size places the window; otherwise (every animation frame
    /// while the UI animates) only the glass and hit rects change.
    private func apply(_ layout: SkinLayout) {
        let placed = self.layout?.placement == layout.placement
        if skin == .deck, loaded { saveFrame() }
        skin = layout.placement.skin
        self.layout = layout
        if !placed {
            panel.skinDrag = layout.placement.anchor.drag
            panel.keepsFrameAsSet = true
            panel.level = layout.placement.anchor == .notch ? .statusBar : .floating
            panel.hasShadow = false
            glass.autoresizingMask = []
            panel.setFrame(frame(for: layout.placement), display: true)
        }
        placeGlass(layout.glass)
        if !loaded {
            loaded = true
            if wantsVisible { panel.orderFrontRegardless() }
        }
        updateClickThrough()
    }

    /// Moves the glass to `glass` (top-left window points) at once; hides it for nil.
    private func placeGlass(_ glass: (frame: CGRect, radius: CGFloat)?) {
        guard let glass else {
            self.glass.isHidden = true
            return
        }
        let height = panel.contentView?.bounds.height ?? panel.frame.height
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        self.glass.isHidden = false
        self.glass.frame = CGRect(x: glass.frame.minX, y: height - glass.frame.maxY, width: glass.frame.width, height: glass.frame.height)
        setCornerRadius(glass.radius)
        CATransaction.commit()
    }

    /// The window's frame for a skin, on the panel's screen (else the main screen; for a `free` skin, the screen
    /// its saved position is on).
    private func frame(for placement: SkinLayout.Placement) -> CGRect {
        let size = placement.size
        let saved = SkinPositions.origin(for: placement.skin)
        let savedScreen = placement.anchor == .free
            ? saved.flatMap { origin in NSScreen.screens.first { $0.visibleFrame.intersects(CGRect(origin: origin, size: size)) } }
            : nil
        guard let screen = savedScreen ?? panel.screen ?? NSScreen.main else { return CGRect(origin: panel.frame.origin, size: size) }
        let visible = screen.visibleFrame
        switch placement.anchor {
        case .notch:
            return CGRect(x: screen.frame.midX - size.width / 2, y: screen.frame.maxY - size.height, width: size.width, height: size.height)
        case .bottom:
            return CGRect(x: visible.midX - size.width / 2, y: visible.minY, width: size.width, height: size.height)
        case .right:
            let y = saved?.y ?? visible.midY - size.height / 2
            return DeckPanel.clamp(CGRect(x: visible.maxX - size.width, y: y, width: size.width, height: size.height), to: visible)
        case .topRight:
            return CGRect(x: visible.maxX - size.width, y: visible.maxY - size.height, width: size.width, height: size.height)
        case .free:
            return DeckPanel.clamp(CGRect(origin: saved ?? visible.origin, size: size), to: visible)
        }
    }

    private func skinDragEnded() {
        guard skin != .deck else { return }
        SkinPositions.store(panel.frame.origin, for: skin)
    }

    // MARK: - Click-through

    /// Polls while a skin other than the deck is on screen; stopped for the deck and while hidden.
    private func updateClickThrough() {
        let wanted = skin != .deck && panel.isVisible
        if wanted, clickThroughTimer == nil {
            let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.trackPointer() }
            }
            // .common: keep tracking during menus and drags.
            RunLoop.main.add(timer, forMode: .common)
            clickThroughTimer = timer
            trackPointer()
        } else if !wanted, let timer = clickThroughTimer {
            timer.invalidate()
            clickThroughTimer = nil
        }
    }

    /// The window takes the mouse only while the pointer is over one of the skin's hit rects.
    private func trackPointer() {
        guard let layout else { return }
        let mouse = NSEvent.mouseLocation
        let frame = panel.frame
        let point = CGPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y)
        let ignore = !layout.hit.contains { $0.contains(point) }
        guard ignore != panel.ignoresMouseEvents else { return }
        if ignore {
            // A press that began on the skin keeps its events until released (a drag that strays outside).
            guard NSEvent.pressedMouseButtons == 0 else { return }
            // The page sees the pointer leave first; once the window ignores the mouse it gets no more events,
            // and its hover state would stick.
            sendPointer(at: mouse, leftWindow: !frame.contains(mouse))
            panel.ignoresMouseEvents = true
        } else {
            panel.ignoresMouseEvents = false
            // Hover shows at once, without waiting for the next move.
            sendPointer(at: mouse, leftWindow: false)
        }
    }

    /// Tells the web view where the pointer is: a move inside the window, or an exit when it has left it.
    private func sendPointer(at mouse: CGPoint, leftWindow: Bool) {
        let location = panel.convertPoint(fromScreen: mouse)
        let timestamp = ProcessInfo.processInfo.systemUptime
        if leftWindow {
            guard let event = NSEvent.enterExitEvent(
                with: .mouseExited, location: location, modifierFlags: NSEvent.modifierFlags, timestamp: timestamp,
                windowNumber: panel.windowNumber, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil
            ) else { return }
            webView.mouseExited(with: event)
        } else {
            guard let event = NSEvent.mouseEvent(
                with: .mouseMoved, location: location, modifierFlags: NSEvent.modifierFlags, timestamp: timestamp,
                windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0
            ) else { return }
            webView.mouseMoved(with: event)
        }
    }

    // MARK: - Skin menu

    private struct MenuProfile: Sendable {
        var id: String
        var title: String
        var current: Bool
    }

    /// The skins' right-click menu, at the pointer: profiles, skins, Hide.
    private func popUpMenu(skin current: Skin, profiles: [MenuProfile]) {
        let menu = NSMenu()
        menu.autoenablesItems = false
        for profile in profiles {
            let item = NSMenuItem(title: profile.title, action: #selector(pickProfile(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = profile.id
            item.state = profile.current ? .on : .off
            menu.addItem(item)
        }
        if !profiles.isEmpty { menu.addItem(.separator()) }
        Skin.menuItems(checking: current, target: self, action: #selector(pickSkin(_:))).forEach(menu.addItem)
        menu.addItem(.separator())
        let hideItem = NSMenuItem(title: "Hide Pocket Deck", action: #selector(hideFromMenu), keyEquivalent: "")
        hideItem.target = self
        menu.addItem(hideItem)
        menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
    }

    @objc private func pickProfile(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String else { return }
        callNative("setProfile", id)
    }

    @objc private func pickSkin(_ item: NSMenuItem) {
        guard let name = item.representedObject as? String, let skin = Skin(rawValue: name) else { return }
        requestSkin(skin)
    }

    @objc private func hideFromMenu() {
        hide()
    }

    // MARK: - Geometry

    private func resize(to size: CGSize) {
        guard size.width.isFinite, size.height.isFinite, size.width >= 1, size.height >= 1 else { return }
        let current = panel.frame
        let screen = panel.screen ?? NSScreen.main
        // Keep the corner nearest the screen's corner fixed: top-right on the right half, else top-left.
        let keepRight = screen.map { current.midX > $0.frame.midX } ?? false
        var target = CGRect(
            x: keepRight ? current.maxX - size.width : current.minX,
            y: current.maxY - size.height,
            width: size.width,
            height: size.height
        )
        if let screen { target = DeckPanel.clamp(target, to: screen.visibleFrame) }

        // The first size from the UI: the panel appears already at it, instead of growing from a placeholder.
        // Hidden panels (not yet shown, or hidden by the user) just take the new frame.
        guard panel.isVisible else {
            if target != current { panel.setFrame(target, display: false) }
            if !loaded {
                loaded = true
                if wantsVisible { panel.orderFrontRegardless() }
            }
            return
        }
        guard target != current else { return }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.25
            context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            panel.animator().setFrame(target, display: true)
        } completionHandler: { [weak self] in
            MainActor.assumeIsolated { self?.panel.invalidateShadow() }
        }
    }

    @objc private func screensChanged() {
        if let layout {
            panel.setFrame(frame(for: layout.placement), display: true)
            return
        }
        let screen = panel.screen ?? NSScreen.main
        guard let screen else { return }
        let clamped = DeckPanel.clamp(panel.frame, to: screen.visibleFrame)
        if clamped != panel.frame { panel.setFrame(clamped, display: true) }
    }

    /// The saved frame if it still lies on a screen, else the top-right of the main screen.
    private static func restoredFrame() -> CGRect {
        if let saved = UserDefaults.standard.string(forKey: frameKey) {
            let frame = NSRectFromString(saved)
            if let screen = NSScreen.screens.first(where: { $0.visibleFrame.intersects(frame) }), frame.width > 0 {
                return DeckPanel.clamp(frame, to: screen.visibleFrame)
            }
        }
        let visible = NSScreen.main?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
        return CGRect(
            x: visible.maxX - defaultSize.width - margin,
            y: visible.maxY - defaultSize.height - margin,
            width: defaultSize.width,
            height: defaultSize.height
        )
    }

    func windowDidMove(_ notification: Notification) {
        saveFrame()
    }

    func windowDidResize(_ notification: Notification) {
        saveFrame()
    }

    // MARK: - Navigation

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Log.write("panel UI loaded (\(config?.remote == true ? "station \(config?.station ?? "")" : "this Mac"))")
        panel.invalidateShadow()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        Log.write("loading the UI failed: \(error.localizedDescription)")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.write("web content process ended; reloading the UI")
        load()
    }

    /// Only the bundled UI loads in the panel; any other link opens in the default browser.
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url,
              navigationAction.targetFrame?.isMainFrame ?? true,
              !isUIPage(url) else {
            decisionHandler(.allow)
            return
        }
        NSWorkspace.shared.open(url)
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url { NSWorkspace.shared.open(url) }
        return nil
    }

    private func isUIPage(_ url: URL) -> Bool {
        if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { return true }
        guard url.isFileURL, let directory = Self.uiDirectory else { return false }
        return url.standardizedFileURL.path.hasPrefix(directory.standardizedFileURL.path + "/")
    }
}
