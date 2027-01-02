import XCTest

final class NavigationTests: XCTestCase {
    @MainActor func testHomeWeeklyScheduleUsesDatePicker() {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-filterFixture"] // Weekly household
        app.openHousehold()
        let picker = app.buttons["period.choose"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 12))
        let current = picker.label
        app.buttons["Previous period"].firstMatch.tap()
        XCTAssertNotEqual(picker.label, current)
        picker.tap()
        XCTAssertTrue(app.navigationBars["Period"].waitForExistence(timeout: 5))
        app.buttons["period.custom"].firstMatch.tap()
        XCTAssertTrue(app.datePickers.firstMatch.waitForExistence(timeout: 6))
        capture(app, "CustomPeriod")
        app.buttons["Apply"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Period"].waitForNonExistence(timeout: 5))
        XCTAssertNotEqual(picker.label, current)
    }

    @MainActor func testHomePeriodAndBudgetOnlyLimit() {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.openHousehold()
        let picker = app.buttons["period.choose"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 12))
        let original = picker.label
        picker.tap()
        XCTAssertTrue(app.navigationBars["Period"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["period.year"].firstMatch.label.contains("Year to date"))
        capture(app, "Period")
        app.buttons["period.last3"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Period"].waitForNonExistence(timeout: 7))
        XCTAssertNotEqual(picker.label, original)
        capture(app, "ThreeMonths")
        picker.tap()
        app.buttons["period.month"].firstMatch.tap()
        XCTAssertTrue(picker.wait(for: \.label, toEqual: original, timeout: 5))
        XCTAssertFalse(app.buttons["New Limit"].exists)
        app.navigate(to: "budget")
        XCTAssertTrue(app.buttons["budget.newLimit"].firstMatch.waitForExistence(timeout: 6))
    }

    @MainActor func testAuthenticatedAndQuickEntry() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.openHousehold()
        let plus = app.buttons["Add Transaction"].firstMatch
        XCTAssertTrue(plus.waitForExistence(timeout: 12))
        capture(app, "Home")
        let chart = app.descendants(matching: .any)["cash.chart"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 4))
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.4)).tap()
        let clear = app.buttons["cash.clearSelection"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 4))
        clear.tap()
        plus.tap()
        app.buttons["Enter manually"].firstMatch.tap()
        let amount = app.textFields["transaction.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        capture(app, "Entry")
        amount.tap()
        amount.typeText("17")
        let payee = app.textFields["transaction.payee"]
        payee.tap()
        payee.typeText("Local Orchard")
        let previous = XCUIDevice.shared.orientation
        defer { XCUIDevice.shared.orientation = previous }
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(payee.waitForExistence(timeout: 5))
        XCTAssertEqual(payee.value as? String, "Local Orchard")
        capture(app, "Landscape")
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(amount.waitForNonExistence(timeout: 8))
        XCUIDevice.shared.orientation = previous
        capture(app, "AfterSave")
        let label = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Local Orchard"))
            .firstMatch
        XCTAssertTrue(label.waitForExistence(timeout: 5))
    }

    @MainActor func testHomeSpendingDrillDown() {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.openHousehold()
        XCTAssertTrue(app.buttons["Add Transaction"].firstMatch.waitForExistence(timeout: 12))
        let category = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'home.category.'"))
            .firstMatch
        let homeY = app.buttons["Home"].firstMatch.frame.minY
        let bottom = homeY > app.frame.midY ? homeY : app.frame.maxY
        for _ in 0..<5 {
            if category.exists && category.isHittable {
                if category.frame.maxY >= bottom {
                    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
                    start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -140)),
                                withVelocity: .slow, thenHoldForDuration: 0.3)
                }
                break
            }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(category.isHittable)
        capture(app, "Spending")
        let chart = app.descendants(matching: .any)["home.spending.chart"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 4))
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let report = app.descendants(matching: .any)["report.items"].firstMatch
        XCTAssertFalse(report.exists)
        tapSlice(chart, fraction: 0.05)
        XCTAssertTrue(report.waitForExistence(timeout: 6))
        let title = app.navigationBars.firstMatch.identifier
        app.navigationBars.buttons.firstMatch.tap()
        // The test household's second slice, Groceries, runs from 53% to 67%.
        XCTAssertTrue(chart.waitForExistence(timeout: 5))
        tapSlice(chart, fraction: 0.60)
        XCTAssertTrue(app.navigationBars["Groceries"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(category.wait(for: \.isHittable, toEqual: true, timeout: 5))
        category.tap()
        XCTAssertTrue(report.waitForExistence(timeout: 6))
        XCTAssertEqual(app.navigationBars.firstMatch.identifier, title)
        XCTAssertTrue(report.buttons.firstMatch.waitForExistence(timeout: 4))
    }

    @MainActor func testInsightsPayeeSliceOpensTransactions() {
        let app = authenticated("insights")
        app.buttons["Payees"].firstMatch.tap()
        let chart = app.descendants(matching: .any)["insights.spending.chart"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 5))
        tapSlice(chart, fraction: 0.05)
        XCTAssertTrue(app.navigationBars["Oak Street Rentals"].waitForExistence(timeout: 5))
    }

    @MainActor private func tapSlice(_ chart: XCUIElement, fraction: CGFloat) {
        let angle = 2 * CGFloat.pi * fraction
        let radius = min(chart.frame.width, chart.frame.height) * 0.44
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: radius * sin(angle), dy: -radius * cos(angle))).tap()
    }

    @MainActor func testAuthenticatedDestinations() {
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-destination", "insights", "-budgetAppearance", "dark"]
        app.openHousehold()
        XCTAssertTrue(app.navigationBars["Spending"].waitForExistence(timeout: 10))
        let filter = app.buttons["insights.filter"].firstMatch
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        capture(app, "Insights")
        filter.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertEqual(app.datePickers.count, 0)
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertFalse(app.buttons["period.choose"].exists)
        let range = app.buttons["insights.range"].firstMatch
        XCTAssertTrue(range.waitForExistence(timeout: 5))
        range.tap()
        capture(app, "Presets")
        for label in ["This Month", "Last Month", "This Quarter", "This Year", "Custom…"] {
            XCTAssertTrue(app.buttons[label].firstMatch.waitForExistence(timeout: 3))
        }
        let lastMonth = app.buttons["Last Month"].firstMatch
        XCTAssertTrue(lastMonth.isHittable)
        lastMonth.tap()
        // Native menus animate closed and update accessibility values asynchronously.
        let lastMonthSelected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ AND hittable == true", "Last Month"), object: range
        )
        XCTAssertEqual(XCTWaiter.wait(for: [lastMonthSelected], timeout: 6), .completed)
        range.tap()
        app.buttons["Custom…"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Custom Date Range"].waitForExistence(timeout: 5))
        capture(app, "CustomDates")
        app.buttons["Cancel"].firstMatch.tap()
        let cancelled = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ AND hittable == true", "Last Month"), object: range
        )
        XCTAssertEqual(XCTWaiter.wait(for: [cancelled], timeout: 6), .completed)
        range.tap()
        app.buttons["Custom…"].firstMatch.tap()
        let apply = app.buttons["Apply"].firstMatch
        XCTAssertTrue(apply.waitForExistence(timeout: 5))
        apply.tap()
        let customSelected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ AND hittable == true", "Custom"), object: range
        )
        XCTAssertEqual(XCTWaiter.wait(for: [customSelected], timeout: 6), .completed)
    }

    @MainActor func testLargeTextInsights() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = [
            "-destination", "insights", "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityXXXL", "-budgetAppearance", "dark",
        ]
        app.openHousehold()
        let period = app.buttons["insights.range"].firstMatch
        let filter = app.buttons["insights.filter"].firstMatch
        XCTAssertTrue(period.waitForExistence(timeout: 12))
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        XCTAssertLessThanOrEqual(period.frame.maxY, filter.frame.minY)
        capture(app, "LargeInsights")
        filter.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
    }

    @MainActor func testLargeTextBudget() {
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = [
            "-destination", "budget", "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityXXXL", "-budgetAppearance", "dark",
        ]
        app.openHousehold()
        let newLimit = app.buttons["budget.newLimit"].firstMatch
        XCTAssertTrue(newLimit.waitForExistence(timeout: 12))
        capture(app, "Large")
        newLimit.tap()
        XCTAssertTrue(app.buttons["limit.categories"].firstMatch.waitForExistence(timeout: 6))
    }
}

