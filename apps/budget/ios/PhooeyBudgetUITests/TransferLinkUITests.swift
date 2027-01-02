import XCTest

final class TransferLinkUITests: XCTestCase {
    @MainActor private func authenticated(_ arguments: [String]) -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = arguments
        app.openHousehold()
        return app
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    @MainActor private func ready(_ element: XCUIElement, in app: XCUIApplication? = nil) -> XCUIElement {
        // On compact phones the action may be below the fold. A short drag also
        // expands a medium picker without skipping past its first result.
        if element.waitForExistence(timeout: 2), element.isHittable { return element }
        if let app, !element.wait(for: \.isHittable, toEqual: true, timeout: 2) {
            for _ in 0..<5 {
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.48, dy: 0.73))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.48, dy: 0.52))
                start.press(forDuration: 0.08, thenDragTo: end, withVelocity: 450, thenHoldForDuration: 0.25)
                if element.exists && element.isHittable { break }
            }
        }
        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 8), "Could not reach \(element)")
        return element
    }

    @MainActor private func search(_ text: String, in app: XCUIApplication) {
        let field = ready(app.searchFields.firstMatch)
        field.tap()
        field.typeText(text + "\n")
    }

    @MainActor private func selectAndSave(_ app: XCUIApplication, captureSelection: Bool = false) {
        let choice = ready(app.buttons["transfers.choice.savings-in-1"].firstMatch, in: app)
        choice.tap()
        XCTAssertTrue(choice.waitForNonExistence(timeout: 6))
        let save = ready(app.buttons["Save"].firstMatch)
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 6))
        if captureSelection { capture(app, "TransferSelection") }
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 8))
    }

    @MainActor func testSplitNewTransferRequiresRemainderConfirmation() {
        let app = authenticated(["-destination", "record"])
        ready(app.segmentedControls.buttons["Transfer"].firstMatch).tap()
        let amount = ready(app.textFields["transaction.amount"].firstMatch)
        amount.tap()
        amount.typeText("100")
        let done = app.buttons["Done"].firstMatch
        if done.wait(for: \.isHittable, toEqual: true, timeout: 4) {
            done.tap()
            XCTAssertTrue(done.waitForNonExistence(timeout: 5))
        }
        ready(app.buttons["transfers.split"].firstMatch, in: app).tap()
        ready(app.buttons["allocation.choose"].firstMatch, in: app).tap()
        XCTAssertTrue(app.navigationBars["Choose Deposits"].waitForExistence(timeout: 6))
        let doneSelecting = app.buttons["allocation.done"].firstMatch
        XCTAssertFalse(doneSelecting.isEnabled)
        capture(app, "ChooseDeposits")
        search("Transfer from checking", in: app)
        ready(app.buttons["allocation.choice.savings-in-1"].firstMatch, in: app).tap()
        XCTAssertTrue(doneSelecting.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        ready(app.buttons["allocation.done"].firstMatch).tap()
        let link = ready(app.buttons["Link"].firstMatch)
        XCTAssertFalse(link.isEnabled)
        let keep = ready(app.switches["allocation.keep"].firstMatch, in: app)
        keep.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        XCTAssertTrue(link.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        capture(app, "SplitRemainder")
        link.tap()
        XCTAssertTrue(link.waitForNonExistence(timeout: 8))
        XCTAssertTrue(amount.waitForNonExistence(timeout: 8))
    }

    @MainActor func testSplitAndUnlinkFromTransaction() {
        let app = authenticated(["-destination", "transactions"])
        search("Savings deposit", in: app)
        ready(app.buttons["transactions.row.savings-out-1"].firstMatch, in: app).tap()
        ready(app.buttons["transfers.split"].firstMatch, in: app).tap()
        ready(app.buttons["allocation.choose"].firstMatch, in: app).tap()
        ready(app.buttons["allocation.choice.savings-in-1"].firstMatch, in: app).tap()
        ready(app.buttons["allocation.done"].firstMatch).tap()
        let link = ready(app.buttons["Link"].firstMatch)
        XCTAssertTrue(link.isEnabled)
        capture(app, "SplitAndLink")
        link.tap()
        ready(app.buttons["transactions.row.savings-out-1"].firstMatch, in: app).tap()
        let unlink = ready(app.buttons["allocation.unlink"].firstMatch, in: app)
        capture(app, "SplitLinked")
        unlink.tap()
        ready(app.buttons.matching(NSPredicate(format: "label == 'Unlink All' AND identifier != 'allocation.unlink'")).firstMatch).tap()
        XCTAssertTrue(unlink.waitForNonExistence(timeout: 6))
        XCTAssertTrue(app.buttons["transfers.split"].firstMatch.waitForExistence(timeout: 6))
    }

    @MainActor func testLinkChangeAndUnlinkFromTransaction() {
        let app = authenticated(["-destination", "transactions"])
        search("Savings deposit", in: app)
        ready(app.buttons["transactions.row.savings-out-1"].firstMatch, in: app).tap()
        let edit = app.buttons["transaction.edit"].firstMatch
        XCTAssertTrue(app.navigationBars["Edit Transaction"].waitForExistence(timeout: 6))
        ready(app.segmentedControls.buttons["Transfer"].firstMatch).tap()
        ready(app.buttons["transfers.find"].firstMatch, in: app).tap()
        selectAndSave(app)

        ready(app.buttons["transactions.row.savings-out-1"].firstMatch, in: app).tap()
        // Both deposits have the same payee and amount. Verify the exact partner.
        let original = app.buttons["transfers.counterpart.savings-in-1"].firstMatch
        let replacement = app.buttons["transfers.counterpart.savings-in-2"].firstMatch
        let change = ready(app.buttons["transfers.change"].firstMatch, in: app)
        XCTAssertTrue(original.waitForExistence(timeout: 6))
        capture(app, "Counterpart")
        change.tap()
        let choice = ready(app.buttons["transfers.choice.savings-in-2"].firstMatch, in: app)
        XCTAssertFalse(app.buttons["transfers.choice.savings-in-1"].exists)
        capture(app, "ChangePicker")
        choice.tap()
        let confirm = ready(app.alerts.buttons["Change"].firstMatch)
        XCTAssertEqual(confirm.label, "Change")
        confirm.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForNonExistence(timeout: 6))
        XCTAssertTrue(replacement.waitForExistence(timeout: 8))
        XCTAssertFalse(original.exists)

        ready(app.buttons["transfers.unlink"].firstMatch, in: app).tap()
        let unlink = app.buttons.matching(
            NSPredicate(format: "label == 'Unlink' AND identifier != 'transfers.unlink'")
        ).firstMatch
        ready(unlink).tap()
        XCTAssertTrue(replacement.waitForNonExistence(timeout: 8))
        XCTAssertTrue(edit.wait(for: \.isHittable, toEqual: true, timeout: 6))
        XCTAssertFalse(change.exists)
    }

    @MainActor func testLargeTextTransferSearchAndCancel() {
        let app = authenticated([
            "-destination", "accounts", "-budgetAppearance", "dark",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL",
        ])
        ready(app.buttons["accounts.transferMatches"].firstMatch, in: app).tap()
        ready(app.buttons["transfers.find"].firstMatch, in: app).tap()
        let filter = app.buttons["transfers.accountFilter"].firstMatch
        ready(filter).tap()
        ready(app.buttons["Everyday checking"].firstMatch).tap()
        search("Savings deposit", in: app)
        ready(app.buttons["transfers.choice.savings-out-1"].firstMatch, in: app).tap()
        let choice = ready(app.buttons["transfers.choice.savings-in-1"].firstMatch, in: app)
        capture(app, "TransferLarge")
        choice.tap()
        let cancel = ready(app.alerts.buttons["Cancel"].firstMatch)
        cancel.tap()
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        XCTAssertFalse(app.alerts.firstMatch.exists)
    }

    @MainActor func testNewTransferLinksExistingDeposit() {
        let app = authenticated(["-destination", "record"])
        let amount = app.textFields["transaction.amount"].firstMatch
        XCTAssertTrue(amount.waitForExistence(timeout: 12))
        ready(app.segmentedControls.buttons["Transfer"].firstMatch).tap()
        XCTAssertTrue(app.buttons["transfers.find"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["Scheduled payment"].exists)
        capture(app, "TransferEditor")
        ready(amount).tap()
        amount.typeText("75")
        let split = app.buttons["transfers.split"].firstMatch
        XCTAssertTrue(split.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(app.buttons["transfers.find"].firstMatch.isHittable)
        let keypad = app.keyboards.firstMatch
        if keypad.waitForExistence(timeout: 2) {
            XCTAssertLessThanOrEqual(split.frame.maxY, keypad.frame.minY)
        }
        capture(app, "TransferAmount")
        let done = app.buttons["Done"].firstMatch
        if done.exists && done.isHittable { done.tap() }
        let find = ready(app.buttons["transfers.find"].firstMatch, in: app)
        XCTAssertFalse(app.buttons["Save"].firstMatch.isEnabled)
        XCTAssertEqual(find.label, "Use Existing Deposit")
        find.tap()
        XCTAssertTrue(app.navigationBars["Use Existing Deposit"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["transfers.choice.savings-in-1"].firstMatch.waitForExistence(timeout: 6))
        capture(app, "TransferPicker")
        search("checking", in: app)
        selectAndSave(app, captureSelection: true)
        XCTAssertTrue(amount.waitForNonExistence(timeout: 6))
    }
}
