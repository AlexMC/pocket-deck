import Foundation

/// The station as the user typed it: a Tailscale name or IP, optionally with ":<port>".
struct StationAddress: Equatable, Sendable {
    static let defaultPort = 47821

    /// Lowercased, without brackets (IPv6) or a trailing dot.
    let host: String
    let port: Int

    /// Accepts `name`, `name:port`, `100.x.y.z[:port]`, `[v6]:port` or a bare IPv6 address,
    /// ignoring a pasted scheme or path.
    init?(_ text: String) {
        var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let scheme = text.range(of: "://") { text = String(text[scheme.upperBound...]) }
        if let slash = text.firstIndex(of: "/") { text = String(text[..<slash]) }

        var host = text
        var port = Self.defaultPort
        if text.hasPrefix("[") {
            guard let close = text.firstIndex(of: "]") else { return nil }
            host = String(text[text.index(after: text.startIndex)..<close])
            let rest = text[text.index(after: close)...]
            if !rest.isEmpty {
                guard rest.hasPrefix(":"), let value = Int(rest.dropFirst()) else { return nil }
                port = value
            }
        } else if text.count(where: { $0 == ":" }) == 1, let colon = text.firstIndex(of: ":") {
            host = String(text[..<colon])
            guard let value = Int(text[text.index(after: colon)...]) else { return nil }
            port = value
        }
        // More than one colon without brackets: a bare IPv6 address, default port.

        while host.hasSuffix(".") { host.removeLast() }
        host = host.lowercased()
        guard !host.isEmpty, (1...65535).contains(port),
              host.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || ".-_:".contains($0)) }) else { return nil }
        self.host = host
        self.port = port
    }

    private var hostForURL: String { host.contains(":") ? "[\(host)]" : host }
    private var authority: String { "\(hostForURL):\(port)" }

    /// What is stored as `remoteHost` and used as the Keychain account: the port only when not the default.
    var remoteHost: String { port == Self.defaultPort ? hostForURL : authority }
    var socket: String { "ws://\(authority)/ui" }
    var pairURL: URL? { URL(string: "http://\(authority)/pair") }
}

/// `POST http://<station>/pair` with the code shown on the station.
enum Pairing {
    enum Failure: Error {
        /// 403: wrong, expired, or used up.
        case wrongCode
        /// No HTTP answer at all.
        case unreachable(String)
        /// An answer, but not a usable one.
        case unexpected(String)
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.waitsForConnectivity = false
        return URLSession(configuration: configuration)
    }()

    /// Returns the station's token for this Mac.
    static func pair(with station: StationAddress, code: String, name: String) async -> Result<String, Failure> {
        guard let url = station.pairURL else { return .failure(.unexpected("invalid station address")) }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "name": name])
        } catch {
            return .failure(.unexpected(error.localizedDescription))
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError where error.code == .appTransportSecurityRequiresSecureConnection {
            // Only Tailscale names (short, or *.ts.net) and IP addresses may use plain HTTP.
            return .failure(.unexpected("\(station.host) isn't a Tailscale name: type the short name, like mac-studio, or the 100.x.y.z address"))
        } catch {
            return .failure(.unreachable(error.localizedDescription))
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        switch status {
        case 200:
            guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let token = object["token"] as? String, !token.isEmpty else {
                return .failure(.unexpected("the station's answer had no token"))
            }
            return .success(token)
        case 403:
            return .failure(.wrongCode)
        default:
            return .failure(.unexpected("the station answered HTTP \(status)"))
        }
    }
}
