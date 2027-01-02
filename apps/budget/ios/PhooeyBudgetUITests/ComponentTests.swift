import XCTest

final class ComponentTests: XCTestCase {
    @MainActor private func start(_ flags: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = flags
        app.launch()
        return app
    }

    @MainActor private func record(_ app: XCUIApplication, _ name: String) {
        let item = XCTAttachment(screenshot: app.screenshot())
        item.name = name
        item.lifetime = .keepAlways
        add(item)
    }

    @MainActor func testSettingsAndPreferences() {
        let app = start()
        let menu = app.buttons["Household"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 12))
        menu.tap()
        let prefs = app.buttons["Appearance"].firstMatch
        XCTAssertTrue(prefs.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Region"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "· Owner")).firstMatch.exists)
        record(app, "Settings")
        prefs.tap()
        XCTAssertTrue(app.navigationBars["Appearance"].waitForExistence(timeout: 5))
        record(app, "Preferences")
    }

    @MainActor func testFirstAccountBankSetup() {
        let app = start(["-emptyLedger", "-settingsDemo"])
        let sync = app.buttons["home.simplefin"].firstMatch
        XCTAssertTrue(sync.waitForExistence(timeout: 12))
        XCTAssertTrue(app.buttons["account.first"].isHittable)
        record(app, "EmptyHome")
        sync.tap()
        XCTAssertTrue(app.navigationBars["Bank Connections"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.secureTextFields["SimpleFIN Setup Token"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["Connect SimpleFIN"].isEnabled)
        XCTAssertTrue(app.descendants(matching: .any)["bank.tokenHelp"].firstMatch.isHittable)
        record(app, "FirstConnection")
    }

    @MainActor func testFirstAccount() {
        let app = start(["-emptyLedger"])
        let add = app.buttons["account.first"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 12))
        XCTAssertFalse(app.buttons["home.simplefin"].exists)
        record(app, "EmptyEditorHome")
        app.navigate(to: "accounts")
        XCTAssertTrue(app.navigationBars["Accounts"].waitForExistence(timeout: 6))
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertTrue(add.isHittable)
        XCTAssertGreaterThan(add.frame.width, add.frame.height)
        XCTAssertGreaterThanOrEqual(add.frame.height, 44)
        record(app, "EmptyAccounts")
        add.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        record(app, "NewAccount")
        let initials = app.textFields["Initials"].firstMatch
        XCTAssertFalse(initials.exists)
        let details = app.buttons["Group & Initials"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        details.tap()
        XCTAssertTrue(initials.waitForExistence(timeout: 5))
        record(app, "Expanded")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 6))
    }

    @MainActor func testOpeningAndRecovery() {
        let app = start(["-retryFirstLoad"])
        XCTAssertTrue(app.activityIndicators.firstMatch.waitForExistence(timeout: 8))
        record(app, "Loading")
        let refresh = app.buttons["Try Again"].firstMatch
        XCTAssertTrue(refresh.waitForExistence(timeout: 9))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        let signOut = app.buttons["Sign Out"].firstMatch
        XCTAssertTrue(signOut.isHittable)
        XCTAssertGreaterThanOrEqual(signOut.frame.height, 44)
        XCTAssertFalse(signOut.frame.intersects(refresh.frame))
        record(app, "Retry")
        refresh.tap()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 8))
    }

    @MainActor func testReselectScheduledPayment() {
        let app = start(["-scheduledEntry"])
        app.navigate(to: "transactions")
        app.buttons["transactions.row.recent0"].firstMatch.tap()
        let payment = app.buttons["Scheduled payment"].firstMatch
        // Dismissing the nested chooser can change the visible part of the
        // editor sheet on iPad. Scroll the form before checking the last row.
        func revealPayment(_ expected: String) {
            for _ in 0..<4 {
                if payment.exists && payment.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(payment.wait(for: \.isHittable, toEqual: true, timeout: 6))
            XCTAssertEqual(payment.value as? String, expected)
        }
        revealPayment("Internet")
        payment.tap()
        app.buttons["Unlinked"].firstMatch.tap()
        let chooser = app.navigationBars["Scheduled payment"].firstMatch
        XCTAssertTrue(chooser.waitForNonExistence(timeout: 5))
        revealPayment("Unlinked")
        record(app, "PaymentUnlinked")
        payment.tap()
        let original = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Internet'")).firstMatch
        if !original.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(original.wait(for: \.isHittable, toEqual: true, timeout: 5))
        original.tap()
        XCTAssertTrue(chooser.waitForNonExistence(timeout: 5))
        revealPayment("Internet")
        record(app, "PaymentRestored")
    }

    @MainActor func testCashSelectionAndLimit() {
        let app = start()
        let chart = app.descendants(matching: .any)["cash.chart"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 12))
        record(app, "Overview")
        let initialChartY = chart.frame.minY
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).tap()
        let clear = app.buttons["cash.clearSelection"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 6))
        record(app, "Chart")
        XCTAssertEqual(chart.frame.minY, initialChartY, accuracy: 1)
        clear.tap()
        app.navigate(to: "budget")
        let housing = app.buttons["budget.limit.cat0"].firstMatch
        XCTAssertTrue(housing.waitForExistence(timeout: 8))
        housing.tap()
        XCTAssertTrue(app.buttons["budget.editLimit"].firstMatch.waitForExistence(timeout: 8))
        record(app, "Plan")
        let amount = app.buttons["budget.editAmount"].firstMatch
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        amount.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        let field = app.textFields["budget.limitAmount"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        record(app, "ChangeAmount")
        field.tap()
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        let entered = field.value as? String
        XCTAssertFalse(entered?.contains("$") ?? true)
        app.buttons["This and future periods"].firstMatch.tap()
        field.tap()
        XCTAssertEqual(field.value as? String, entered)
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Discard Changes"].firstMatch.tap()
        XCTAssertTrue(amount.waitForExistence(timeout: 6))
    }
}
