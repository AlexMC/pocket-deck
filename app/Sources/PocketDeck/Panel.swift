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
        /// Sideways only (the `bottom` and `top` anchors).
        case horizontal
        case free
    }

    /// Rects in content-view coordinates (top-left origin, points) where a mouse-down drags the panel.
    var dragRegions: [CGRect] = []
    /// nil for the deck, which uses the system's window drag.
    var skinDrag: SkinDrag?
    /// The part of a skin's window it draws in (top-left window points): what a drag keeps on screen. The rest of
    /// the window is room for hover states, and may go past the screen's edge. nil: the whole window.
    var dragShell: CGRect?
    /// The visible frame of the display a skin on a screen edge stays on while dragged.
    var edgeBounds: CGRect?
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
            case .fixed?:
                break
            case let drag?:
                trackSkinDrag(drag)
                return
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

    /// Follows the pointer until the button is released, its shell kept inside the visible frame of the screen under
    /// the pointer (free) or of its display (along an edge).
    private func trackSkinDrag(_ drag: SkinDrag) {
        let start = NSEvent.mouseLocation
        let origin = frame.origin
        var moved = false
        while let event = nextEvent(matching: [.leftMouseDragged, .leftMouseUp]), event.type == .leftMouseDragged {
            let mouse = NSEvent.mouseLocation
            var target = CGRect(
                x: drag == .vertical ? origin.x : origin.x + mouse.x - start.x,
                y: drag == .horizontal ? origin.y : origin.y + mouse.y - start.y,
                width: frame.width,
                height: frame.height
            )
            let bounds = drag == .free
                ? (NSScreen.screens.first { $0.frame.contains(mouse) } ?? screen)?.visibleFrame
                : edgeBounds ?? screen?.visibleFrame
            if let bounds { target = Self.clamp(target, keeping: dragShell, to: bounds) }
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

    /// `frame` moved so that `shell` (top-left window points) lies inside `bounds`; the whole frame without one.
    static func clamp(_ frame: CGRect, keeping shell: CGRect?, to bounds: CGRect) -> CGRect {
        guard let shell else { return clamp(frame, to: bounds) }
        let onScreen = CGRect(x: frame.minX + shell.minX, y: frame.maxY - shell.maxY, width: shell.width, height: shell.height)
        let kept = clamp(onScreen, to: bounds)
        return frame.offsetBy(dx: kept.minX - onScreen.minX, dy: kept.minY - onScreen.minY)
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
    /// `top`: the Pills, under the menu bar at the right until dragged anywhere.
    case notch, bottom, right, top, free

    var drag: DeckPanel.SkinDrag {
        switch self {
        case .right: .vertical
        case .bottom: .horizontal
        case .top, .free: .free
        case .notch: .fixed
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
    /// Where the window takes the mouse; elsewhere clicks go to what's behind it. The first is the skin's shell.
    var hit: [CGRect]
}

/// Where each skin was put, kept in UserDefaults `skinPlaces` (skin name → `display`, `offset`): the display chosen
/// for it or dragged to, and its window's origin from that display's visible frame, kept relative so the skin keeps
/// its place when moved to another display or when the displays are rearranged.
struct SkinPlace {
    var display: String?
    var offset: CGPoint?

    private static let key = "skinPlaces"

    static func of(_ skin: Skin) -> SkinPlace {
        let entry = UserDefaults.standard.dictionary(forKey: key)?[skin.rawValue] as? [String: String] ?? [:]
        return SkinPlace(display: entry["display"], offset: entry["offset"].map(NSPointFromString))
    }

    func store(for skin: Skin) {
        var places = UserDefaults.standard.dictionary(forKey: Self.key) ?? [:]
        var entry: [String: String] = [:]
        if let display { entry["display"] = display }
        if let offset { entry["offset"] = NSStringFromPoint(offset) }
        places[skin.rawValue] = entry
        UserDefaults.standard.set(places, forKey: Self.key)
    }
}

/// A display as the menus offer it.
struct DisplayChoice {
    var id: String
    var name: String
    var current: Bool
}

/// Displays by their UUID, which stays the same across restarts and reconnections (a display number doesn't).
@MainActor
enum Displays {
    static func id(of screen: NSScreen) -> String? {
        guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber,
              let uuid = CGDisplayCreateUUIDFromDisplayID(number.uint32Value)?.takeRetainedValue() else { return nil }
        return CFUUIDCreateString(nil, uuid) as String
    }

    static func screen(id: String) -> NSScreen? {
        NSScreen.screens.first { Self.id(of: $0) == id }
    }

    /// The connected displays by name (numbered when two share one), `current` marked; empty with only one, where
    /// there is nothing to choose.
    static func choices(current: NSScreen?) -> [DisplayChoice] {
        let screens = NSScreen.screens
        guard screens.count > 1 else { return [] }
        let currentID = current.flatMap(id(of:))
        var seen: [String: Int] = [:]
        return screens.compactMap { screen in
            guard let id = id(of: screen) else { return nil }
            let name = screen.localizedName
            seen[name, default: 0] += 1
            let count = seen[name] ?? 1
            return DisplayChoice(id: id, name: count > 1 ? "\(name) (\(count))" : name, current: id == currentID)
        }
    }

    /// The choices as menu items; each item's `representedObject` is the display's id.
    static func menuItems(_ choices: [DisplayChoice], target: AnyObject, action: Selector) -> [NSMenuItem] {
        choices.map { choice in
            let item = NSMenuItem(title: choice.name, action: action, keyEquivalent: "")
            item.target = target
            item.representedObject = choice.id
            item.state = choice.current ? .on : .off
            return item
        }
    }
}

/// How opaque the panel is while the pointer isn't on it (it's always fully opaque under the pointer): UserDefaults
/// `panelOpacity`, the same for the deck and every skin.
enum PanelOpacity {
    private static let key = "panelOpacity"
    static let choices: [CGFloat] = [1, 0.85, 0.7, 0.55, 0.4]

    static var stored: CGFloat {
        let value = UserDefaults.standard.double(forKey: key)
        return value > 0 && value <= 1 ? value : 1
    }

    static func store(_ value: CGFloat) {
        UserDefaults.standard.set(Double(value), forKey: key)
    }

    /// The choices as menu items, `current` checked; each item's `representedObject` is the opacity.
    @MainActor
    static func menuItems(checking current: CGFloat, target: AnyObject, action: Selector) -> [NSMenuItem] {
        choices.map { value in
            let item = NSMenuItem(title: "\(Int((value * 100).rounded()))%", action: action, keyEquivalent: "")
            item.target = target
            item.representedObject = value
            item.state = abs(value - current) < 0.001 ? .on : .off
            return item
        }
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
    /// Polls the pointer while the panel is visible and either a skin shows (against `layout.hit`, for click-through
    /// and hover) or the panel is see-through (for hover).
    private var pointerTimer: Timer?
    /// How opaque the panel is while the pointer isn't on it.
    private(set) var opacity = PanelOpacity.stored
    /// The alpha the panel is showing or fading to.
    private var shownAlpha: CGFloat = PanelOpacity.stored
    /// The display the current skin was placed on.
    private var placedDisplay: String?
    /// The panel's own menu is open: it stays fully opaque meanwhile.
    private var menuOpen = false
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
        panel.alphaValue = opacity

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
        updatePointerTracking()
    }

    func hide() {
        wantsVisible = false
        panel.orderOut(nil)
        updatePointerTracking()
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
        updatePointerTracking()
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
        // A skin with no display of its own appears where the panel is now.
        let here = currentScreen()
        if skin == .deck, loaded { saveFrame() }
        skin = layout.placement.skin
        self.layout = layout
        panel.dragShell = layout.hit.first
        if !placed {
            panel.skinDrag = layout.placement.anchor.drag
            panel.keepsFrameAsSet = true
            panel.level = layout.placement.anchor == .notch ? .statusBar : .floating
            panel.hasShadow = false
            glass.autoresizingMask = []
            position(layout, fallback: here)
        }
        placeGlass(layout.glass)
        if !loaded {
            loaded = true
            if wantsVisible { panel.orderFrontRegardless() }
        }
        updatePointerTracking()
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

    /// The display the panel is on: the current skin's, else the deck's window's.
    private func currentScreen() -> NSScreen? {
        if layout != nil, let screen = placedDisplay.flatMap(Displays.screen(id:)) { return screen }
        return panel.screen
    }

    /// Places the current skin's window on its display (else on `fallback`, else the main one).
    private func position(_ layout: SkinLayout, fallback: NSScreen?) {
        let size = layout.placement.size
        let place = SkinPlace.of(layout.placement.skin)
        guard let screen = place.display.flatMap(Displays.screen(id:)) ?? fallback ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        let offset = place.offset
        var frame: CGRect
        switch layout.placement.anchor {
        case .notch:
            frame = CGRect(x: screen.frame.midX - size.width / 2, y: screen.frame.maxY - size.height, width: size.width, height: size.height)
        case .bottom:
            frame = CGRect(x: offset.map { visible.minX + $0.x } ?? visible.midX - size.width / 2, y: visible.minY, width: size.width, height: size.height)
        case .top:
            frame = CGRect(
                x: offset.map { visible.minX + $0.x } ?? visible.maxX - size.width,
                y: offset.map { visible.minY + $0.y } ?? visible.maxY - size.height,
                width: size.width,
                height: size.height
            )
        case .right:
            frame = CGRect(x: visible.maxX - size.width, y: offset.map { visible.minY + $0.y } ?? visible.midY - size.height / 2, width: size.width, height: size.height)
        case .free:
            frame = CGRect(x: visible.minX + (offset?.x ?? 0), y: visible.minY + (offset?.y ?? 0), width: size.width, height: size.height)
        }
        // The notch's skin sits over the menu bar; the others keep their shell on the display.
        if layout.placement.anchor != .notch { frame = DeckPanel.clamp(frame, keeping: layout.hit.first, to: visible) }
        placedDisplay = Displays.id(of: screen)
        panel.edgeBounds = visible
        panel.setFrame(frame, display: true)
    }

    /// Keeps where the skin was dropped: on the display under its shell (dragged freely) or its own (along an edge).
    private func skinDragEnded() {
        guard skin != .deck, let layout else { return }
        var screen = currentScreen()
        if layout.placement.anchor.drag == .free, let shell = layout.hit.first {
            let centre = CGPoint(x: panel.frame.minX + shell.midX, y: panel.frame.maxY - shell.midY)
            screen = NSScreen.screens.first { $0.frame.contains(centre) } ?? screen
        }
        guard let screen else { return }
        if layout.placement.anchor == .top { turnRound(layout, on: screen) }
        placedDisplay = Displays.id(of: screen)
        panel.edgeBounds = screen.visibleFrame
        let visible = screen.visibleFrame
        SkinPlace(display: placedDisplay, offset: CGPoint(x: panel.frame.minX - visible.minX, y: panel.frame.minY - visible.minY)).store(for: skin)
    }

    /// The Pills grow away from the screen edges they're nearer: dropped past the middle, they turn round, sideways
    /// or upside down (the page pins them to the window's other side or end), and the window moves so they stay
    /// where they were dropped.
    private func turnRound(_ layout: SkinLayout, on screen: NSScreen) {
        guard let shell = layout.hit.first else { return }
        let size = layout.placement.size
        let visible = screen.visibleFrame
        var origin = panel.frame.origin

        let pinnedRight = size.width - shell.maxX <= shell.minX
        let shellX = origin.x + shell.minX
        let wantsRight = shellX + shell.width / 2 > visible.midX
        if wantsRight != pinnedRight {
            let inset = pinnedRight ? size.width - shell.maxX : shell.minX
            origin.x = wantsRight ? shellX + shell.width + inset - size.width : shellX - inset
            callNative("setAlign", wantsRight ? "right" : "left")
        }

        // Screen points: y grows upwards, and the shell's top in the window is `shell.minY` from the window's top.
        let pinnedBottom = size.height - shell.maxY <= shell.minY
        let shellTop = panel.frame.maxY - shell.minY
        let shellBottom = shellTop - shell.height
        let wantsBottom = shellBottom + shell.height / 2 < visible.midY
        if wantsBottom != pinnedBottom {
            let inset = pinnedBottom ? size.height - shell.maxY : shell.minY
            origin.y = wantsBottom ? shellBottom - inset : shellTop + inset - size.height
            callNative("setValign", wantsBottom ? "bottom" : "top")
        }
        if origin != panel.frame.origin { panel.setFrameOrigin(origin) }
    }

    /// Moves the current skin, or the deck, to display `id`; a skin keeps it as its own.
    func moveToDisplay(_ id: String) {
        guard let screen = Displays.screen(id: id) else { return }
        if let layout {
            var place = SkinPlace.of(skin)
            place.display = id
            place.store(for: skin)
            position(layout, fallback: screen)
            return
        }
        // The deck keeps its distance from the top-left of the screen.
        let from = (panel.screen ?? screen).visibleFrame
        let to = screen.visibleFrame
        let frame = panel.frame
        let moved = CGRect(x: to.minX + frame.minX - from.minX, y: to.maxY - (from.maxY - frame.maxY) - frame.height, width: frame.width, height: frame.height)
        // windowDidMove saves it.
        panel.setFrame(DeckPanel.clamp(moved, to: to), display: true)
    }

    /// The displays to choose from for what's showing (empty with one display).
    var displayChoices: [DisplayChoice] {
        Displays.choices(current: currentScreen())
    }

    func setOpacity(_ value: CGFloat) {
        opacity = value
        PanelOpacity.store(value)
        updatePointerTracking()
        fade(toFull: panel.isVisible && pointerIsOver())
    }

    // MARK: - Pointer: click-through and hover

    /// Polls while the panel is visible and a skin shows or the panel is see-through; stopped otherwise.
    private func updatePointerTracking() {
        let wanted = panel.isVisible && (skin != .deck || opacity < 1)
        if wanted, pointerTimer == nil {
            let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.trackPointer() }
            }
            // .common: keep tracking during menus and drags.
            RunLoop.main.add(timer, forMode: .common)
            pointerTimer = timer
            trackPointer()
        } else if !wanted, let timer = pointerTimer {
            timer.invalidate()
            pointerTimer = nil
            feedPointer(nil)
        }
    }

    /// Where the page last heard the pointer is (window points, top-left origin), nil: outside the window.
    private var fedPointer: CGPoint?

    /// Tells the page where the pointer is while a skin shows, whenever it moves inside the window, and once when it
    /// leaves: WebKit follows the pointer only while the panel is the key window, so a skin hovers itself from this.
    private func feedPointer(_ mouse: CGPoint?) {
        let frame = panel.frame
        let point = mouse.flatMap { mouse in
            layout != nil && frame.contains(mouse) ? CGPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y) : nil
        }
        guard point != fedPointer else { return }
        fedPointer = point
        let arguments = point.map { "\($0.x), \($0.y)" } ?? "null"
        webView.evaluateJavaScript("window.pocketDeckNative?.pointer(\(arguments));", completionHandler: nil)
    }

    /// Whether the pointer is on the panel: the deck's window, or one of a skin's hit rects.
    private func pointerIsOver() -> Bool {
        let mouse = NSEvent.mouseLocation
        let frame = panel.frame
        guard let layout else { return frame.contains(mouse) }
        let point = CGPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y)
        return layout.hit.contains { $0.contains(point) }
    }

    /// The panel is fully opaque while the pointer is on it, or a press that began on it lasts. A skin's window
    /// takes the mouse only while the pointer is over one of its hit rects.
    private func trackPointer() {
        let over = pointerIsOver()
        let pressing = NSEvent.pressedMouseButtons != 0 && !panel.ignoresMouseEvents
        fade(toFull: over || menuOpen || (pressing && skin != .deck))
        feedPointer(NSEvent.mouseLocation)
        guard layout != nil else { return }
        let ignore = !over
        guard ignore != panel.ignoresMouseEvents else { return }
        let mouse = NSEvent.mouseLocation
        if ignore {
            // A press that began on the skin keeps its events until released (a drag that strays outside).
            guard !pressing else { return }
            // The page sees the pointer leave first; once the window ignores the mouse it gets no more events,
            // and its hover state would stick.
            sendPointer(at: mouse, leftWindow: !panel.frame.contains(mouse))
            panel.ignoresMouseEvents = true
        } else {
            panel.ignoresMouseEvents = false
            // Hover shows at once, without waiting for the next move.
            sendPointer(at: mouse, leftWindow: false)
        }
    }

    private func fade(toFull full: Bool) {
        let target = full ? 1 : opacity
        guard target != shownAlpha else { return }
        shownAlpha = target
        NSAnimationContext.runAnimationGroup { context in
            context.duration = full ? 0.12 : 0.3
            panel.animator().alphaValue = target
        }
    }

    // MARK: - Pointer events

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

    /// The skins' right-click menu, at the pointer: profiles, skins, opacity, display, Hide.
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
        menu.addItem(submenuItem("Opacity", PanelOpacity.menuItems(checking: opacity, target: self, action: #selector(pickOpacity(_:)))))
        let displays = displayChoices
        if !displays.isEmpty {
            menu.addItem(submenuItem("Display", Displays.menuItems(displays, target: self, action: #selector(pickDisplay(_:)))))
        }
        menu.addItem(.separator())
        let hideItem = NSMenuItem(title: "Hide Pocket Deck", action: #selector(hideFromMenu), keyEquivalent: "")
        hideItem.target = self
        menu.addItem(hideItem)
        menuOpen = true
        menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
        menuOpen = false
    }

    private func submenuItem(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        let submenu = NSMenu(title: title)
        submenu.autoenablesItems = false
        items.forEach(submenu.addItem)
        item.submenu = submenu
        return item
    }

    @objc private func pickProfile(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String else { return }
        callNative("setProfile", id)
    }

    @objc private func pickSkin(_ item: NSMenuItem) {
        guard let name = item.representedObject as? String, let skin = Skin(rawValue: name) else { return }
        requestSkin(skin)
    }

    @objc private func pickOpacity(_ item: NSMenuItem) {
        guard let value = item.representedObject as? CGFloat else { return }
        setOpacity(value)
    }

    @objc private func pickDisplay(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String else { return }
        moveToDisplay(id)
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
            // Back on its own display once that's connected again; meanwhile where it is, else on the main one.
            position(layout, fallback: currentScreen() ?? NSScreen.main)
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
