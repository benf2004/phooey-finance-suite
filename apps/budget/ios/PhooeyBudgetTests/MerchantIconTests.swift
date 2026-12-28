import UIKit
import XCTest

@testable import PhooeyBudget

final class MerchantIconTests: XCTestCase {
    @MainActor
    func testChangedWebsiteInvalidatesOnlyTheSavedDomainCache() {
        let scope = BudgetMerchantIcon.cacheScope("home", domain: "")
        XCTAssertEqual(scope, "home")
        let domain = BudgetMerchantIcon.cacheScope("home", domain: "example.com")
        XCTAssertNotEqual(domain, scope)
        XCTAssertNotEqual(domain, BudgetMerchantIcon.cacheScope("home", domain: "example.org"))
        XCTAssertNotEqual(domain, BudgetMerchantIcon.cacheScope("other", domain: "example.com"))
    }

    @MainActor
    func testCustomIconUsesSmallSquarePNG() throws {
        let data = UIGraphicsImageRenderer(size: CGSize(width: 180, height: 100)).pngData { context in
            UIColor.orange.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 180, height: 100))
        }
        let value = try XCTUnwrap(BudgetMerchantIcon.thumbnail(data))
        XCTAssertTrue(value.hasPrefix("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABA"))
        XCTAssertLessThanOrEqual(value.utf8.count, 24576)
        let result = try XCTUnwrap(BudgetMerchantIcon.decode(value))
        XCTAssertEqual(result.size, CGSize(width: 64, height: 64))
        XCTAssertNil(BudgetMerchantIcon.decode("https://example.org/logo.png"))
        XCTAssertNil(BudgetMerchantIcon.thumbnail(Data()))
    }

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
