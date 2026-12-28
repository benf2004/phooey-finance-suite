import CryptoKit
import SwiftUI

// Both apps resolve names through their own authenticated transport. Cache
// only the icon and random asset ID under an installation/session-specific key.
actor MerchantCache {
    static let shared = MerchantCache()
    static func key(scope: String, label: String) -> String {
        SHA256.hash(data: Data((scope + "\u{0}" + label).utf8)).map { String(format: "%02x", $0) }.joined()
    }
    struct Entry: Codable {
        let asset: String
        let bytes: Data
        let checked: Date
    }
    private let directory: URL
    init(directory: URL = URL.cachesDirectory.appending(path: "MerchantIcons")) {
        self.directory = directory
    }
    func read(_ key: String) -> Entry? {
        guard let data = try? Data(contentsOf: directory.appending(path: key)) else { return nil }
        return try? PropertyListDecoder().decode(Entry.self, from: data)
    }
    func save(_ entry: Entry?, key: String) {
        let url = directory.appending(path: key)
        guard let entry else { try? FileManager.default.removeItem(at: url); return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? PropertyListEncoder().encode(entry).write(to: url, options: [.atomic, .completeFileProtection])
    }
}

struct MerchantIcon: View {
    let label: String
    let scope: String
    let size: CGFloat
    let resolve: @MainActor () async throws -> String?
    let fetch: @MainActor (String) async throws -> Data
    @SwiftUI.State private var loaded: (String, UIImage)?
    var body: some View {
        let identity = MerchantCache.key(scope: scope, label: label)
        ZStack {
            if let loaded, loaded.0 == identity {
                Image(uiImage: loaded.1).resizable().scaledToFit()
            } else {
                let color = [Color.indigo, .teal, .blue, .orange, .purple][Int(identity.utf8.first ?? 0) % 5]
                color.opacity(0.14)
                Text(String(label.prefix(1)).uppercased()).font(.system(size: size * 0.47, weight: .semibold))
                    .foregroundStyle(color)
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
        .accessibilityHidden(true)
        .task(id: identity) {
            let cache = MerchantCache.shared
            let prior = await cache.read(identity)
            if let prior, let image = UIImage(data: prior.bytes) {
                loaded = (identity, image)
                if prior.checked.timeIntervalSinceNow > -900 { return }
            }
            do {
                guard let id = try await resolve(), UUID(uuidString: id) != nil else {
                    try Task.checkCancellation()
                    loaded = nil
                    await cache.save(nil, key: identity)
                    return
                }
                let bytes: Data
                if let prior, prior.asset == id { bytes = prior.bytes }
                else { bytes = try await fetch(id) }
                try Task.checkCancellation()
                guard bytes.count < 65536, let image = UIImage(data: bytes) else { return }
                loaded = (identity, image)
                await cache.save(.init(asset: id, bytes: bytes, checked: .now), key: identity)
            } catch { /* Keep the last good icon while offline. */ }
        }
    }
}
