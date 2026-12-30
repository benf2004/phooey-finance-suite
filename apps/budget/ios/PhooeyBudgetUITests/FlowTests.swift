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

    private func capture(_ name: String) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    private func goBack(in app: XCUIApplication) {
        // Compact devices can put Back in a side toolbar, outside the navigation bar.
        let back = app.buttons["BackButton"].firstMatch
        tap(back.exists ? back : app.navigationBars.buttons.firstMatch)
    }

    func testPlanSavesHaveSeparateDestinations() {
        let app = open()
        tap(app.buttons["Budget"])
        tap(app.buttons["Budget options"])
        tap(app.buttons["Budget Settings"])
        capture("BudgetSettings")
        tap(app.buttons["plan.spending"])
        XCTAssertTrue(app.navigationBars["Spending"].waitForExistence(timeout: 6))
        tap(app.buttons["Selected"])
        capture("Spending")
        tap(app.buttons["Save Spending"])
        tap(app.buttons["plan.spending"])
        XCTAssertTrue(app.buttons["Selected"].firstMatch.isSelected)
        tap(app.buttons["Cancel"])
        goBack(in: app)
        let savings = app.buttons["Savings & Envelopes"]
        reveal(savings, in: app)
        tap(savings)
        tap(app.buttons["plan.funding"])
        XCTAssertTrue(app.navigationBars["Funding"].waitForExistence(timeout: 6))
        let estimate = app.descendants(matching: .any)["plan.protectedThrough"].firstMatch
        XCTAssertTrue(estimate.waitForExistence(timeout: 6))
        capture("Funding")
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
        goBack(in: app)
        for _ in 0..<4 where !app.buttons["Budget options"].firstMatch.isHittable { app.swipeDown() }
        tap(app.buttons["Budget options"])
        tap(app.buttons["Budget Settings"])
        tap(app.buttons["plan.spending"])
        XCTAssertTrue(app.buttons["Selected"].firstMatch.isSelected)
        tap(app.buttons["Cancel"])
        tap(app.buttons["plan.calendar"])
        XCTAssertTrue(app.navigationBars["Calendar"].waitForExistence(timeout: 6))
        capture("Calendar")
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
        let expand = app.buttons["payee.showMatches"].firstMatch
        XCTAssertTrue(expand.wait(for: \.isHittable, toEqual: true, timeout: 6))
        // Typing also activates the software keyboard on a newly booted simulator.
        payee.typeText("M" + XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(expand.wait(for: \.isHittable, toEqual: true, timeout: 6))
        capture("Suggestions")
        tap(expand)
        XCTAssertTrue(app.buttons.matching(identifier: "payee.suggestion").count > 3)
        tap(expand)
        XCTAssertEqual(app.buttons.matching(identifier: "payee.suggestion").count, 3)
        payee.typeText("Market H")
        let match = app.buttons.matching(NSPredicate(format: "label == %@", "Market House")).firstMatch
        tap(match)
        XCTAssertEqual(payee.value as? String, "Market House")
        tap(app.navigationBars.buttons["Cancel"])
        tap(app.buttons["Discard Changes"])
    }

    func testLargeTextPayeeMatches() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-destination", "record", "-budgetAppearance", "dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL",
        ]
        app.openHousehold()
        let payee = app.textFields["transaction.payee"].firstMatch
        let field = payee.waitForExistence(timeout: 3) ? payee : app.textViews["transaction.payee"].firstMatch
        reveal(field, in: app)
        tap(field)
        field.typeText("M" + XCUIKeyboardKey.delete.rawValue)
        let expand = app.buttons["payee.showMatches"].firstMatch
        XCTAssertTrue(expand.wait(for: \.isHittable, toEqual: true, timeout: 6))
        capture("LargePayee")
        tap(expand)
        tap(expand)
        XCTAssertEqual(app.buttons.matching(identifier: "payee.suggestion").count, 3)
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

    func testClearIndividualDateBounds() {
        let app = open()
        tap(app.buttons["home.recent"])
        tap(app.buttons["transactions.filter"])
        tap(app.buttons["transactions.dates"])
        tap(app.buttons["Custom…"])
        let start = app.buttons["Clear From"].firstMatch
        let end = app.buttons["Clear Through"].firstMatch
        XCTAssertTrue(end.waitForExistence(timeout: 6))
        capture("DateBounds")
        tap(start)
        XCTAssertTrue(start.waitForNonExistence(timeout: 4))
        XCTAssertTrue(end.isHittable)
        tap(end)
        XCTAssertTrue(end.waitForNonExistence(timeout: 4))
        tap(app.buttons["Apply"])
        XCTAssertTrue(app.buttons["register.allDates"].waitForNonExistence(timeout: 5))
    }

    func testNoteAndTagsAreIndependent() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        // The editor remembers its last expansion even across test launches.
        let app = XCUIApplication()
        app.launchArguments = ["-destination", "record", "-prefs.owner.local.fields", "collapsed"]
        app.openHousehold()
        let details = app.buttons["More Details"].firstMatch
        reveal(details, in: app)
        tap(details)
        let tags = app.buttons["transaction.tagsToggle"].firstMatch
        let note = app.buttons["transaction.noteToggle"].firstMatch
        XCTAssertTrue(tags.waitForExistence(timeout: 6))
        XCTAssertTrue(note.wait(for: \.isHittable, toEqual: true, timeout: 5))
        capture("Entry")
        reveal(tags, in: app)
        tap(tags)
        tap(app.buttons["Add Weekend"])
        let input = app.textFields["tags.input"].firstMatch
        tap(input)
        input.typeText("Road trip\n")
        XCTAssertTrue(app.buttons["Remove Road trip"].waitForExistence(timeout: 5))
        capture("TagPicker")
        tap(app.buttons["tags.done"])
        XCTAssertTrue(tags.waitForNonExistence(timeout: 4))
        let remove = app.buttons["Remove Weekend"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        // Let XCTest scroll to the chip in the form, even on a secondary display.
        capture("TransactionTags")
        remove.tap()
        XCTAssertTrue(remove.waitForNonExistence(timeout: 4))
        XCTAssertTrue(app.buttons["Remove Road trip"].exists)
        XCTAssertTrue(note.exists)
        note.tap()
        XCTAssertTrue(note.waitForNonExistence(timeout: 4))
        XCTAssertTrue(app.textFields["transaction.note"].firstMatch.exists ||
                      app.textViews["transaction.note"].firstMatch.exists)
    }

    func testEditTagsAndSaveWithLargeText() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-destination", "accounts", "-budgetAppearance", "dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL",
        ]
        app.openHousehold()
        tap(app.buttons["Transactions"])
        tap(app.buttons["transactions.row.recent0"])
        tap(app.buttons["transaction.edit"])
        let choose = app.buttons["Choose tags"].firstMatch
        reveal(choose, in: app)
        tap(choose)
        // The underlying editor also has removal buttons for the same tags.
        let picker = app.collectionViews.containing(.textField, identifier: "tags.input").firstMatch
        tap(picker.buttons["Remove Essentials"])
        tap(picker.buttons["Add Essentials"])
        tap(picker.buttons["Add Weekend"])
        XCTAssertTrue(picker.buttons["Remove Essentials"].waitForExistence(timeout: 4))
        XCTAssertTrue(picker.buttons["Remove Weekend"].exists)
        capture("LargeTags")
        tap(app.buttons["tags.done"])
        tap(app.navigationBars.buttons["Save"])
        XCTAssertTrue(app.staticTexts["Weekend"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Essentials"].exists)
        capture("SavedTags")
    }

    func testCategoryOrderMenu() {
        let app = open("budget")
        tap(app.buttons["Budget options"])
        let order = app.buttons["Category Order"].firstMatch
        XCTAssertTrue(order.waitForExistence(timeout: 6))
        capture("BudgetMenu")
        tap(order)
        XCTAssertTrue(app.navigationBars["Category Order"].waitForExistence(timeout: 6))
    }

    func testLeaveHouseholdCanBeCancelled() {
        let app = open()
        tap(app.buttons["Household"])
        tap(app.buttons["Settings"])
        tap(app.buttons["Members"])
        tap(app.buttons["Leave Household"])
        let confirmation = app.alerts.buttons["Cancel"].firstMatch
        XCTAssertTrue(confirmation.waitForExistence(timeout: 5))
        XCTAssertTrue(app.alerts.buttons["Leave Household"].firstMatch.exists)
        capture("LeaveConfirmation")
        tap(confirmation)
        XCTAssertTrue(app.buttons["Leave Household"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(app.navigationBars["Members"].exists)
    }

    func testStatementRequiresFileBeforePreview() {
        let app = open("accounts")
        let files = app.buttons["Import & Export"]
        reveal(files, in: app)
        tap(files)
        tap(app.buttons["Import Statement"])
        let preview = app.buttons["Preview"].firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        XCTAssertFalse(preview.isEnabled)
        capture("StatementSetup")
        tap(app.buttons["Cancel"])
        XCTAssertTrue(app.navigationBars["Import & Export"].waitForExistence(timeout: 5))
    }

    func testRuleEditorFromAccounts() {
        let app = open("accounts")
        let organize = app.buttons["Organize"]
        reveal(organize, in: app)
        tap(organize)
        XCTAssertTrue(app.buttons["Transaction Templates"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Edit History"].exists)
        tap(app.buttons["Rules"])
        tap(app.buttons["Add Rule"])
        XCTAssertTrue(app.navigationBars["Add Rule"].waitForExistence(timeout: 5))
        let match = app.textFields["Payee contains"].firstMatch
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(match.isHittable)
        XCTAssertTrue(app.buttons["Category"].firstMatch.isHittable)
        XCTAssertFalse(save.isEnabled)
        XCTAssertFalse(app.textFields["Bank name contains"].exists)
        XCTAssertFalse(app.textFields["Set payee"].exists)
        capture("RuleSetup")
        tap(app.buttons["More Conditions"])
        XCTAssertTrue(app.textFields["Bank name contains"].waitForExistence(timeout: 4))
        tap(app.buttons["Cancel"])
        XCTAssertTrue(app.navigationBars["Rules"].waitForExistence(timeout: 5))
        tap(app.buttons["Add Rule"])
        tap(match)
        match.typeText("Local Orchard")
        XCTAssertFalse(save.isEnabled)
        tap(app.buttons["Category"])
        tap(app.buttons["Groceries"])
        tap(save)
        XCTAssertTrue(app.navigationBars["Rules"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Local Orchard' AND label CONTAINS 'Groceries'"))
            .firstMatch.waitForExistence(timeout: 5))
    }

    func testTransferPayeeActivity() {
        let app = open("accounts")
        let organize = app.buttons["Organize"]
        reveal(organize, in: app)
        tap(organize)
        tap(app.buttons["Payees"])
        let search = app.searchFields.firstMatch
        tap(search)
        search.typeText("Card payment")
        let match = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Card payment'")).firstMatch
        tap(match)
        tap(app.buttons["payee.transactions"])
        let row = app.buttons["payee.transaction.card-out"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.label.contains("Transfer"))
        capture("PayeeTransfer")
        tap(row)
        tap(app.buttons["Rename Payee"])
        let sheet = app.navigationBars["Rename Payee"].waitForExistence(timeout: 5)
        capture("RenameTransfer")
        XCTAssertTrue(sheet)
    }

    func testChooseFluentCategoryIcon() {
        let app = open("accounts")
        let organize = app.buttons["Organize"]
        reveal(organize, in: app)
        tap(organize)
        tap(app.buttons["Categories"])
        tap(app.buttons["Add Category"])
        let icon = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Icon'")).firstMatch
        tap(icon)
        let grid = app.navigationBars["Category Icon"]
        XCTAssertTrue(grid.waitForExistence(timeout: 6))
        capture("CategoryIcons")
        tap(app.buttons["House"])
        XCTAssertTrue(grid.waitForNonExistence(timeout: 6))
        let house = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Icon' AND label CONTAINS 'House'")).firstMatch
        XCTAssertTrue(house.waitForExistence(timeout: 6))
        capture("CategoryHouse")
        tap(house)
        let search = app.searchFields.firstMatch
        tap(search)
        search.typeText("gas pump")
        tap(app.buttons["Gas pump"])
        XCTAssertTrue(grid.waitForNonExistence(timeout: 6))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Gas pump'")).firstMatch.exists)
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

    func testInsightsSummaries() {
        let app = open("insights")
        tap(app.buttons["Cash flow"])
        let income = app.buttons["insights.income"]
        XCTAssertTrue(income.firstMatch.waitForExistence(timeout: 5))
        capture("CashFlow")
        tap(income)
        XCTAssertTrue(app.navigationBars["Income"].waitForExistence(timeout: 6))
        goBack(in: app)
        tap(app.buttons["insights.expense"])
        XCTAssertTrue(app.navigationBars["Expenses"].waitForExistence(timeout: 6))
        goBack(in: app)
        tap(app.buttons["Net worth"])
        let history = app.buttons["insights.sixMonths"]
        XCTAssertTrue(history.firstMatch.waitForExistence(timeout: 5))
        capture("NetWorth")
        tap(history)
        XCTAssertTrue(history.firstMatch.waitForNonExistence(timeout: 5))
        capture("NetWorthTrend")
        tap(app.buttons["Forecast"])
        XCTAssertTrue(app.buttons["insights.daily"].firstMatch.waitForExistence(timeout: 5))
        capture("Forecast")
        tap(app.buttons["insights.horizon"])
        tap(app.buttons["14 days"])
        XCTAssertEqual(app.buttons["insights.horizon"].firstMatch.value as? String, "14 days")
        tap(app.buttons["insights.horizon"])
        tap(app.buttons["Choose Start Date…"])
        tap(app.buttons["Apply"])
        tap(app.buttons["insights.daily"])
        XCTAssertTrue(app.navigationBars["Daily Balances"].waitForExistence(timeout: 6))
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
        goBack(in: app)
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

extension FlowTests {
    private func openFilterFixture() -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-filterFixture"]
        app.openHousehold()
        return app
    }

    func testQuickCategory() {
        let app = openFilterFixture()
        tap(app.buttons["home.recent"])
        tap(app.buttons["transactions.uncategorized"])
        XCTAssertFalse(app.buttons["transactions.row.bakery"].exists)
        tap(app.buttons["transactions.category.pending"])
        tap(app.buttons["Dining out"])
        tap(app.buttons["Save"])
        XCTAssertTrue(app.buttons["transactions.row.pending"].firstMatch.waitForNonExistence(timeout: 6))
        tap(app.buttons["Remove Uncategorized filter"])
        let category = app.buttons["transactions.category.pending"].firstMatch
        XCTAssertTrue(category.waitForExistence(timeout: 6))
        XCTAssertEqual(category.value as? String, "Dining out")
        tap(app.buttons["transactions.row.pending"])
        XCTAssertTrue(app.navigationBars["Transaction"].waitForExistence(timeout: 6))
    }

    func testBudgetPeriodAndCurrency() {
        let app = openFilterFixture()
        tap(app.buttons["home.recent"])
        tap(app.buttons["transactions.filter"])
        let date = app.buttons["transactions.dates"].firstMatch
        XCTAssertTrue(date.waitForExistence(timeout: 6))
        XCTAssertEqual(date.value as? String, "Budget Period")
        capture("CustomPeriod")
        tap(date)
        tap(app.buttons["Last Month"])
        XCTAssertEqual(date.value as? String, "Last Month")
        tap(date)
        tap(app.buttons["This Month"])
        XCTAssertEqual(date.value as? String, "This Month")
        tap(date)
        tap(app.buttons["Budget Period"])
        tap(app.buttons["transactions.currency"])
        tap(app.buttons["EUR"])
        tap(app.buttons["Apply"])
        let bakery = app.buttons["transactions.row.bakery"].firstMatch
        XCTAssertTrue(bakery.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["transactions.row.recent0"].exists)
        capture("MultiCurrency")
        tap(app.buttons["transactions.filter"])
        tap(app.buttons["Reset Filters"])
        // Keep the four current-period rows in view after clearing the status.
        tap(date)
        tap(app.buttons["Budget Period"])
        tap(app.buttons["Needs review"])
        tap(app.buttons["Apply"])
        XCTAssertTrue(bakery.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["transactions.row.pending"].exists)
        tap(app.buttons["transactions.filter"])
        tap(app.buttons["Pending"])
        tap(app.buttons["Apply"])
        XCTAssertTrue(app.buttons["transactions.row.pending"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(bakery.exists)
        capture("QuickFilter")
        tap(app.buttons["transactions.sort"])
        XCTAssertTrue(app.buttons["Amount"].firstMatch.waitForExistence(timeout: 5))
        capture("Sort")
        tap(app.buttons["Amount"])
        tap(app.buttons["Remove Pending filter"])
        XCTAssertTrue(app.buttons["Remove Pending filter"].firstMatch.waitForNonExistence(timeout: 5))
        // Both rows are dated today. Amount order puts -400 before -850,
        // reversing their order in the fixture even after the filter clears.
        let pending = app.buttons["transactions.row.pending"].firstMatch
        XCTAssertTrue(bakery.waitForExistence(timeout: 5))
        XCTAssertTrue(pending.exists)
        XCTAssertLessThan(pending.frame.minY, bakery.frame.minY)
    }

    func testForecastNeedsCashAndKeepsTheReportPeriod() {
        let app = open("insights")
        tap(app.buttons["insights.range"])
        tap(app.buttons["Last Month"])
        tap(app.buttons["Forecast"])
        tap(app.buttons["insights.filter"])
        tap(app.buttons["insights.account.USD.card"])
        XCTAssertTrue(app.staticTexts["insights.missingCash"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["insights.daily"].exists)
        tap(app.buttons["insights.clear"])
        XCTAssertTrue(app.buttons["insights.daily"].firstMatch.waitForExistence(timeout: 6))
        tap(app.buttons["Cash flow"])
        let range = app.buttons["insights.range"].firstMatch
        XCTAssertTrue(range.waitForExistence(timeout: 6))
        XCTAssertTrue((range.value as? String)?.contains("Last Month") == true)
    }

    func testForecastWithLimitedAccountHistory() {
        let app = openFilterFixture()
        tap(app.buttons["home.insights"])
        tap(app.buttons["Forecast"])
        let projection = app.buttons["insights.projection"].firstMatch
        tap(projection)
        tap(app.buttons["Historical"])
        XCTAssertEqual(projection.value as? String, "Historical")
        tap(app.buttons["insights.filter"])
        let travel = app.buttons["insights.account.EUR.travel"].firstMatch
        XCTAssertTrue(travel.waitForExistence(timeout: 6))
        if !travel.isHittable { app.buttons["insights.account.USD.card"].firstMatch.swipeUp() }
        tap(travel)
        XCTAssertTrue(app.buttons["insights.clear"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertEqual(projection.value as? String, "Scheduled")
        capture("LimitedHistory")
        tap(projection)
        XCTAssertTrue(app.buttons["Scheduled"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Historical"].exists)
    }

    func testReportAccountCurrency() {
        let app = openFilterFixture()
        tap(app.buttons["home.insights"])
        tap(app.buttons["insights.range"])
        tap(app.buttons["Budget Period"])
        tap(app.buttons["insights.filter"])
        let travel = app.buttons["insights.account.EUR.travel"].firstMatch
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        if !travel.isHittable {
            app.buttons["insights.account.USD.card"].firstMatch.swipeUp()
        }
        capture("AccountCurrency")
        tap(travel)
        let clear = app.buttons["insights.clear"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 6))
        XCTAssertTrue(clear.label.contains("EUR"))
        XCTAssertTrue(clear.label.contains("Travel wallet"))
        tap(clear)
        XCTAssertTrue(clear.waitForNonExistence(timeout: 5))
    }

    func testNativeScreens() {
        let app = open()
        tap(app.buttons["home.recent"])
        let filter = app.buttons["transactions.filter"]
        XCTAssertTrue(filter.firstMatch.waitForExistence(timeout: 6))
        capture("Register")
        tap(filter)
        XCTAssertTrue(app.buttons["Reset Filters"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["transactions.currency"].exists)
        XCTAssertTrue(app.buttons["Needs review"].firstMatch.isHittable)
        capture("Filters")
        tap(app.buttons["Cancel"])
        app.navigationBars.buttons.firstMatch.tap()
        tap(app.buttons["home.insights"])
        XCTAssertTrue(app.buttons["insights.range"].firstMatch.waitForExistence(timeout: 6))
        capture("Insights")
        tap(app.buttons["insights.filter"])
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        capture("ReportFilters")
        tap(app.buttons["Cancel"])
        tap(app.buttons["Budget"])
        tap(app.buttons["budget.newLimit"])
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        capture("Limit")
        tap(app.buttons["Cancel"])
        tap(app.buttons["Home"])
        tap(app.buttons["Add Transaction"])
        XCTAssertTrue(app.textFields["transaction.amount"].firstMatch.waitForExistence(timeout: 6))
        capture("Entry")
    }
}

extension FlowTests {
    private func openSettingsDemo() -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-budgetAppearance", "light"]
        app.openHousehold()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 14))
        return app
    }

    private func settings(_ app: XCUIApplication) {
        tap(app.buttons["Household"])
        tap(app.buttons["Settings"])
        XCTAssertTrue(app.buttons["Preferences"].firstMatch.waitForExistence(timeout: 6))
    }

    func testDailyNavigation() {
        let app = openSettingsDemo()
        XCTAssertTrue(app.buttons["home.insights"].firstMatch.waitForExistence(timeout: 6))
        capture("Home")
        tap(app.buttons["Transactions"])
        XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 6))
        capture("Transactions")
        XCTAssertTrue(app.buttons["Add Transaction"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "Add Transaction").count, 1)
        tap(app.buttons["transactions.filter"])
        tap(app.buttons["Pending"])
        capture("QuickFilters")
        tap(app.buttons["Apply"])
        tap(app.buttons["Home"])
        tap(app.buttons["home.insights"])
        XCTAssertTrue(app.buttons["insights.range"].firstMatch.waitForExistence(timeout: 6))
        capture("Insights")
        tap(app.buttons["insights.range"])
        tap(app.buttons["Last Month"])
        tap(app.buttons["Transactions"])
        XCTAssertTrue(app.buttons["Remove Pending filter"].firstMatch.waitForExistence(timeout: 6))
        // The native iPad tab strip scrolls to Insights in portrait.
        if !app.buttons["Home"].firstMatch.isHittable {
            app.buttons["Transactions"].firstMatch.swipeRight()
        }
        tap(app.buttons["Home"])
        if !app.buttons["insights.range"].firstMatch.exists { tap(app.buttons["home.insights"]) }
        XCTAssertTrue(app.buttons["insights.range"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue((app.buttons["insights.range"].firstMatch.value as? String)?.hasPrefix("Last Month") == true)
    }

    func testAboutBudget() {
        let app = openSettingsDemo()
        settings(app)
        tap(app.buttons["About Budget"])
        XCTAssertTrue(app.navigationBars["About Budget"].waitForExistence(timeout: 8))
        capture("About")
    }

    func testSettingsOverview() {
        let app = openSettingsDemo()
        settings(app)
        for name in ["Household Data", "Bank Connections", "Import & Export", "Period & Accounts"] {
            XCTAssertFalse(app.buttons[name].exists)
        }
        capture("Settings")
        tap(app.buttons["River household"])
        XCTAssertTrue(app.navigationBars["Household Details"].waitForExistence(timeout: 6))
        capture("Household")
        tap(app.buttons["Connected Assistants"])
        XCTAssertTrue(app.staticTexts["No assistants have access."].waitForExistence(timeout: 6))
        capture("Assistants")
        tap(app.navigationBars.buttons.firstMatch)
        tap(app.navigationBars.buttons.firstMatch)
        tap(app.buttons["Members"])
        XCTAssertTrue(app.buttons["Invite Member"].firstMatch.waitForExistence(timeout: 5))
        capture("Members")
        tap(app.buttons["Invite Member"])
        XCTAssertTrue(app.buttons["Create Link"].firstMatch.waitForExistence(timeout: 5))
        capture("Invitation")
    }

    func testPushSettings() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-pushDemo", "-budgetAppearance", "light"]
        app.openHousehold()
        settings(app)
        tap(app.buttons["Reminders"])
        tap(app.buttons["reminders.push"])
        for title in ["New Transactions", "Budget Changes", "Quiet Hours"] {
            if title == "Quiet Hours" {
                capture("Push topics")
                app.swipeUp()
            }
            let control = app.switches[title].firstMatch
            XCTAssertTrue(control.waitForExistence(timeout: 6))
            XCTAssertEqual(control.value as? String, "0")
            control.coordinate(withNormalizedOffset: CGVector(dx: 0.91, dy: 0.5)).tap()
            XCTAssertEqual(control.value as? String, "1")
        }
        capture("Push settings")
        tap(app.buttons["Save"])
        tap(app.buttons["reminders.push"])
        let restored = app.switches["New Transactions"].firstMatch
        XCTAssertTrue(restored.waitForExistence(timeout: 6))
        XCTAssertEqual(restored.value as? String, "1")
        XCTAssertEqual(app.switches["Quiet Hours"].firstMatch.value as? String, "1")
        let off = app.buttons["Turn Off All Push Notifications"].firstMatch
        if !off.isHittable { app.swipeUp() }
        tap(off)
        tap(app.buttons["reminders.push"])
        XCTAssertTrue(restored.waitForExistence(timeout: 6))
        XCTAssertEqual(restored.value as? String, "0")
    }

    func testPersonalSettings() {
        let app = openSettingsDemo()
        settings(app)
        tap(app.buttons["Preferences"])
        XCTAssertTrue(app.buttons["Display"].firstMatch.waitForExistence(timeout: 6))
        capture("Preferences")
        tap(app.buttons["Display"])
        XCTAssertTrue(app.navigationBars["Display"].waitForExistence(timeout: 6))
        capture("Display")
        goBack(in: app)
        goBack(in: app)
        tap(app.buttons["Reminders"])
        XCTAssertTrue(app.switches["Weekly Digest"].firstMatch.waitForExistence(timeout: 6))
        capture("Reminders")
        tap(app.buttons["reminders.email"])
        XCTAssertTrue(app.switches["Upcoming Payments"].firstMatch.waitForExistence(timeout: 5))
        capture("Email")
        goBack(in: app)
        goBack(in: app)
        tap(app.buttons["My Account"])
        XCTAssertTrue(app.buttons["Sign-in & Security"].firstMatch.waitForExistence(timeout: 6))
        capture("MyAccount")
        tap(app.buttons["Delete Phooey Account"])
        XCTAssertTrue(app.navigationBars["Confirm Your Identity"].firstMatch.waitForExistence(timeout: 6))
    }

    func testBankSchedule() {
        let app = openSettingsDemo()
        tap(app.buttons["Accounts"])
        let banks = app.buttons["Bank Connections"].firstMatch
        XCTAssertTrue(app.buttons["accounts.transferMatches"].firstMatch.waitForExistence(timeout: 8))
        capture("Accounts")
        reveal(banks, in: app)
        tap(banks)
        XCTAssertTrue(app.buttons["bank.time"].firstMatch.waitForExistence(timeout: 6))
        tap(app.buttons["Twice daily"])
        XCTAssertTrue(app.buttons["bank.time.1"].firstMatch.waitForExistence(timeout: 6))
        capture("TwiceDaily")
        tap(app.buttons["Once daily"])
        XCTAssertTrue(app.buttons["bank.time.1"].firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.buttons["bank.time"].firstMatch.waitForExistence(timeout: 8))
        capture("Bank")
    }
}