extension NavigationTests {
    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let screenshot = name == "Landscape" ? XCUIScreen.main.screenshot() : app.screenshot()
        let image = XCTAttachment(screenshot: screenshot)
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    @MainActor private func authenticated(_ tab: String) -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-destination", tab]
        app.openHousehold()
        XCTAssertTrue(app.navigationBars[tab == "insights" ? "Spending" : tab.capitalized].waitForExistence(timeout: 12))
        capture(app, tab.capitalized)
        return app
    }

    @MainActor func testReportGraphs() {
        let app = XCUIApplication()
        continueAfterFailure = false
        app.openHousehold()
        let tab = app.buttons["Insights"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 10))
        tab.tap()
        XCTAssertTrue(app.buttons["Cash flow"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Growth & Retirement"].exists)
        app.buttons["Cash flow"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["insights.flowChart"].firstMatch.waitForExistence(timeout: 8))
        capture(app, "CashFlow")
        app.segmentedControls.buttons["Net worth"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["worth.chart"].firstMatch.waitForExistence(timeout: 8))
        capture(app, "NetWorth")
    }

    @MainActor func testNotificationDates() {
        let app = XCUIApplication()
        continueAfterFailure = false
        app.launchArguments = ["-settingsDemo", "-notificationDemo"]
        app.openHousehold()
        let profile = app.buttons["Household"].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 10))
        profile.tap()
        app.buttons["Notifications"].firstMatch.tap()
        let member = app.buttons.matching(NSPredicate(format: "label CONTAINS 'A member joined'")).firstMatch
        XCTAssertTrue(member.waitForExistence(timeout: 6))
        capture(app, "Notifications")
    }

    @MainActor func testBudgetGroups() {
        let app = authenticated("budget")
        let heading = app.buttons["budget.group.limit.cat0"].firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 5))
        let rent = app.descendants(matching: .any)["budget.child.rent"].firstMatch
        XCTAssertTrue(rent.waitForExistence(timeout: 4))
        let constrained = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Housing has no funds left"))
        XCTAssertGreaterThanOrEqual(constrained.count, 2)
        capture(app, "GroupedBudget")
        heading.tap()
        XCTAssertTrue(rent.waitForNonExistence(timeout: 4))
        XCTAssertTrue(app.buttons["budget.limit.cat0"].exists)
        XCTAssertTrue(app.buttons["budget.limit.cat1"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["budget.group.rollover"].exists)
        XCTAssertFalse(app.buttons["budget.group.period"].exists)
        capture(app, "CollapsedBudget")
        heading.tap()
        XCTAssertTrue(rent.waitForExistence(timeout: 4))
        rent.tap()
        XCTAssertTrue(app.navigationBars["Rent"].waitForExistence(timeout: 5))
        app.navigationBars["Rent"].buttons.firstMatch.tap()
        app.buttons["budget.charts"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Budget charts"].waitForExistence(timeout: 4))
        capture(app, "PlanChart")
    }

    @MainActor func testMultipleLimits() {
        let app = authenticated("budget")
        app.buttons["budget.newLimit"].firstMatch.tap()
        let categories = app.buttons["limit.categories"]
        XCTAssertTrue(categories.waitForExistence(timeout: 6))
        categories.tap()
        let housing = app.buttons["limit.pick.cat0"]
        XCTAssertTrue(housing.waitForExistence(timeout: 6))
        housing.tap()
        app.buttons["limit.pick.cat1"].tap()
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(app.textFields["limit.amount.cat0"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.textFields["limit.amount.rent"].exists)
        XCTAssertTrue(app.textFields["limit.amount.cat1"].exists)
        categories.tap()
        XCTAssertTrue(housing.waitForExistence(timeout: 6))
        app.buttons["limit.pick.cat1"].tap()
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(app.textFields["limit.amount.cat1"].waitForExistence(timeout: 6))
        let save = app.buttons["Save Limits"].firstMatch
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 6))
        capture(app, "Limits")
        let amount = app.textFields["limit.amount.cat0"].firstMatch
        let raw = Decimal(1540).formatted(.number.grouping(.never).precision(.fractionLength(2)))
        let grouped = Decimal(1540).formatted(.number.precision(.fractionLength(2)))
        XCTAssertEqual(amount.value as? String, grouped)
        // Check the padded edge of the 44-point control, outside the text glyphs.
        amount.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: 0, dy: 20)).tap()
        let editing = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", raw), object: amount)
        capture(app, "FocusedLimit")
        XCTAssertEqual(XCTWaiter.wait(for: [editing], timeout: 4), .completed, "Field shows \(amount.value ?? "nil")")
        save.tap()
        XCTAssertTrue(categories.waitForNonExistence(timeout: 6))
        let housingRow = app.buttons["budget.limit.cat0"].firstMatch
        XCTAssertTrue(housingRow.waitForExistence(timeout: 6))
        housingRow.tap()
        let editLimit = app.buttons["budget.editLimit"].firstMatch
        XCTAssertTrue(editLimit.waitForExistence(timeout: 6))
        XCTAssertTrue(editLimit.isHittable)
        capture(app, "Detail")
    }

    @MainActor func testRegisterEditAndSearch() {
        let app = authenticated("accounts")
        app.navigate(to: "transactions")
        let recent = app.buttons["transactions.row.recent0"].firstMatch
        XCTAssertTrue(recent.waitForExistence(timeout: 8))
        capture(app, "Register")
        let net = app.buttons["transactions.net"].firstMatch
        net.tap()
        XCTAssertTrue(app.staticTexts["Inflows"].firstMatch.waitForExistence(timeout: 4))
        capture(app, "NetBreakdown")
        net.tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 6))
        if UIDevice.current.userInterfaceIdiom == .phone {
            let bar = app.buttons["Wallet"].firstMatch
            XCTAssertLessThan(search.frame.maxY, bar.frame.minY)
            XCTAssertLessThan(bar.frame.minY - search.frame.maxY, 45)
        }
        search.tap()
        search.typeText("no-such-payee\n")
        let clear = app.buttons["register.clear"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["No matches for “no-such-payee”. Try fewer words."].exists)
        capture(app, "NoResults")
        clear.tap()
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Market House\n")
        XCTAssertTrue(recent.waitForExistence(timeout: 6))
        recent.tap()
        XCTAssertTrue(app.navigationBars["Edit Transaction"].waitForExistence(timeout: 7))
        for kind in ["Expense", "Income", "Transfer"] { XCTAssertTrue(app.segmentedControls.buttons[kind].firstMatch.exists) }
        let field = app.textFields["transaction.payee"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 7))
        let time = app.buttons["Time"].firstMatch
        XCTAssertTrue(time.isHittable)
        XCTAssertGreaterThanOrEqual(time.frame.height, 44 - 0.001)
        XCTAssertFalse(time.frame.intersects(app.datePickers.firstMatch.frame))
        capture(app, "Edit")
        time.tap()
        XCTAssertTrue(time.waitForNonExistence(timeout: 4))
        XCTAssertGreaterThanOrEqual(app.datePickers.count, 2)
        field.tap()
        field.typeText(" West")
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 8))
        let changed = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "West")).firstMatch
        XCTAssertTrue(changed.waitForExistence(timeout: 6))
    }

    @MainActor func testTransferReview() {
        let app = authenticated("accounts")
        app.buttons["accounts.transferMatches"].firstMatch.tap()
        let link = app.buttons["transfers.link"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 6))
        capture(app, "Transfers")
        link.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Link' AND identifier != 'transfers.link'"))
            .firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        capture(app, "LinkAlert")
        confirm.tap()
        let manual = app.buttons["Manual"].firstMatch
        if !manual.exists { app.buttons["transfers.filter"].firstMatch.tap() }
        manual.tap()
        let undo = app.buttons["transfers.unlink"].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 6))
        undo.tap()
        let restore = app.buttons.matching(
            NSPredicate(format: "label == 'Unlink' AND identifier != 'transfers.unlink'")
        ).firstMatch
        XCTAssertTrue(restore.waitForExistence(timeout: 5))
        capture(app, "UnlinkAlert")
        restore.tap()
        XCTAssertTrue(undo.waitForNonExistence(timeout: 6))
    }
}

