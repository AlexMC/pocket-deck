import Foundation
import Security

/// The remote role's pairing tokens: generic passwords, service `me.alexcarvalho.pocketdeck`,
/// account = the station (`remoteHost`).
enum Keychain {
    private static let service = "me.alexcarvalho.pocketdeck"

    static func token(for station: String) -> String? {
        var query = baseQuery(station)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else {
            if status != errSecItemNotFound { Log.write("reading the pairing token for \(station) failed: \(status)") }
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    /// Replaces any previous token, so the new item's access list is this build's.
    static func setToken(_ token: String, for station: String) throws {
        deleteToken(for: station)
        var item = baseQuery(station)
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrLabel as String] = "Pocket Deck pairing (\(station))"
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: [
                NSLocalizedDescriptionKey: SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)",
            ])
        }
    }

    static func deleteToken(for station: String) {
        let status = SecItemDelete(baseQuery(station) as CFDictionary)
        if status != errSecSuccess, status != errSecItemNotFound {
            Log.write("deleting the pairing token for \(station) failed: \(status)")
        }
    }

    private static func baseQuery(_ station: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: station,
        ]
    }
}
