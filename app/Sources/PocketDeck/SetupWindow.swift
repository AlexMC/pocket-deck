import AppKit
import SwiftUI
import SystemConfiguration

/// Chooses the role: station ("This Mac has the Stream Deck") or remote (pair with a station).
@MainActor
final class SetupWindowController: NSObject, NSWindowDelegate {
    /// The user chose the station role.
    var onStation: () -> Void = {}
    /// Pairing succeeded and the token is in the Keychain; the argument is the new `remoteHost`.
    var onRemote: (String) -> Void = { _ in }

    private let model = SetupModel()
    private var window: NSWindow?
    private var pairTask: Task<Void, Never>?

    var isVisible: Bool { window?.isVisible ?? false }

    /// Opens (or refreshes) the window. `notice` says why it opened, when it wasn't the user's choice.
    func show(choice: Role?, host: String?, notice: String?, canCancel: Bool) {
        let wasVisible = isVisible
        if !wasVisible || notice != nil {
            model.choice = choice
            if let host { model.host = host }
            model.code = ""
            model.error = nil
        }
        model.notice = notice
        model.canCancel = canCancel

        let window = self.window ?? makeWindow()
        if !wasVisible { window.center() }
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
    }

    private func makeWindow() -> NSWindow {
        let view = SetupView(model: model, submit: { [weak self] in self?.submit() }, cancel: { [weak self] in self?.window?.performClose(nil) })
        let hosting = NSHostingController(rootView: view)
        hosting.sizingOptions = .preferredContentSize
        let window = NSWindow(contentViewController: hosting)
        window.styleMask = [.titled, .closable]
        window.title = "Pocket Deck Setup"
        window.isReleasedWhenClosed = false
        window.delegate = self
        self.window = window
        return window
    }

    func windowWillClose(_ notification: Notification) {
        pairTask?.cancel()
        pairTask = nil
        model.busy = false
        if Settings.role == nil { Log.write("setup closed without a choice; Pocket Deck waits for Change Setup…") }
    }

    private func submit() {
        switch model.choice {
        case .station:
            window?.close()
            onStation()
        case .remote:
            pair()
        case nil:
            break
        }
    }

    private func pair() {
        guard let station = StationAddress(model.host) else {
            model.error = "Type the Stream Deck Mac's Tailscale name or IP address."
            return
        }
        let code = model.code.filter { $0.isASCII && $0.isNumber }
        guard code.count == 6 else {
            model.error = "The pairing code has 6 digits."
            return
        }
        model.error = nil
        model.busy = true
        Log.write("pairing with \(station.remoteHost)")
        pairTask = Task { [weak self] in
            // The computer name, as Host.current().localizedName gives it, without its slow DNS lookups.
            let name = SCDynamicStoreCopyComputerName(nil, nil) as String? ?? "Mac"
            let result = await Pairing.pair(with: station, code: code, name: name)
            guard !Task.isCancelled else { return }
            self?.finishPairing(result, station: station)
        }
    }

    private func finishPairing(_ result: Result<String, Pairing.Failure>, station: StationAddress) {
        pairTask = nil
        model.busy = false
        let name = station.remoteHost
        switch result {
        case .success(let token):
            do {
                try Keychain.setToken(token, for: name)
            } catch {
                Log.write("saving the pairing token for \(name) failed: \(error.localizedDescription)")
                model.error = "Paired, but saving the token in the Keychain failed: \(error.localizedDescription)"
                return
            }
            Log.write("paired with \(name)")
            window?.close()
            onRemote(name)
        case .failure(.wrongCode):
            Log.write("pairing with \(name): code rejected")
            model.error = "That code is wrong or has expired. Get a new one with Pair a Mac… on the Stream Deck Mac."
        case .failure(.unreachable(let detail)):
            Log.write("pairing with \(name): station unreachable (\(detail))")
            model.error = "Can't reach \(name) over Tailscale. Check that Tailscale is connected on both Macs and that Pocket Deck is running on the Stream Deck Mac."
        case .failure(.unexpected(let detail)):
            Log.write("pairing with \(name) failed: \(detail)")
            model.error = "Pairing failed: \(detail)."
        }
    }
}

@MainActor
@Observable
final class SetupModel {
    var choice: Role?
    var host = ""
    var code = ""
    var notice: String?
    var error: String?
    var busy = false
    var canCancel = false

    var canSubmit: Bool {
        guard !busy else { return false }
        switch choice {
        case .station: return true
        case .remote: return StationAddress(host) != nil && code.count(where: { $0.isASCII && $0.isNumber }) == 6
        case nil: return false
        }
    }
}

private struct SetupView: View {
    @Bindable var model: SetupModel
    let submit: () -> Void
    let cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Set Up Pocket Deck").font(.title2.weight(.semibold))
            if let notice = model.notice {
                Label(notice, systemImage: "exclamationmark.triangle.fill")
                    .symbolRenderingMode(.multicolor)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text("How will you use Pocket Deck on this Mac?").foregroundStyle(.secondary)

            option(.station, symbol: "dial.medium", title: "This Mac has the Stream Deck",
                   detail: "Runs your Stream Deck plugins here. Your other Macs can show this deck over Tailscale.")
            option(.remote, symbol: "laptopcomputer", title: "Connect to my Stream Deck Mac",
                   detail: "Shows the deck of the Mac with the Stream Deck, over Tailscale.")

            if model.choice == .remote { remoteFields }

            if let error = model.error {
                Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }

            HStack {
                if model.busy { ProgressView().controlSize(.small) }
                Spacer()
                if model.canCancel {
                    Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
                }
                Button(model.choice == .remote ? "Pair" : "Continue", action: submit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!model.canSubmit)
            }
        }
        .padding(20)
        .frame(width: 440)
    }

    private func option(_ role: Role, symbol: String, title: String, detail: String) -> some View {
        let selected = model.choice == role
        return Button {
            model.choice = role
            model.error = nil
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selected ? Color.accentColor : .secondary)
                VStack(alignment: .leading, spacing: 3) {
                    Label(title, systemImage: symbol).font(.headline)
                    Text(detail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(12)
            .contentShape(Rectangle())
            .background(RoundedRectangle(cornerRadius: 8).fill(selected ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.06)))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(selected ? Color.accentColor : .clear))
        }
        .buttonStyle(.plain)
        .disabled(model.busy)
    }

    private var remoteFields: some View {
        VStack(alignment: .leading, spacing: 10) {
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text("Stream Deck Mac").gridColumnAlignment(.trailing)
                    TextField("Tailscale name or IP, like mac-studio", text: $model.host)
                        .textContentType(.URL)
                }
                GridRow {
                    Text("Pairing code")
                    TextField("6 digits", text: $model.code)
                        .font(.body.monospacedDigit())
                        .frame(width: 110)
                }
            }
            .disabled(model.busy)
            Text("On the Stream Deck Mac, choose Pair a Mac… in the Pocket Deck menu: it shows the name and the code to type here.")
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, 4)
    }
}