extension NavigationTests {
    @MainActor func testDashboardAndDirectories() {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-settingsDemo", "-linkedDemo", "-dashboard.owner.local", "default"]
        app.openHousehold()
        func check(_ title: String, _ button: String) {
            XCTAssertTrue(app.buttons[button].firstMatch.waitForExistence(timeout: 10))
            capture(app, title)
        }
        check("Home", "Customize Home")
        let transfer = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@",
                                                     "Everyday card", "Everyday checking")).firstMatch
        XCTAssertTrue(transfer.exists)
        app.buttons["Wallet"].firstMatch.tap()
        check("Wallet", "Accounts")
        app.buttons["Accounts"].firstMatch.tap()
        check("Accounts", "Add Account")
        app.buttons["Plan"].firstMatch.tap()
        check("Plan", "Budget")
        app.buttons["Budget"].firstMatch.tap()
        check("Budget", "budget.newLimit")
        app.buttons["Insights"].firstMatch.tap()
        check("Insights", "Spending")
        app.buttons["Pivot"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Spending Pivot"].waitForExistence(timeout: 5))
        capture(app, "Pivot")
        app.buttons["Home"].firstMatch.tap()
        app.buttons["Customize Latest transactions"].firstMatch.tap()
        check("CardSettings", "Done")
        app.buttons["Done"].firstMatch.tap()
        let profile = app.buttons["Household"].firstMatch
        XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 6))
        profile.tap()
        check("Account", "Security")
        let preferences = app.buttons["Appearance"].firstMatch
        for _ in 0..<3 where !preferences.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(preferences.isHittable)
    }
}

