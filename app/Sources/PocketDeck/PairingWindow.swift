import AppKit
import SwiftUI

/// Station role: shows the host's pairing code and what to type on the other Mac.
@MainActor
final class PairingWindowController: NSObject {
    /// "New Code": ask the host for another one.
    var onNewCode: () -> Void = {}

    private let model = PairingModel()
    private var window: NSWindow?

    /// Shows a `pairing` message from the host.
    func show(_ message: [String: Any]) {
        model.code = message["code"] as? String ?? ""
        model.expires = (message["expires"] as? String).flatMap(Self.parseDate) ?? .now.addingTimeInterval(600)
        let names = message["names"] as? [String] ?? []
        let addresses = message["addresses"] as? [String] ?? []
        model.station = names.first ?? addresses.first
        model.pairedName = nil

        let window = self.window ?? makeWindow()
        if !window.isVisible { window.center() }
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
    }

    /// A Mac just used the code.
    func paired(name: String) {
        guard let window, window.isVisible else { return }
        model.pairedName = name.isEmpty ? "A Mac" : name
    }

    private func makeWindow() -> NSWindow {
        let view = PairingView(
            model: model,
            newCode: { [weak self] in self?.onNewCode() },
            done: { [weak self] in self?.window?.close() }
        )
        let hosting = NSHostingController(rootView: view)
        hosting.sizingOptions = .preferredContentSize
        let window = NSWindow(contentViewController: hosting)
        window.styleMask = [.titled, .closable]
        window.title = "Pair a Mac"
        window.isReleasedWhenClosed = false
        self.window = window
        return window
    }

    /// JavaScript's `toISOString()` has milliseconds; accept plain seconds too.
    private static func parseDate(_ string: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: string) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: string)
    }
}

@MainActor
@Observable
final class PairingModel {
    var code = ""
    var expires = Date.now
    /// What to type on the other Mac: a Tailscale name, else an address; nil without Tailscale.
    var station: String?
    var pairedName: String?
}

private struct PairingView: View {
    let model: PairingModel
    let newCode: () -> Void
    let done: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Pair a Mac").font(.title2.weight(.semibold))
            if let name = model.pairedName {
                Label("\(name) is paired.", systemImage: "checkmark.circle.fill")
                    .font(.title3)
                    .symbolRenderingMode(.multicolor)
                Text("It can show this Mac's deck now, over Tailscale.").foregroundStyle(.secondary)
            } else {
                Text("On the other Mac, open Pocket Deck, choose Connect to my Stream Deck Mac, and type:")
                    .fixedSize(horizontal: false, vertical: true)
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
                    GridRow {
                        Text("Stream Deck Mac").foregroundStyle(.secondary).gridColumnAlignment(.trailing)
                        if let station = model.station {
                            Text(station).font(.title3.monospaced()).textSelection(.enabled)
                        } else {
                            Text("Tailscale isn't connected on this Mac, so other Macs can't reach it. Connect Tailscale, then get a new code.")
                                .foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    GridRow(alignment: .firstTextBaseline) {
                        Text("Pairing code").foregroundStyle(.secondary)
                        Text(spaced(model.code))
                            .font(.system(size: 44, weight: .semibold, design: .monospaced))
                            .textSelection(.enabled)
                    }
                }
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    if context.date >= model.expires {
                        Text("This code has expired.").foregroundStyle(.red)
                    } else {
                        Text("Expires at \(model.expires.formatted(date: .omitted, time: .shortened)), in \(Text(model.expires, style: .relative)).")
                            .foregroundStyle(.secondary)
                    }
                }
            }
            HStack {
                Spacer()
                Button(model.pairedName == nil ? "New Code" : "Pair Another Mac", action: newCode)
                Button("Done", action: done).keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 420)
    }

    /// "123456" → "123 456".
    private func spaced(_ code: String) -> String {
        guard code.count == 6 else { return code }
        return "\(code.prefix(3)) \(code.suffix(3))"
    }
}
