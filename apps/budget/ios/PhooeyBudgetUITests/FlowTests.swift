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
        app.navigate(to: "budget")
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
        tap(app.buttons["Budget"])
        for _ in 0..<4 where !app.buttons["Budget options"].firstMatch.isHittable { app.swipeDown() }
        tap(app.buttons["Budget options"])
        tap(app.buttons["Budget Settings"])
        tap(app.buttons["plan.spending"])
        XCTAssertTrue(app.buttons["Selected"].firstMatch.isSelected)
        tap(app.buttons["Cancel"])
        tap(app.buttons["plan.calendar"])
        XCTAssertTrue(app.navigationBars["Calendar"].waitForExistence(timeout: 6))
        capture("Calendar")
        XCTAssertTrue(app.buttons["Save"].firstMatch.waitForExistence(timeout: 5))
        let interval = app.steppers["plan.cadenceInterval"].firstMatch
        XCTAssertTrue(interval.waitForExistence(timeout: 5))
        interval.buttons["plan.cadenceInterval-Increment"].tap()
        XCTAssertEqual(interval.value as? String, "2")
        capture("TwoMonthPreview")
        tap(app.buttons["Cancel"])
        tap(app.buttons["Discard Changes"])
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
        app.navigate(to: "record")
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
        let match = app.buttons.matching(identifier: "payee.suggestion")
            .matching(NSPredicate(format: "label CONTAINS %@", "Market House")).firstMatch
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
        let tags = app.buttons["transaction.tagsToggle"].firstMatch
        let note = app.descendants(matching: .any)["transaction.note"].firstMatch
        reveal(tags, in: app)
        XCTAssertTrue(tags.waitForExistence(timeout: 6))
        XCTAssertTrue(note.waitForExistence(timeout: 5))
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
        reveal(note, in: app)
        note.tap()
        let field = app.textViews["transaction.note"].firstMatch
        let editor = field.exists ? field : app.textFields["transaction.note"].firstMatch
        XCTAssertTrue(editor.exists)
        editor.typeText("Dinner with friends")
        XCTAssertEqual(editor.value as? String, "Dinner with friends")
        capture("NoteExpanded")
    }

    func testEditTagsAndSaveWithLargeText() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-destination", "accounts", "-budgetAppearance", "dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL",
        ]
        app.openHousehold()
        app.navigate(to: "transactions")
        tap(app.buttons["transactions.row.recent0"])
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
        XCTAssertTrue(app.navigationBars["Edit Transaction"].waitForNonExistence(timeout: 6))
        tap(app.buttons["transactions.row.recent0"])
        reveal(choose, in: app)
        XCTAssertTrue(app.buttons["Remove Weekend"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Remove Essentials"].firstMatch.exists)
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
        reveal(app.buttons["Members"], in: app)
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
        capture("FileCenter")
        tap(app.buttons["Import Statement"])
        let preview = app.buttons["Preview"].firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        XCTAssertFalse(preview.isEnabled)
        capture("StatementSetup")
        tap(app.buttons["Cancel"])
        XCTAssertTrue(app.navigationBars["Import & Export"].waitForExistence(timeout: 5))
    }

    func testOrganizeCategories() {
        let app = open()
        tap(app.buttons["Wallet"])
        let organize = app.buttons["Organize"].firstMatch
        reveal(organize, in: app)
        tap(organize)
        XCTAssertTrue(app.navigationBars["Organize"].waitForExistence(timeout: 6))
        capture("Organize")
        tap(app.buttons["Categories"])
        let parent = app.buttons["categories.row.cat0"].firstMatch
        let rent = app.buttons["categories.row.rent"].firstMatch
        XCTAssertTrue(parent.waitForExistence(timeout: 6))
        XCTAssertFalse(rent.exists)
        capture("Categories")
        tap(parent)
        XCTAssertTrue(rent.waitForExistence(timeout: 5))
        tap(app.buttons["categories.row.repairs"])
        XCTAssertTrue(app.buttons["categories.row.plumbing"].waitForExistence(timeout: 5))
        capture("Expanded")
        tap(app.buttons["categories.options.cat0"])
        tap(app.buttons["Add subcategory"])
        XCTAssertTrue(app.navigationBars["Add Category"].waitForExistence(timeout: 5))
        capture("NewChild")
        tap(app.buttons["Cancel"])
        tap(parent)
        XCTAssertTrue(rent.waitForNonExistence(timeout: 4))
        tap(app.buttons["Reorder"])
        XCTAssertTrue(app.navigationBars["Category Order"].waitForExistence(timeout: 6))
        capture("Reorder")
        let housing = app.cells.containing(.staticText, identifier: "Housing").firstMatch
        let groceries = app.cells.containing(.staticText, identifier: "Groceries").firstMatch
        XCTAssertTrue(housing.waitForExistence(timeout: 5))
        XCTAssertLessThan(housing.frame.midY, groceries.frame.midY)
        // The native handle is inset by a fixed distance, even in a wide iPad sheet.
        let handle = housing.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
            .withOffset(CGVector(dx: -32, dy: 0))
        let target = handle.withOffset(CGVector(dx: 0, dy: groceries.frame.height * 1.35))
        handle.press(forDuration: 0.6, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.45)
        capture("Reordered")
        XCTAssertGreaterThan(housing.frame.midY, groceries.frame.midY)
        tap(app.buttons["Save"])
        XCTAssertTrue(app.navigationBars["Category Order"].waitForNonExistence(timeout: 8))
        let first = app.buttons["categories.row.cat1"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(parent.frame.midY, first.frame.midY)
        tap(parent)
        XCTAssertTrue(rent.waitForExistence(timeout: 5))
    }

    func testOrganizationPanels() {
        let app = open()
        tap(app.buttons["Wallet"])
        let organize = app.buttons["Organize"].firstMatch
        reveal(organize, in: app)
        tap(organize)
        for name in ["Tags", "Rules", "Payees", "Transaction Templates"] {
            tap(app.buttons[name])
            let title = name == "Transaction Templates" ? "Templates" : name
            XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 6))
            capture(title)
            goBack(in: app)
        }
    }

    func testSettingsInDarkMode() {
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-budgetAppearance", "dark"]
        app.openHousehold()
        settings(app)
        capture("DarkSettings")
        tap(app.buttons["Appearance"])
        XCTAssertTrue(app.switches["Compact Rows"].firstMatch.waitForExistence(timeout: 6))
        capture("DarkAppearance")
        goBack(in: app)
        reveal(app.buttons["Categories"], in: app)
        tap(app.buttons["Categories"])
        tap(app.buttons["categories.row.cat0"])
        XCTAssertTrue(app.buttons["categories.row.rent"].waitForExistence(timeout: 6))
        capture("DarkCategories")
    }

    func testWalletBottomClearance() {
        let app = open()
        let wallet = app.buttons["Wallet"].firstMatch
        tap(wallet)
        let trash = app.buttons["Trash"].firstMatch
        XCTAssertTrue(trash.waitForExistence(timeout: 6))
        app.swipeUp(velocity: .fast)
        capture("WalletBottom")
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertLessThan(trash.frame.maxY, wallet.frame.minY)
        }
        tap(trash)
        XCTAssertTrue(app.navigationBars["Trash"].waitForExistence(timeout: 6))
        capture("Trash")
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
        let transactions = app.buttons["Wallet"].firstMatch
        XCTAssertTrue(transactions.wait(for: \.isSelected, toEqual: true, timeout: 6))
        tap(app.buttons["register.allDates"])
        XCTAssertTrue(app.buttons["register.allDates"].waitForNonExistence(timeout: 5))
        tap(app.buttons["transactions.row.recent0"])
        XCTAssertTrue(app.navigationBars["Edit Transaction"].waitForExistence(timeout: 6))
        tap(app.buttons["Cancel"])
        tap(app.buttons["Home"])
        tap(recent)
        XCTAssertTrue(app.buttons["register.allDates"].waitForExistence(timeout: 6))
        XCTAssertTrue(transactions.isSelected)
    }

    func testInsightsSummaries() {
        let app = open("insights")
        tap(app.buttons["Cash flow"])
        let income = app.buttons["insights.income"]
        XCTAssertTrue(income.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["insights.flowChart"].firstMatch.waitForExistence(timeout: 5))
        capture("DailyCashFlow")
        tap(income)
        XCTAssertTrue(app.navigationBars["Income"].waitForExistence(timeout: 6))
        goBack(in: app)
        tap(app.buttons["insights.expense"])
        XCTAssertTrue(app.navigationBars["Expenses"].waitForExistence(timeout: 6))
        goBack(in: app)
        tap(app.buttons["Net worth"])
        let history = app.buttons["insights.sixMonths"]
        XCTAssertTrue(history.firstMatch.waitForExistence(timeout: 5))
        let chart = app.descendants(matching: .any)["worth.chart"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 6))
        chart.tap()
        tap(app.buttons["worth.clearSelection"])
        capture("NetWorth")
        tap(history)
        XCTAssertTrue(history.firstMatch.waitForNonExistence(timeout: 5))
        capture("NetWorthTrend")
        XCTAssertFalse(app.buttons["Forecast"].exists)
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

    func testPivotClearance() {
        let app = open()
        tap(app.buttons["Insights"])
        reveal(app.buttons["Pivot"], in: app)
        tap(app.buttons["Pivot"])
        let frozen = app.staticTexts["pivot.frozen"].firstMatch
        XCTAssertTrue(frozen.waitForExistence(timeout: 8))
        let x = frozen.frame.minX
        capture("Pivot")
        let values = app.scrollViews["pivot.values"].firstMatch
        XCTAssertTrue(values.waitForExistence(timeout: 6))
        let total = app.staticTexts["pivot.total"].firstMatch
        let initial = total.frame.minX
        values.swipeLeft()
        XCTAssertEqual(frozen.frame.minX, x, accuracy: 1)
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertLessThan(total.frame.minX, initial)
        }
        capture("PivotScrolled")
        app.swipeUp(velocity: .fast)
        let save = app.buttons["Save View"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertLessThan(save.frame.maxY, app.buttons["Insights"].firstMatch.frame.minY)
        }
        capture("PivotEnd")
        tap(save)
        reveal(app.textFields["View name"], in: app)
        tap(app.textFields["View name"])
    }

    func testPendingAndDuplicates() {
        let app = openFilterFixture()
        app.navigate(to: "accounts")
        reveal(app.buttons["Pending & Duplicates"], in: app)
        tap(app.buttons["Pending & Duplicates"])
        XCTAssertTrue(app.buttons["Pending (1)"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["pending.post.pending"].firstMatch.waitForExistence(timeout: 5))
        capture("Pending")
        let duplicates = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Duplicates ('"))
        tap(duplicates.firstMatch)
        tap(app.buttons["Review"])
        XCTAssertTrue(app.navigationBars["Merge Duplicates"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Merge into'")).firstMatch.exists)
        capture("Merge")
        tap(app.buttons["Cancel"])
        capture("Duplicates")
        tap(app.buttons["Keep Both"])
        tap(app.buttons["Pending (1)"])
        let coffee = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Corner Coffee'")).firstMatch
        XCTAssertTrue(coffee.waitForExistence(timeout: 6))
        coffee.swipeLeft()
        tap(app.buttons["Post"])
        tap(app.buttons["Mark as Posted"])
        XCTAssertTrue(app.buttons["Pending (0)"].firstMatch.waitForExistence(timeout: 6))
    }

    func testQuickCategory() {
        let app = openFilterFixture()
        tap(app.buttons["home.recent"])
        reveal(app.buttons["transactions.uncategorized"], in: app)
        tap(app.buttons["transactions.uncategorized"])
        XCTAssertFalse(app.buttons["transactions.row.bakery"].exists)
        let pending = app.buttons["transactions.row.pending"].firstMatch
        XCTAssertTrue(pending.wait(for: \.isHittable, toEqual: true, timeout: 6))
        let start = pending.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5))
        let end = pending.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertTrue(app.navigationBars["Change Category"].waitForExistence(timeout: 6))
        tap(app.buttons["Dining out"])
        tap(app.buttons["Save"])
        XCTAssertTrue(app.buttons["transactions.row.pending"].firstMatch.waitForNonExistence(timeout: 6))
        tap(app.buttons["Remove Uncategorized filter"])
        reveal(pending, in: app)
        XCTAssertTrue(pending.waitForExistence(timeout: 6))
        XCTAssertTrue(pending.label.contains("Dining out"), pending.label)
        tap(pending)
        XCTAssertTrue(app.navigationBars["Edit Transaction"].waitForExistence(timeout: 6))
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
        reveal(app.buttons["Needs review"], in: app)
        tap(app.buttons["Needs review"])
        tap(app.buttons["Apply"])
        XCTAssertTrue(bakery.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["transactions.row.pending"].exists)
        tap(app.buttons["transactions.filter"])
        reveal(app.buttons["Pending"], in: app)
        tap(app.buttons["Pending"])
        tap(app.buttons["Apply"])
        XCTAssertTrue(app.buttons["transactions.row.pending"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(bakery.exists)
        let chip = app.buttons["Remove Pending filter"].firstMatch
        XCTAssertTrue(chip.isHittable)
        XCTAssertLessThanOrEqual(chip.frame.maxX, app.frame.maxX)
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

    func testReportAccountCurrency() {
        let app = openFilterFixture()
        app.navigate(to: "insights")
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
        XCTAssertTrue(app.segmentedControls["include.Transfers"].firstMatch.isHittable)
        capture("Filters")
        tap(app.buttons["Cancel"])
        tap(app.buttons["Home"])
        app.navigate(to: "insights")
        XCTAssertTrue(app.buttons["insights.range"].firstMatch.waitForExistence(timeout: 6))
        capture("Insights")
        tap(app.buttons["insights.filter"])
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        capture("ReportFilters")
        tap(app.buttons["Cancel"])
        app.navigate(to: "budget")
        tap(app.buttons["budget.newLimit"])
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        capture("Limit")
        tap(app.buttons["Cancel"])
        tap(app.buttons["Home"])
        app.navigate(to: "record")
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
        XCTAssertTrue(app.buttons["Appearance"].firstMatch.waitForExistence(timeout: 6))
    }

    func testDailyNavigation() {
        let app = openSettingsDemo()
        XCTAssertTrue(app.buttons["Insights"].firstMatch.waitForExistence(timeout: 6))
        capture("Home")
        app.navigate(to: "transactions")
        XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 6))
        capture("Transactions")
        XCTAssertTrue(app.buttons["Add Transaction"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "Add Transaction").count, 1)
        tap(app.buttons["transactions.filter"])
        reveal(app.buttons["Pending"], in: app)
        tap(app.buttons["Pending"])
        capture("QuickFilters")
        tap(app.buttons["Apply"])
        tap(app.buttons["Home"])
        app.navigate(to: "insights")
        XCTAssertTrue(app.buttons["insights.range"].firstMatch.waitForExistence(timeout: 6))
        capture("Insights")
        tap(app.buttons["insights.range"])
        tap(app.buttons["Last Month"])
        tap(app.buttons["Wallet"])
        XCTAssertTrue(app.buttons["Remove Pending filter"].firstMatch.waitForExistence(timeout: 6))
        // The native iPad tab strip scrolls to Insights in portrait.
        if !app.buttons["Home"].firstMatch.isHittable {
            app.buttons["Wallet"].firstMatch.swipeRight()
        }
        tap(app.buttons["Home"])
        tap(app.buttons["Insights"])
        XCTAssertTrue(app.buttons["insights.range"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue((app.buttons["insights.range"].firstMatch.value as? String)?.hasPrefix("Last Month") == true)
    }

    func testSettingsTools() {
        let app = openSettingsDemo()
        settings(app)
        for (label, captureName) in [("Widgets", "Widgets"), ("Categories", "AccountCategories"), ("Sync Queue", "Queue")] {
            reveal(app.buttons[label], in: app)
            tap(app.buttons[label])
            XCTAssertTrue(app.navigationBars[label].waitForExistence(timeout: 6))
            capture(captureName)
            goBack(in: app)
        }
    }

    func testAboutBudget() {
        let app = openSettingsDemo()
        settings(app)
        reveal(app.buttons["About Budget"], in: app)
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
        reveal(app.buttons["River household"], in: app)
        tap(app.buttons["River household"])
        XCTAssertTrue(app.navigationBars["Household Details"].waitForExistence(timeout: 6))
        capture("Household")
        tap(app.buttons["Connected Assistants"])
        XCTAssertTrue(app.staticTexts["No assistants have access."].waitForExistence(timeout: 6))
        capture("Assistants")
    }

    func testAppLock() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-testAppLock", "-resetLock"]
        app.openHousehold()
        settings(app)
        tap(app.buttons["Security"])
        let control = app.switches["privacy.appLock"].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 6))
        XCTAssertEqual(control.value as? String, "0")
        tap(control.switches.firstMatch.exists ? control.switches.firstMatch : control)
        XCTAssertEqual(control.value as? String, "1")
        capture("LockPreferences")
        XCUIApplication(bundleIdentifier: "com.apple.Preferences").activate()
        XCTAssertNotEqual(app.state, .runningForeground)
        app.activate()
        let unlock = app.buttons["Unlock Budget"].firstMatch
        XCTAssertTrue(unlock.waitForExistence(timeout: 8))
        XCTAssertFalse(control.exists && control.isHittable)
        capture("BudgetLocked")
        tap(unlock)
        XCTAssertTrue(control.waitForExistence(timeout: 6))
        XCTAssertEqual(control.value as? String, "1")

        app.terminate()
        app.launchArguments = ["-settingsDemo", "-testAppLock"]
        app.launch()
        tap(unlock)
        settings(app)
        tap(app.buttons["Security"])
        XCTAssertTrue(control.waitForExistence(timeout: 6))
        tap(control.switches.firstMatch.exists ? control.switches.firstMatch : control)
        XCTAssertEqual(control.value as? String, "0")
    }

    func testInvitationAccess() {
        let app = openSettingsDemo()
        settings(app)
        reveal(app.buttons["Members"], in: app)
        tap(app.buttons["Members"])
        XCTAssertTrue(app.buttons["Invite Member"].firstMatch.waitForExistence(timeout: 5))
        capture("Members")
        tap(app.buttons["Invite Member"])
        XCTAssertTrue(app.buttons["Create Link"].firstMatch.waitForExistence(timeout: 5))
        let viewer = app.buttons["Viewer"].firstMatch
        let editor = app.buttons["Editor"].firstMatch
        XCTAssertTrue(viewer.isSelected)
        XCTAssertFalse(editor.isSelected)
        capture("Invitation")
        tap(editor)
        XCTAssertTrue(editor.isSelected)
        XCTAssertFalse(viewer.isSelected)
        tap(viewer)
        XCTAssertTrue(viewer.isSelected)
        XCTAssertFalse(editor.isSelected)

        let email = app.textFields["Email address"].firstMatch
        tap(email)
        email.typeText("invite@example.com\n")
        let create = app.buttons["Create Link"].firstMatch
        XCTAssertTrue(create.isEnabled)
        capture("CreateLinkReady")
        app.switches["Send by email"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.91, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["Send Invitation"].firstMatch.waitForExistence(timeout: 3))
        capture("SendInvitationReady")
    }

    func testPushSettings() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-pushDemo", "-budgetAppearance", "light"]
        app.openHousehold()
        settings(app)
        tap(app.buttons["settings.notifications"])
        tap(app.buttons["reminders.push"])
        for title in ["New Transactions", "Budget Changes", "Quiet Hours"] {
            if title == "Quiet Hours" {
                capture("Push topics")
                app.swipeUp()
            }
            let control = app.switches[title].firstMatch
            XCTAssertTrue(control.waitForExistence(timeout: 6))
            XCTAssertEqual(control.value as? String, "0")
            tap(control.switches.firstMatch.exists ? control.switches.firstMatch : control)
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

    func testCompactRowsAcrossTabs() {
        let app = open("transactions")
        let row = app.buttons["transactions.row.recent0"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        let original = row.frame.height
        for (index, tab) in ["Home", "Plan", "Insights", "Wallet"].enumerated() {
            tap(app.buttons[tab])
            if tab == "Wallet" { tap(app.buttons[tab]) }
            tap(app.buttons["Household"])
            if index == 0 { capture("HouseholdDisplay") }
            tap(app.buttons["Appearance"])
            let compact = app.switches["Compact Rows"].firstMatch
            tap(compact.switches.firstMatch.exists ? compact.switches.firstMatch : compact)
            goBack(in: app)
            tap(app.buttons["Done"])
            if tab == "Wallet" {
                reveal(app.buttons["Transactions"], in: app)
                tap(app.buttons["Transactions"])
            }
            else { tap(app.buttons["Wallet"]) }
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            if index.isMultiple(of: 2) {
                XCTAssertNotEqual(row.frame.height, original)
            } else {
                XCTAssertEqual(row.frame.height, original, accuracy: 1)
            }
        }
    }

    func testCompactRowsMenu() {
        let app = open("transactions")
        let row = app.buttons["transactions.row.recent0"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        let original = row.frame.height
        tap(app.buttons["transactions.sort"])
        capture("SortAndDisplay")
        tap(app.buttons["Compact Rows"])
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertNotEqual(row.frame.height, original)
        tap(app.buttons["transactions.sort"])
        tap(app.buttons["Compact Rows"])
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertEqual(row.frame.height, original, accuracy: 1)
    }

    func testCompactRows() {
        continueAfterFailure = false
        let app = XCUIApplication()
        func showTransactions(_ density: String) -> XCUIElement {
            // A single period contains both categorized and uncategorized rows.
            app.launchArguments = ["-prefs.owner.local.density", density, "-filterFixture"]
            app.openHousehold()
            tap(app.buttons["home.recent"])
            let row = app.buttons["transactions.row.recent0"].firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 8))
            return row
        }
        let regular = showTransactions("regular")
        let regularHeight = regular.frame.height
        let filter = app.buttons["transactions.uncategorized"].firstMatch
        capture("StandardTransactions")
        reveal(filter, in: app)
        XCTAssertGreaterThanOrEqual(filter.frame.height, 44)
        tap(filter)
        XCTAssertTrue(regular.waitForNonExistence(timeout: 5))
        app.terminate()
        let compact = showTransactions("compact")
        capture("CompactTransactions")
        XCTAssertGreaterThanOrEqual(compact.frame.height, 44)
        XCTAssertLessThan(compact.frame.height, regularHeight)
        XCTAssertTrue(compact.label.contains("Market House"))
        reveal(filter, in: app)
        XCTAssertGreaterThanOrEqual(filter.frame.height, 44)
        tap(filter)
        XCTAssertTrue(compact.waitForNonExistence(timeout: 5))
        app.navigate(to: "accounts")
        XCTAssertTrue(app.navigationBars["Accounts"].waitForExistence(timeout: 6))
        capture("CompactAccounts")
        app.navigate(to: "budget")
        XCTAssertTrue(app.buttons["budget.newLimit"].firstMatch.waitForExistence(timeout: 6))
        capture("CompactBudget")
    }

    func testAccountSecurity() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-settingsDemo", "-existingProvider"]
        app.openHousehold()
        settings(app)
        tap(app.buttons["Security"])
        tap(app.buttons["Sign-in & Security"])
        tap(app.buttons["signIn.apple"])
        let name = app.buttons["Display Name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 8))
        capture("Security")
        tap(name)
        capture("Name")
        tap(app.navigationBars["Display Name"].buttons.firstMatch)
        for page in ["Login methods", "Two-Factor Authentication", "Devices", "Backup Phone", "Delete Account"] {
            let row = app.buttons[page].firstMatch
            row.tap()
            XCTAssertTrue(app.navigationBars[page].firstMatch.waitForExistence(timeout: 5))
            capture(page)
            if page == "Login methods" {
                tap(app.buttons["Add passkey"])
                XCTAssertTrue(app.textFields["Passkey name"].firstMatch.waitForExistence(timeout: 5))
                capture("AddPasskey")
                tap(app.navigationBars["Passkeys"].buttons.firstMatch)
            }
            if page == "Two-Factor Authentication" {
                tap(app.buttons["Set Up Authenticator"])
                XCTAssertTrue(app.textFields["verificationCode"].firstMatch.waitForExistence(timeout: 5))
                capture("Authenticator")
            }
            if page == "Delete Account" {
                tap(app.buttons["Review Account Deletion"])
                XCTAssertTrue(app.buttons["Permanently Delete Account"].firstMatch.waitForExistence(timeout: 5))
                XCTAssertFalse(app.buttons["Permanently Delete Account"].firstMatch.isEnabled)
                capture("Review")
            }
            app.navigationBars[page].buttons.firstMatch.tap()
        }
        let backup = app.buttons["Backup Email"].firstMatch
        backup.tap()
        let field = app.textFields["security.profile"].firstMatch
        tap(field)
        field.typeText("other")
        let save = app.buttons["Save Backup Email"].firstMatch
        XCTAssertFalse(save.isEnabled)
        field.typeText("@example.test")
        capture("Backup")
        tap(save)
        XCTAssertTrue(backup.waitForExistence(timeout: 6))
        XCTAssertEqual(backup.value as? String, "other@example.test")
        tap(app.buttons["Sign-in email"])
        capture("Credentials")
        tap(app.buttons["Change Email"])
        XCTAssertTrue(app.textFields["New email"].firstMatch.waitForExistence(timeout: 5))
        capture("ChangeEmail")
        tap(app.buttons["Cancel"])
        goBack(in: app)
        tap(app.buttons["Login methods"])
        tap(app.buttons["Password"])
        tap(app.buttons["Set or Change Password"])
        let code = app.textFields["verificationCode"].firstMatch
        tap(code)
        code.typeText("123456")
        capture("Verify")
        tap(app.buttons["Verify Code"])
        XCTAssertTrue(app.secureTextFields["accountPassword"].firstMatch.waitForExistence(timeout: 6))
        capture("NewPassword")
    }

    func testPersonalSettings() {
        let app = openSettingsDemo()
        settings(app)
        XCTAssertFalse(app.switches["Compact Rows"].exists)
        capture("Account")
        tap(app.buttons["Appearance"])
        XCTAssertTrue(app.switches["Compact Rows"].firstMatch.waitForExistence(timeout: 6))
        capture("Appearance")
        goBack(in: app)
        tap(app.buttons["Region"])
        XCTAssertTrue(app.navigationBars["Region"].waitForExistence(timeout: 6))
        capture("Region")
        goBack(in: app)
        tap(app.buttons["Transactions & budgets"])
        XCTAssertTrue(app.navigationBars["Transactions & budgets"].waitForExistence(timeout: 6))
        capture("Defaults")
        goBack(in: app)
        tap(app.buttons["settings.notifications"])
        XCTAssertTrue(app.buttons["reminders.email"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.switches["Weekly Digest"].firstMatch.exists)
        capture("Reminders")
        tap(app.buttons["reminders.email"])
        XCTAssertTrue(app.switches["Upcoming Payments"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.switches["Weekly Digest"].firstMatch.exists)
        capture("Email")
        goBack(in: app)
        goBack(in: app)
        tap(app.buttons["My Account"])
        XCTAssertTrue(app.buttons["Delete Phooey Account"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["Sign-in & Security"].firstMatch.exists)
        capture("MyAccount")
        tap(app.buttons["Delete Phooey Account"])
        XCTAssertTrue(app.navigationBars["Confirm Your Identity"].firstMatch.waitForExistence(timeout: 6))
    }

    func testBankSchedule() {
        let app = openSettingsDemo()
        app.navigate(to: "accounts")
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
