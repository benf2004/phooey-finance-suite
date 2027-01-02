import UIKit
import XCTest

@testable import PhooeyBudget

final class CategoryIconTests: XCTestCase {
    func testCategoryDisclosureFollowsMovesAndFindsHiddenChildren() {
        let items: [JSON] = [
            ["id": "home", "name": "Home", "position": 1],
            ["id": "bills", "name": "Utilities", "position": 0],
            ["id": "rent", "name": "Rent", "parentId": "home"],
            ["id": "power", "name": "Power", "moves": [
                ["from": "2025-01-01", "parentId": "home"], ["from": "2026-01-01", "parentId": "bills"],
            ]],
            ["id": "solar", "name": "Sólár", "parentId": "power", "archived": true],
        ]
        func rows(_ expanded: Set<String>, search: String = "", date: String = "2026-01-01") -> [String] {
            CategoryTree(categories: items, date: date, expanded: expanded, search: search).rows.map(\.id)
        }
        XCTAssertEqual(rows([]), ["bills", "home"])
        XCTAssertEqual(rows(["home"]), ["bills", "home", "rent"])
        XCTAssertEqual(rows(["bills", "power"]), ["bills", "power", "solar", "home"])
        XCTAssertEqual(rows([], search: "solar"), ["bills", "power", "solar"])
        XCTAssertEqual(rows([], search: "solar", date: "2025-10-01"), ["home", "power", "solar"])
        XCTAssertTrue(rows([], search: "nowhere").isEmpty)
    }

    func testCatalogAndFont() throws {
        let options = CategoryIcons.options
        XCTAssertEqual(Set(options.map(\.id)).count, 2834)
        XCTAssertEqual(options.first?.id, "cart")
        let font = try XCTUnwrap(UIFont(name: "PhooeyFluent-Regular", size: 20))
        XCTAssertEqual(CTFontGetGlyphCount(font), 2809)
        XCTAssertEqual(CategoryIcons.byID["house"]?.symbol, "lucide:house")
        XCTAssertEqual(CategoryIcons.byID["access-time-20-filled"]?.symbol, "\u{E000}")
        XCTAssertEqual(CategoryIcons.matching(" FUEL ").first?.id, "gas-pump-20-filled")
        XCTAssertEqual(CategoryIcons.matching("zoom out").first?.id, "zoom-out-20-filled")
        XCTAssertEqual(CategoryIcons.matching("groceries").first?.id, "cart")
        XCTAssertTrue(CategoryIcons.matching("no-such-icon").isEmpty)
    }

    func testAllWebIconsHaveArtwork() throws {
        let icons = CategoryIcons.options
        let templates = icons.filter { $0.symbol.hasPrefix("lucide:") }
        XCTAssertEqual(templates.count, 26)
        XCTAssertEqual(Set(templates.map(\.symbol)), Set(CategoryIcons.images.keys))
        let font = try XCTUnwrap(UIFont(name: "PhooeyFluent-Regular", size: 20))
        for item in icons where !item.symbol.hasPrefix("lucide:") {
            var character = try XCTUnwrap(item.symbol.utf16.first)
            var glyph = CGGlyph()
            XCTAssertTrue(CTFontGetGlyphsForCharacters(font, &character, &glyph, 1), item.id)
        }
        XCTAssertEqual(CategoryIcons.matching("car").first?.id, "car")
        XCTAssertEqual(CategoryIcons.matching("piggy bank").first?.id, "savings")
        XCTAssertEqual(CategoryIcons.matching("cart").filter { $0.label == "Cart" }.map(\.id), ["cart", "cart-20-filled"])
    }

    func testCategoryInheritanceAndOverrides() {
        let parent: JSON = ["id": "a", "name": "Gifts", "icon": "savings", "color": "#1265a2"]
        let child: JSON = ["id": "b", "parentId": "a", "name": "Groceries"]
        let inherited = CategoryAppearance(child, ancestors: [parent])
        XCTAssertEqual(inherited.id, "savings")
        XCTAssertEqual(Ledger.hex(inherited.tint()), "#1265A2")
        XCTAssertEqual(CategoryAppearance(child).id, "cart")
        XCTAssertEqual(CategoryAppearance(["name": "Books"], ancestors: [["name": "Gifts"]]).id, "gift")
        var override = child
        override["icon"] = "gas-pump-20-filled"
        XCTAssertEqual(CategoryAppearance(override, ancestors: [parent]).id, "gas-pump-20-filled")
        let choices = Ledger.categories([parent, child], date: "2026-12-01")
        XCTAssertEqual(choices.first { $0.id == "b" }?.icon, "lucide:savings")
    }
}