extension NavigationTests {
    @MainActor func testDarkDashboardAndCardPreferences() {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-budgetAppearance", "dark"]
        app.openHousehold()
        let edit = app.buttons["Customize Home"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 12))
        capture(app, "HomeDark")
        edit.tap()
        let add = app.buttons["Add widget"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 6))
        capture(app, "Customize")
        add.tap()
        XCTAssertTrue(app.navigationBars["Add widget"].waitForExistence(timeout: 6))
        capture(app, "WidgetPicker")
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 6))
        app.buttons["Wallet"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Transactions"].firstMatch.waitForExistence(timeout: 6))
        capture(app, "WalletDark")
    }
}

extension NavigationTests {
    @MainActor func testRegisterFiltersAndSelections() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.openHousehold()
        app.navigate(to: "transactions")
        let filters = app.buttons["transactions.filter"].firstMatch
        XCTAssertTrue(filters.waitForExistence(timeout: 8))
        capture(app, "Register")
        filters.tap()
        let accounts = app.buttons["Accounts"].firstMatch
        XCTAssertTrue(app.buttons["transactions.dates"].waitForExistence(timeout: 6))
        capture(app, "Filters")
        let apply = app.buttons["Apply"].firstMatch
        for _ in 0..<4 {
            if accounts.isHittable && accounts.frame.maxY < apply.frame.minY { break }
            app.swipeUp(velocity: .slow)
        }
        accounts.tap()
        XCTAssertTrue(app.buttons["Everyday checking"].waitForExistence(timeout: 5))
        app.buttons["Everyday checking"].tap()
        app.buttons["Savings"].tap()
        capture(app, "SelectAccounts")
        app.navigationBars.buttons.firstMatch.tap()
        capture(app, "Narrow")
        app.buttons["Apply"].tap()
        XCTAssertTrue(app.buttons["register.accounts"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["register.accounts"].label.contains("Everyday checking"))
        XCTAssertTrue(app.buttons["register.accounts"].label.contains("Savings"))
        capture(app, "Filtered")
        app.buttons["register.accounts"].tap()
        XCTAssertTrue(app.buttons["register.accounts"].waitForNonExistence(timeout: 5))
    }
}

