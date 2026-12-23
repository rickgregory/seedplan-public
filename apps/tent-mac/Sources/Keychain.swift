import Foundation
import Security

/// Keeps the access token in the login keychain.
enum Keychain {
    private static var item: [CFString: Any] { [kSecClass: kSecClassGenericPassword, kSecAttrService: "net.seedplan.tent", kSecAttrAccount: "access token"] }

    static var token: String? {
        var found: CFTypeRef?
        let query = item.merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Replaces the token, or removes it when `nil`.
    static func save(_ token: String?) throws {
        let removed = SecItemDelete(item as CFDictionary)
        guard removed == errSecSuccess || removed == errSecItemNotFound else { throw problem(removed) }
        guard let token else { return }
        let added = SecItemAdd(item.merging([kSecValueData: Data(token.utf8), kSecAttrLabel: "Seedplan Tent access token"]) { $1 } as CFDictionary, nil)
        guard added == errSecSuccess else { throw problem(added) }
    }

    private static func problem(_ status: OSStatus) -> NSError {
        NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: [NSLocalizedDescriptionKey: SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)"])
    }
}
