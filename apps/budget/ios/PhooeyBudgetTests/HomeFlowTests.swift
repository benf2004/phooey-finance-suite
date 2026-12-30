import XCTest
@testable import PhooeyBudget

final class HomeFlowTests: XCTestCase {
    func testInsightsFollowsWindowSizeWithoutLeavingHomeCovered() {
        let narrow = SectionTab.insights.adaptingInsights(hasTab: false, pushed: false)
        XCTAssertEqual(narrow.tab, .home)
        XCTAssertTrue(narrow.pushed)
        let wide = narrow.tab.adaptingInsights(hasTab: true, pushed: narrow.pushed)
        XCTAssertEqual(wide.tab, .insights)
        XCTAssertFalse(wide.pushed)
        for tab in [SectionTab.transactions, .accounts, .budget] {
            let background = tab.adaptingInsights(hasTab: true, pushed: true)
            XCTAssertEqual(background.tab, tab)
            XCTAssertFalse(background.pushed)
        }
        XCTAssertEqual(SectionTab.home.adaptingInsights(hasTab: true, pushed: false).tab, .home)
    }

    @MainActor func testHomeMonthGridRequiresCalendarMonthsThroughout() {
        let monthly: JSON = ["anchor": "2026-03-01", "unit": "month", "interval": 1]
        let custom: [JSON] = [
            ["anchor": "2026-01-15", "unit": "month", "interval": 1],
            ["anchor": "2026-01-01", "unit": "month", "interval": 3],
            ["anchor": "2026-02-01", "unit": "week", "interval": 4],
            ["anchor": "2026-01-01", "unit": "twice-monthly", "interval": 1],
        ]
        XCTAssertTrue(HomeBalance.usesMonthGrid(["schedule": monthly]))
        for schedule in custom {
            XCTAssertFalse(HomeBalance.usesMonthGrid(["schedule": schedule]))
            XCTAssertFalse(HomeBalance.usesMonthGrid(["schedule": monthly, "history": [schedule]]))
        }
    }

    func testLegacyWatchlistAndExplicitScope() throws {
        func legacy(_ ids: [String]) throws -> HomeLayout {
            let data = try JSONEncoder().encode(JSON.object([
                "widgets": [["id": "watch", "visible": true, "size": 4]],
                "watch": .array(ids.map(JSON.string)),
            ]))
            return try JSONDecoder().decode(HomeLayout.self, from: data)
        }
        XCTAssertTrue(try legacy([]).includes("a"))
        var layout = try legacy(["a"])
        XCTAssertTrue(layout.includes("a"))
        XCTAssertFalse(layout.includes("b"))
        XCTAssertTrue(layout.usesSelection)
        layout.watch.remove("a")
        XCTAssertFalse(layout.includes("b"))
        XCTAssertTrue(layout.needsSelection([["budgetId": "a"]]))
        layout.watch.insert("removed")
        XCTAssertTrue(layout.needsSelection([["budgetId": "a"]]))
        layout.usesSelection = false
        let restored = try JSONDecoder().decode(HomeLayout.self, from: JSONEncoder().encode(layout))
        XCTAssertTrue(restored.includes("a"))
        XCTAssertTrue(restored.watch.contains("removed"))
    }

    func testReviewCannotCrossHouseholdsOrReplaceChangedRecords() {
        func snapshot(_ scope: String, _ revision: Int, _ dependencies: JSON) -> DraftSnapshot {
            DraftSnapshot(scope: scope, revision: .int(revision), dependencies: dependencies, summary: "Example")
        }
        let original = snapshot("a", 1, ["amount": 100])
        XCTAssertTrue(original.canResume(with: snapshot("a", 2, ["amount": 100])))
        XCTAssertFalse(original.canResume(with: snapshot("b", 2, ["amount": 100])))
        XCTAssertFalse(original.canResume(with: snapshot("a", 2, ["amount": 90])))
        XCTAssertFalse(snapshot("a", 1, .null).canResume(with: snapshot("a", 2, .null)))
    }

    func testOptionalDateBounds() {
        var filter = RegisterFilter(start: "2025-01-02")
        XCTAssertTrue(filter.validDates)
        filter.end = "2025-01-01"
        XCTAssertFalse(filter.validDates)
        filter.start = filter.end
        XCTAssertTrue(filter.validDates)
        filter.start = ""
        XCTAssertTrue(filter.validDates)
    }

    func testRegisterMonthsAndWeeklyBudgetAreIndependent() throws {
        let engine = LedgerEngine()
        let day: JSON = "2024-03-01"
        var data = try engine.call("initial", [day])
        data["settings"]["schedule"] = ["anchor": "2024-02-27", "unit": "week", "interval": 1]
        let result = try engine.call("summary", [data, day, day])
        var filter = RegisterFilter.period(result["period"])
        XCTAssertEqual(filter.start, "2024-02-27")
        XCTAssertEqual(filter.end, "2024-03-04")
        XCTAssertFalse(filter.matchesDates(result["thisMonth"]))
        filter.status = "Pending"
        filter.setDates(result["lastMonth"])
        XCTAssertTrue(filter.accepts(["date": "2024-02-29", "pending": true, "amount": -5]))
        XCTAssertFalse(filter.accepts(["date": day, "pending": true, "amount": -5]))
        filter.setDates(result["thisMonth"])
        XCTAssertTrue(filter.matchesDates(["start": day, "end": "2024-03-31"]))
        filter.setDates(.null)
        XCTAssertTrue(filter.hasFilters)
        XCTAssertFalse(filter.accepts(["date": day, "amount": -5]))
    }

    func testRegisterIncludesLastDayOfNonMonthlyPeriod() {
        let filter = RegisterFilter.period(["start": "2024-02-23", "end": "2024-03-01"])
        XCTAssertEqual(filter.end, "2024-02-29")
        XCTAssertTrue(filter.accepts(["date": "2024-02-29", "amount": 100]))
        XCTAssertFalse(filter.accepts(["date": "2024-03-01", "amount": 100]))
        XCTAssertFalse(filter.accepts(["date": "2024-02-22", "amount": 100]))
    }
}