extension NavigationTests {
    @MainActor func testEntryTypesAndBankSync() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-partialFeed"]
        app.openHousehold()
        let bank = app.buttons["Bank sync"].firstMatch
        XCTAssertTrue(bank.waitForExistence(timeout: 12))
        bank.tap()
        let sync = app.buttons["Sync now"].firstMatch
        XCTAssertTrue(sync.wait(for: \.isHittable, toEqual: true, timeout: 8))
        XCTAssertTrue(app.staticTexts["Savings didn’t sync"].exists)
        XCTAssertTrue(app.staticTexts["2 of 3 accounts synced"].exists)
        capture(app, "BankSync")
        sync.tap()
        XCTAssertTrue(app.staticTexts["SimpleFIN connected"].waitForExistence(timeout: 8))
        XCTAssertTrue(sync.wait(for: \.isEnabled, toEqual: true, timeout: 8))
        app.buttons["Done"].firstMatch.tap()
        app.navigate(to: "record")
        XCTAssertTrue(app.textFields["transaction.amount"].waitForExistence(timeout: 6))
        let modes = app.segmentedControls.firstMatch
        XCTAssertEqual(modes.buttons.count, 3)
        capture(app, "Expense")
        modes.buttons["Income"].tap()
        XCTAssertTrue(app.buttons["Refund"].waitForExistence(timeout: 4))
        capture(app, "Income")
        modes.buttons["Transfer"].tap()
        XCTAssertTrue(app.buttons["transaction.to"].firstMatch.waitForExistence(timeout: 5))
        capture(app, "Transfer")
    }
}

