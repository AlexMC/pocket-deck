import AppKit
import CryptoKit
import WebKit

/// HTML plugins (SDK v2 plugins whose CodePath is an .html page), run the way the Stream Deck app runs them: each
/// in its own hidden web view that loads the page, then calls the page's
/// `connectElgatoStreamDeckSocket(port, uuid, "registerPlugin", info)` so it opens its WebSocket to the host.
@MainActor
final class WebPlugins {
    /// A plugin's page failed to load or to connect: its uuid and why.
    var onFailure: ((_ uuid: String, _ error: String) -> Void)?

    private var plugins: [String: WebPlugin] = [:]

    private static let parkedOrigin = CGPoint(x: -20_000, y: -20_000)

    /// Holds every plugin's web view, ordered in but far off screen. WebKit treats a web view outside a visible
    /// window as a hidden page and throttles it (1 s timers drift, 100 ms ones run at half rate); in an ordered
    /// window with occlusion detection off it counts as visible and runs at full rate.
    private lazy var window: NSWindow = {
        let window = OffscreenWindow(
            contentRect: CGRect(origin: Self.parkedOrigin, size: CGSize(width: 256, height: 256)),
            styleMask: .borderless,
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.ignoresMouseEvents = true
        window.hasShadow = false
        // Clear, with web views that draw no background, so it shows nothing should it ever land on a screen.
        window.isOpaque = false
        window.backgroundColor = .clear
        window.isExcludedFromWindowsMenu = true
        window.sharingType = .none
        // On every Space, so switching Spaces never orders it out; never in Mission Control or ⌘` cycling.
        window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        // When the displays change (a display or Sidecar connects or disconnects), macOS moves a window that is
        // entirely off every screen back onto one, where it sat behind other windows as a 256 pt square.
        NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak window] _ in
            MainActor.assumeIsolated { window?.setFrameOrigin(Self.parkedOrigin) }
        }
        return window
    }()

    /// A host `webPlugin` message: `start` (re)creates the plugin's page, `stop` removes it.
    func handle(_ message: [String: Any]) {
        guard let uuid = message["uuid"] as? String, !uuid.isEmpty else {
            Log.write("webPlugin message without a uuid")
            return
        }
        switch message["action"] as? String {
        case "start":
            start(uuid, message)
        case "stop":
            guard let plugin = plugins.removeValue(forKey: uuid) else { return }
            plugin.tearDown()
            Log.write("[web \(uuid)] stopped")
            if plugins.isEmpty { window.orderOut(nil) }
        case let action:
            Log.write("[web \(uuid)] unknown webPlugin action \(action ?? "none")")
        }
    }

    /// Removes every page: the host they were connected to is gone.
    func stopAll() {
        guard !plugins.isEmpty else { return }
        Log.write("stopping \(plugins.count) web plugin\(plugins.count == 1 ? "" : "s")")
        plugins.values.forEach { $0.tearDown() }
        plugins.removeAll()
        window.orderOut(nil)
    }

    private func start(_ uuid: String, _ message: [String: Any]) {
        plugins.removeValue(forKey: uuid)?.tearDown()
        guard let runtimeId = message["runtimeId"] as? String,
              let html = message["html"] as? String,
              let dir = message["dir"] as? String,
              let port = message["port"] as? Int,
              let info = message["info"] as? String else {
            fail(uuid, "start message is missing runtimeId, html, dir, port or info")
            return
        }
        let page = URL(fileURLWithPath: html)
        guard FileManager.default.fileExists(atPath: page.path) else {
            fail(uuid, "\(html) does not exist")
            return
        }
        let plugin = WebPlugin(
            uuid: uuid,
            connect: WebPlugin.Connection(port: port, runtimeId: runtimeId, info: info),
            store: Self.dataStore(for: uuid)
        )
        plugin.onFailure = { [weak self, weak plugin] error in
            guard let self, let plugin, self.plugins[uuid] === plugin else { return }
            self.fail(uuid, error)
        }
        plugins[uuid] = plugin
        plugin.webView.frame = window.contentLayoutRect
        plugin.webView.autoresizingMask = [.width, .height]
        window.contentView?.addSubview(plugin.webView)
        window.orderBack(nil)
        Log.write("[web \(uuid)] loading \(html)")
        plugin.load(page, readAccess: URL(fileURLWithPath: dir, isDirectory: true))
    }

    private func fail(_ uuid: String, _ error: String) {
        Log.write("[web \(uuid)] failed: \(error)")
        onFailure?(uuid, error)
    }

    /// A persistent store of its own per plugin, so plugins' localStorage and cookies don't mix
    /// (every file:// page shares one origin) and survive restarts.
    private static func dataStore(for uuid: String) -> WKWebsiteDataStore {
        let digest = Array(SHA256.hash(data: Data("pocketdeck.webplugin.\(uuid)".utf8)))
        let identifier = UUID(uuid: (
            digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
            digest[8], digest[9], digest[10], digest[11], digest[12], digest[13], digest[14], digest[15]
        ))
        return WKWebsiteDataStore(forIdentifier: identifier)
    }
}

