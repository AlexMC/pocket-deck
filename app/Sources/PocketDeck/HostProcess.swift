import Foundation

/// Runs `<node> <Resources>/host.mjs` (station role) and speaks one JSON object per line over its stdio.
@MainActor
final class HostProcess {
    /// A parsed stdout line.
    var onMessage: (([String: Any]) -> Void)?
    /// Called after every (re)launch, before queued messages are flushed.
    var onLaunch: (() -> Void)?
    /// Called after the host exits for any reason (stopped, crashed, killed), before any relaunch.
    var onExit: (() -> Void)?

    /// Why the host can't start (no Node, no host.mjs), for the menu; nil once it runs.
    private(set) var problem: String?
    var isRunning: Bool { stdin != nil }

    private var process: Process?
    private var stdin: FileHandle?
    /// Bumped per launch so callbacks from a previous process are ignored.
    private var generation = 0
    private var quitting = true
    private var relaunchScheduled = false
    private var pending: [Data] = []
    private var exitWaiters: [@MainActor @Sendable () -> Void] = []

    /// Starts the host, or retries after a problem. A host that is still stopping is relaunched once it exits.
    func start() {
        quitting = false
        guard process == nil, !relaunchScheduled else { return }
        launch()
    }

    /// Writes one message and says whether the host got it. With `queueWhileDown`, a message for a
    /// host that isn't running is kept until the next launch instead of dropped.
    @discardableResult
    func send(_ message: [String: Any], queueWhileDown: Bool = false) -> Bool {
        guard var line = try? JSONSerialization.data(withJSONObject: message, options: .withoutEscapingSlashes) else { return false }
        line.append(0x0A)
        guard let stdin else {
            if queueWhileDown { pending.append(line) }
            return false
        }
        do {
            try stdin.write(contentsOf: line)
            return true
        } catch {
            Log.write("writing to host failed: \(error.localizedDescription)")
            return false
        }
    }

