import Foundation

/// `~/Library/Logs/Pocket Deck.log`, shared by the app's own lines and the host's stderr.
enum Log {
    static let url = FileManager.default.homeDirectoryForCurrentUser
        .appending(path: "Library/Logs/Pocket Deck.log")

    /// Opened once in append mode, so the app and the host can both write without clobbering.
    /// The host gets it as its stderr (dup2 clears close-on-exec in the child).
    static let fd: Int32 = {
        let fm = FileManager.default
        try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        // Keep one previous log once the current one grows large.
        if let size = (try? fm.attributesOfItem(atPath: url.path))?[.size] as? Int, size > 5_000_000 {
            let old = url.deletingLastPathComponent().appending(path: "Pocket Deck.old.log")
            try? fm.removeItem(at: old)
            try? fm.moveItem(at: url, to: old)
        }
        return open(url.path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o644)
    }()

    static func write(_ message: String) {
        let line = "\(Date.now.formatted(.iso8601)) [app] \(message)\n"
        line.withCString { text in
            let length = strlen(text)
            if fd >= 0 { _ = Darwin.write(fd, text, length) }
            _ = Darwin.write(STDERR_FILENO, text, length)
        }
    }
}
