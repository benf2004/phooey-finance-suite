import XCTest

@MainActor
final class FlowTests: XCTestCase {
    private func open(_ destination: String = "") -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        if !destination.isEmpty { app.launchArguments = ["-destination", destination] }
        app.openHousehold()
        return app
    }

    private func tap(_ element: XCUIElement) {
        guard element.firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 8) else {
            add(XCTAttachment(screenshot: XCUIScreen.main.screenshot()))
            return XCTFail("Cannot tap \(element)")
        }
        element.firstMatch.tap()
    }

    func testPlanSavesHaveSeparateDestinations() {
        let app = open()
        tap(app.buttons["Household"])
        tap(app.buttons["Household Settings"])
        tap(app.buttons["Period & Accounts"])
        tap(app.buttons["plan.spending"])
        tap(app.buttons["Selected"])
        tap(app.buttons["Save Spending"])
        tap(app.buttons["plan.spending"])
        XCTAssertTrue(app.buttons["Selected"].firstMatch.isSelected)
        tap(app.buttons["Cancel"])
        tap(app.buttons["plan.funding"])
        let days = app.textFields["plan.days"].firstMatch
        tap(days)
        XCTAssertEqual(days.value as? String, "30")
        days.typeText("1")
        let entered = days.value as? String
        XCTAssertNotEqual(entered, "30")
        tap(app.buttons["Save Funding"])
        tap(app.buttons["plan.funding"])
        XCTAssertTrue(days.waitForExistence(timeout: 5))
        XCTAssertEqual(days.value as? String, entered)
        tap(app.buttons["Cancel"])
        tap(app.buttons["plan.spending"])
        XCTAssertTrue(app.buttons["Selected"].firstMatch.isSelected)
        tap(app.buttons["Cancel"])
        tap(app.buttons["plan.calendar"])
        XCTAssertTrue(app.buttons["Save Calendar"].firstMatch.waitForExistence(timeout: 5))
        tap(app.buttons["Cancel"])
    }

    func testProtectTransactionDraft() {
        let app = open("record")
        let amount = app.textFields["transaction.amount"]
        tap(amount)
        amount.typeText("35")
        XCTAssertEqual(amount.value as? String, "35")
        tap(app.navigationBars.buttons["Cancel"])
        tap(app.buttons["Keep Editing"])
        XCTAssertEqual(amount.value as? String, "35")
        tap(app.navigationBars.buttons["Cancel"])
        tap(app.buttons["Discard Changes"])
        XCTAssertTrue(amount.waitForNonExistence(timeout: 5))
        tap(app.buttons["Add Transaction"])
        tap(app.buttons["Cancel"])
        XCTAssertTrue(amount.waitForNonExistence(timeout: 5))
    }
}

extension FlowTests {
    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<7 {
            if element.firstMatch.exists && element.firstMatch.isHittable { return }
            app.swipeUp(velocity: .slow)
        }
    }

    func testPayeeAutocompleteAndDraft() {
        let app = open("record")
        let payee = app.textFields["transaction.payee"].firstMatch
        tap(payee)
        payee.typeText("Market H")
        let match = app.buttons.matching(NSPredicate(format: "label == %@", "Market House")).firstMatch
        tap(match)
        XCTAssertEqual(payee.value as? String, "Market House")
        tap(app.navigationBars.buttons["Cancel"])
        tap(app.buttons["Discard Changes"])
    }

    func testFilterResetIsADraftUntilApply() {
        let app = open()
        let recent = app.buttons["home.recent"].firstMatch
        XCTAssertTrue(recent.wait(for: \.isHittable, toEqual: true, timeout: 14))
        recent.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
        tap(app.buttons["transactions.filter"])
        tap(app.buttons["Reset Filters"])
        tap(app.buttons["Cancel"])
        XCTAssertTrue(app.buttons["register.allDates"].waitForExistence(timeout: 5))
        tap(app.buttons["transactions.filter"])
        tap(app.buttons["Reset Filters"])
        tap(app.buttons["Apply"])
        XCTAssertTrue(app.buttons["register.allDates"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["transactions.row.recent0"].firstMatch.waitForExistence(timeout: 5))
    }

    func testRecentActivityScope() {
        let app = open()
        let recent = app.buttons["home.recent"].firstMatch
        XCTAssertTrue(recent.wait(for: \.isHittable, toEqual: true, timeout: 14))
        recent.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
        tap(app.buttons["register.allDates"])
        XCTAssertTrue(app.buttons["register.allDates"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["transactions.row.recent0"].firstMatch.waitForExistence(timeout: 5))
    }

    func testSpendingFromHome() {
        let app = open()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
        let spending = app.buttons["home.spending"]
        reveal(spending, in: app)
        tap(spending)
        let range = app.buttons["insights.range"].firstMatch
        XCTAssertTrue(range.waitForExistence(timeout: 8))
        XCTAssertTrue((range.value as? String)?.contains("Custom") == true)
        tap(app.navigationBars.buttons.element(boundBy: 0))
        XCTAssertTrue(app.buttons["home.spending"].firstMatch.waitForExistence(timeout: 6))
    }

    func testWatchlistNeedsASelection() {
        let app = open()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
        let edit = app.buttons["Customize Home"]
        reveal(edit, in: app)
        tap(edit)
        let selected = app.segmentedControls.buttons["Selected"]
        reveal(selected, in: app)
        tap(selected)
        let save = app.buttons["Save"].firstMatch
        XCTAssertFalse(save.isEnabled)
        let housing = app.buttons["watch.cat0"].firstMatch
        reveal(housing, in: app)
        tap(housing)
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 4))
        tap(housing)
        XCTAssertFalse(save.isEnabled)
        reveal(app.buttons["All limits"], in: app)
        tap(app.buttons["All limits"])
        tap(save)
        XCTAssertTrue(save.waitForNonExistence(timeout: 5))
    }
}
