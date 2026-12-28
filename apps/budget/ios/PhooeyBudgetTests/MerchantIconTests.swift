import UIKit
import XCTest

@testable import PhooeyBudget

final class MerchantIconTests: XCTestCase {
    @MainActor
    func testOfflineIconSurvivesRestartAndStaysInItsWorkspace() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let key = MerchantCache.key(scope: "one", label: "Sample Cafe")
        let other = MerchantCache.key(scope: "two", label: "Sample Cafe")
        let cache = MerchantCache(directory: folder)
        let bounds = CGRect(x: 0, y: 0, width: 96, height: 96)
        let bytes = UIGraphicsImageRenderer(bounds: bounds).pngData { context in
            UIColor.blue.setFill()
            context.fill(bounds)
        }
        let asset = UUID().uuidString
        await cache.save(.init(asset: asset, bytes: bytes, checked: .now), key: key)
        let offline = MerchantCache(directory: folder)
        let restored = await offline.read(key)
        XCTAssertEqual(restored?.asset, asset)
        let data = try XCTUnwrap(restored?.bytes)
        XCTAssertNotNil(UIImage(data: data))
        let privateEntry = await offline.read(other)
        XCTAssertNil(privateEntry)
        await offline.save(nil, key: key)
        let removed = await cache.read(key)
        XCTAssertNil(removed)
    }
}