    /// SIGTERMs the host (it stops its plugins) and calls `completion` once it has exited,
    /// SIGKILLing it if it takes longer than 5 s. `completion` always runs asynchronously.
    func stop(then completion: @escaping @MainActor @Sendable () -> Void) {
        quitting = true
        guard let process else {
            DispatchQueue.main.async { MainActor.assumeIsolated(completion) }
            return
        }
        exitWaiters.append(completion)
        let pid = process.processIdentifier
        process.terminate()
        try? stdin?.close()
        stdin = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
            MainActor.assumeIsolated {
                guard let current = self.process, current.processIdentifier == pid else { return }
                Log.write("host did not exit after SIGTERM; killing it")
                kill(pid, SIGKILL)
            }
        }
    }

    private func launch() {
        relaunchScheduled = false
        guard !quitting, process == nil else { return }
        guard let resources = Bundle.main.resourceURL else { return }
        let script = resources.appending(path: "host.mjs")
        guard FileManager.default.fileExists(atPath: script.path) else {
            Log.write("host not found at \(script.path)")
            problem = "The app is missing its host (host.mjs)"
            return
        }
        guard let node = Self.findNode() else {
            Log.write("Node.js 24 not found (checked Stream Deck's NodeJS 24.x, /opt/homebrew/bin/node, /usr/local/bin/node, ~/.nvm/versions/node/v24*); install Stream Deck or Node.js 24")
            problem = "Node.js 24 not found: install Stream Deck or Node.js 24"
            return
        }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [script.path]
        process.currentDirectoryURL = resources
        // Launched from Finder the PATH is minimal; put this node first for anything the host spawns.
        var environment = ProcessInfo.processInfo.environment
        let nodeDirectory = URL(fileURLWithPath: node).deletingLastPathComponent().path
        environment["PATH"] = nodeDirectory + ":" + (environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
        process.environment = environment

        let input = Pipe()
        let output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle(fileDescriptor: Log.fd, closeOnDealloc: false)

        generation += 1
        let launchGeneration = generation
        let splitter = LineSplitter { line in
            DispatchQueue.main.async {
                MainActor.assumeIsolated { [weak self] in
                    guard let self, self.generation == launchGeneration else { return }
                    self.receive(line)
                }
            }
        }
        output.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
            } else {
                splitter.append(data)
            }
        }
        process.terminationHandler = { [weak self] finished in
            let status = finished.terminationStatus
            let signaled = finished.terminationReason == .uncaughtSignal
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    self?.exited(launchGeneration, status: status, signaled: signaled)
                }
            }
        }

        do {
            try process.run()
        } catch {
            Log.write("launching host failed: \(error.localizedDescription)")
            problem = "Can't start the host: \(error.localizedDescription)"
            scheduleRelaunch()
            return
        }
        self.process = process
        stdin = input.fileHandleForWriting
        problem = nil
        Log.write("host started (pid \(process.processIdentifier), node \(node))")
        onLaunch?()
        let queued = pending
        pending.removeAll()
        for line in queued {
            try? stdin?.write(contentsOf: line)
        }
    }

    private func receive(_ line: String) {
        guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)),
              let message = object as? [String: Any] else {
            Log.write("host stdout: \(line)")
            return
        }
        onMessage?(message)
    }

    private func exited(_ launchGeneration: Int, status: Int32, signaled: Bool) {
        guard launchGeneration == generation, process != nil else { return }
        process = nil
        stdin = nil
        Log.write("host exited (\(signaled ? "signal" : "status") \(status))")
        onExit?()
        let waiters = exitWaiters
        exitWaiters.removeAll()
        waiters.forEach { $0() }
        // start() may have been called again while it was stopping.
        scheduleRelaunch()
    }

    private func scheduleRelaunch() {
        guard !quitting, !relaunchScheduled else { return }
        relaunchScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            MainActor.assumeIsolated { self.launch() }
        }
    }

    /// Node 24, first found: Stream Deck's bundled Node (highest 24.x), Homebrew, /usr/local, then the newest nvm v24.
    private static func findNode() -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let streamDeck = home.appending(path: "Library/Application Support/com.elgato.StreamDeck/NodeJS")
        let nvm = home.appending(path: ".nvm/versions/node")
        let candidates = versions24(in: streamDeck, prefix: "").map { streamDeck.appending(path: "\($0)/node").path }
            + ["/opt/homebrew/bin/node", "/usr/local/bin/node"]
            + versions24(in: nvm, prefix: "v").map { nvm.appending(path: "\($0)/bin/node").path }
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    /// Subdirectories named `<prefix>24.x.y`, highest version first.
    private static func versions24(in directory: URL, prefix: String) -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        let versioned: [(name: String, version: [Int])] = names.compactMap { name in
            guard name.hasPrefix(prefix) else { return nil }
            let parts = name.dropFirst(prefix.count).split(separator: ".").map { Int($0) }
            guard parts.first == 24, !parts.contains(nil) else { return nil }
            return (name, parts.compactMap { $0 })
        }
        return versioned
            .sorted { $0.version.lexicographicallyPrecedes($1.version) }
            .reversed()
            .map(\.name)
    }
}

/// Splits a byte stream into UTF-8 lines. Only touched from one pipe's readability handler,
/// which Foundation calls serially.
private final class LineSplitter: @unchecked Sendable {
    private var buffer = Data()
    private let onLine: @Sendable (String) -> Void

    init(onLine: @escaping @Sendable (String) -> Void) {
        self.onLine = onLine
    }

    func append(_ data: Data) {
        buffer.append(data)
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = String(decoding: buffer[buffer.startIndex..<newline], as: UTF8.self)
            buffer.removeSubrange(buffer.startIndex...newline)
            if !line.allSatisfy(\.isWhitespace) { onLine(line) }
        }
    }
}