/// Stays where it's put: AppKit would otherwise constrain a window that's entirely off screen back onto one.
private final class OffscreenWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// One plugin's hidden page.
@MainActor
private final class WebPlugin: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    struct Connection {
        var port: Int
        var runtimeId: String
        var info: String
    }

    var onFailure: ((String) -> Void)?

    let webView: WKWebView
    private let uuid: String
    private let connection: Connection
    /// Console lines forwarded in the current second, and those dropped over the limit.
    private var consoleWindow = Date.distantPast
    private var consoleLines = 0
    private var consoleDropped = 0

    private static let consoleHandler = "pocketDeckConsole"
    private static let maxConsoleLength = 500
    private static let maxConsoleLinesPerSecond = 20

    init(uuid: String, connect connection: Connection, store: WKWebsiteDataStore) {
        self.uuid = uuid
        self.connection = connection
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = store
        configuration.mediaTypesRequiringUserActionForPlayback = []
        Self.configureBrowserFreedom(configuration)
        configuration.userContentController.addUserScript(WKUserScript(
            source: Self.consoleScript,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false
        ))
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        // Pages without a background of their own would paint white; the host window must show nothing.
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = .clear
        // Visible as long as its window is ordered in, although that window is off screen (see WebPlugins.window).
        Self.setPrivate(webView, "windowOcclusionDetectionEnabled", false)
        // Debuggable from Safari's Develop menu, like Stream Deck's remote debugging port.
        webView.isInspectable = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        // Strong reference to self, broken by tearDown().
        configuration.userContentController.add(self, name: Self.consoleHandler)
    }

    func load(_ page: URL, readAccess directory: URL) {
        webView.loadFileURL(page, allowingReadAccessTo: directory)
    }

    /// Closes the page at once, so its WebSocket is gone before a replacement registers. Without the private
    /// `_close`, releasing the web view closes it too, a few seconds later.
    func tearDown() {
        onFailure = nil
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        webView.removeFromSuperview()
        let close = NSSelectorFromString("_close")
        if webView.responds(to: close) {
            webView.perform(close)
        } else {
            Log.write("web plugins: WKWebView has no _close; pages close when released")
        }
    }

    // MARK: - Configuration

    /// Plugin pages expect what Stream Deck's Chromium gives them: fetch/XHR to any host, canvas exports of
    /// images from their own folder, and timers at full rate although nothing ever shows them. All of it is
    /// WebKit SPI, set through KVC only where the private setter exists so a renamed key is logged, not a crash.
    private static func configureBrowserFreedom(_ configuration: WKWebViewConfiguration) {
        let preferences = configuration.preferences
        // file:// pages may read other files (XHR to their own folder, untainted canvas images)…
        setPrivate(preferences, "allowFileAccessFromFileURLs", true)
        // …and talk to any origin without CORS, as Stream Deck's web plugins do.
        setPrivate(configuration, "allowUniversalAccessFromFileURLs", true)
        // Should WebKit still decide the page is hidden (the off-screen window is what keeps it visible), don't
        // App-Nap its web content process or clamp its timers.
        setPrivate(preferences, "pageVisibilityBasedProcessSuppressionEnabled", false)
        setPrivate(preferences, "hiddenPageDOMTimerThrottlingEnabled", false)
    }

    /// Sets a private BOOL property whose KVC setter is `_set<Key>:`, if `object` still has it.
    private static func setPrivate(_ object: NSObject, _ key: String, _ value: Bool) {
        let setter = "_set" + key.prefix(1).uppercased() + key.dropFirst() + ":"
        guard object.responds(to: NSSelectorFromString(setter)) else {
            Log.write("web plugins: \(type(of: object)) has no \(setter); HTML plugins may misbehave")
            return
        }
        object.setValue(value, forKey: key)
    }

    // MARK: - Navigation

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let connect = """
            if (typeof connectElgatoStreamDeckSocket !== "function") return false;
            connectElgatoStreamDeckSocket(port, uuid, registerEvent, info);
            return true;
            """
        let arguments: [String: Any] = [
            "port": connection.port,
            "uuid": connection.runtimeId,
            "registerEvent": "registerPlugin",
            "info": connection.info,
        ]
        webView.callAsyncJavaScript(connect, arguments: arguments, in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let value as Bool) where value:
                Log.write("[web \(uuid)] connecting to port \(connection.port)")
            case .success:
                onFailure?("the page has no connectElgatoStreamDeckSocket function")
            case .failure(let error):
                onFailure?("connectElgatoStreamDeckSocket failed: \(Self.describe(error))")
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        loadFailed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        loadFailed(error)
    }

    /// A navigation cancelled by the next one (a reload, the page setting `location`) isn't a failure.
    private func loadFailed(_ error: any Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled { return }
        onFailure?("loading the page failed: \(Self.describe(error))")
    }

    /// The page's socket closed with its process: the host sees that and starts the page again, as it restarts a
    /// crashed plugin process. Reloading here too would race it, so this only logs.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.write("[web \(uuid)] web content process terminated; the host starts the page again")
    }

    /// `window.open` and `target=_blank` links: plugins open URLs through the Stream Deck protocol instead.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }

    private static func describe(_ error: any Error) -> String {
        let nsError = error as NSError
        if let message = nsError.userInfo["WKJavaScriptExceptionMessage"] as? String { return message }
        return nsError.localizedDescription
    }

    // MARK: - Console

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let text = body["text"] as? String else { return }
        let now = Date.now
        if now.timeIntervalSince(consoleWindow) >= 1 {
            reportDroppedConsoleLines()
            consoleWindow = now
            consoleLines = 0
        }
        guard consoleLines < Self.maxConsoleLinesPerSecond else {
            consoleDropped += 1
            if consoleDropped == 1 {
                let delay = max(0, 1 - now.timeIntervalSince(consoleWindow))
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    MainActor.assumeIsolated { self?.reportDroppedConsoleLines() }
                }
            }
            return
        }
        consoleLines += 1
        let level = body["level"] as? String ?? "log"
        let line = text.count > Self.maxConsoleLength ? text.prefix(Self.maxConsoleLength) + "…" : Substring(text)
        Log.write("[web \(uuid)] \(level == "log" ? "" : level + ": ")\(line)")
    }

    private func reportDroppedConsoleLines() {
        guard consoleDropped > 0 else { return }
        Log.write("[web \(uuid)] (\(consoleDropped) console line\(consoleDropped == 1 ? "" : "s") dropped)")
        consoleDropped = 0
    }

    /// Forwards console output and uncaught errors to the handler, before the page's own scripts run.
    private static let consoleScript = """
        (() => {
          const handler = window.webkit?.messageHandlers?.\(consoleHandler);
          if (!handler) return;
          const describe = (value) => {
            if (typeof value === "string") return value;
            if (value instanceof Error) return value.stack ? `${value}\\n${value.stack}` : String(value);
            try {
              const json = JSON.stringify(value);
              return json === undefined ? String(value) : json;
            } catch {
              return String(value);
            }
          };
          const post = (level, values) => {
            try {
              handler.postMessage({ level, text: values.map(describe).join(" ").slice(0, \(maxConsoleLength + 1)) });
            } catch {}
          };
          for (const level of ["log", "info", "warn", "error", "debug"]) {
            const original = console[level];
            console[level] = function (...values) {
              post(level, values);
              return original.apply(this, values);
            };
          }
          window.addEventListener("error", (event) => {
            const where = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : "";
            post("uncaught", [`${event.message}${where}`]);
          });
          window.addEventListener("unhandledrejection", (event) => post("unhandled rejection", [event.reason]));
        })();
        """
}