extension NavigationTests {
    @MainActor func testWidgetGallery() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-dashboard.owner.local", "default"]
        app.openHousehold()
        let customize = app.buttons["Customize Home"].firstMatch
        XCTAssertTrue(customize.waitForExistence(timeout: 12))
        customize.tap()
        let addButton = app.buttons["Add widget"].firstMatch
        XCTAssertTrue(addButton.waitForExistence(timeout: 6))
        capture(app, "EditDashboard")
        addButton.tap()
        let cash = app.buttons["Cash flow"].firstMatch
        XCTAssertTrue(cash.waitForExistence(timeout: 6))
        capture(app, "WidgetGallery")
        cash.tap()
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.wait(for: \.isHittable, toEqual: true, timeout: 6))
        save.tap()
        XCTAssertTrue(customize.waitForExistence(timeout: 6))
        let gear = app.buttons["Customize Cash flow"].firstMatch
        for _ in 0..<7 where !gear.isHittable { app.swipeUp() }
        XCTAssertTrue(gear.isHittable)
        capture(app, "AddedWidget")
    }
}

extension NavigationTests {
    @MainActor func testRecoveryHasNoDuplicateLoginMethods() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-existingProvider", "-deviceMethods"]
        app.openHousehold()
        let household = app.buttons["Household"].firstMatch
        XCTAssertTrue(household.waitForExistence(timeout: 12))
        household.tap()
        app.buttons["Security"].firstMatch.tap()
        app.buttons["security.profile"].firstMatch.tap()
        XCTAssertFalse(app.buttons["signIn.apple"].exists)
        XCTAssertTrue(app.buttons["Backup Email"].firstMatch.waitForExistence(timeout: 7))
        capture(app, "Recovery")
        // iPad can expose buttons on the presenting sheet in the accessibility tree.
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == 'Login methods' AND identifier != 'security.methods'")).count, 0)
        XCTAssertFalse(app.buttons["Passkeys"].exists)
        XCTAssertFalse(app.buttons["Password"].exists)
        let backup = app.buttons["Backup Email"].firstMatch
        backup.tap()
        let field = app.textFields["security.profile"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        field.tap()
        field.typeText("recovery@example.test")
        app.buttons["Save Backup Email"].firstMatch.tap()
        XCTAssertTrue(backup.waitForExistence(timeout: 6))
        XCTAssertEqual(backup.value as? String, "recovery@example.test")
        XCTAssertFalse(app.buttons["signIn.apple"].exists)
    }

    @MainActor func testDeviceFactor() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-deviceMethods"]
        app.openHousehold()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 12))
        app.buttons["Household"].firstMatch.tap()
        app.buttons["Security"].firstMatch.tap()
        XCTAssertTrue(app.switches["privacy.appLock"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["security.factor"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Set Up Authenticator"].firstMatch.waitForExistence(timeout: 7))
        XCTAssertFalse(app.buttons["signIn.apple"].exists)
        capture(app, "Factor")
        app.buttons["Set Up Authenticator"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["TESTONLY"].firstMatch.waitForExistence(timeout: 6))
    }

    @MainActor func testWebMember() {
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-webMember"]
        app.openHousehold()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 12))
        app.buttons["Household"].firstMatch.tap()
        app.buttons["Plan & billing"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Bundle"].firstMatch.waitForExistence(timeout: 7))
        XCTAssertTrue(app.descendants(matching: .any)["subscription.manageWeb"].firstMatch.exists)
        capture(app, "WebPlan")
    }

    @MainActor func testRegisteredDeviceLoginMethods() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-deviceMethods"]
        app.openHousehold()
        let household = app.buttons["Household"].firstMatch
        XCTAssertTrue(household.waitForExistence(timeout: 12))
        household.tap()
        let security = app.buttons["Security"].firstMatch
        XCTAssertTrue(security.waitForExistence(timeout: 6))
        security.tap()
        let methods = app.buttons["security.methods"].firstMatch
        XCTAssertTrue(methods.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "security.methods").count, 1)
        capture(app, "SecurityHub")
        methods.tap()
        let google = app.buttons["Connect Google"].firstMatch
        XCTAssertTrue(google.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["signIn.apple"].exists)
        XCTAssertTrue(app.buttons["Disconnect Apple"].exists)
        capture(app, "LoginMethods")
        app.buttons["Add passkey"].firstMatch.tap()
        XCTAssertTrue(app.textFields["Passkey name"].waitForExistence(timeout: 5))
        app.navigationBars["Passkeys"].buttons.firstMatch.tap()
        app.buttons["Password"].firstMatch.tap()
        app.buttons["Set or Change Password"].firstMatch.tap()
        XCTAssertTrue(app.textFields["verificationCode"].waitForExistence(timeout: 5))
    }
}
