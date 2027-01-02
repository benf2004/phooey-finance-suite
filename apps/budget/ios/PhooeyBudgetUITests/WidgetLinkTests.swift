import XCTest

final class WidgetLinkTests: XCTestCase {
    @MainActor func testWidgetDestinations() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let link = try XCTUnwrap(URL(string: "phooeybudget://widget/settings"))
        app.launchArguments = ["-signedOut"]
        app.open(link)
        XCTAssertTrue(app.buttons["Continue with Email"].waitForExistence(timeout: 12))
        XCTAssertFalse(app.switches["widgets.enable"].exists)
        app.terminate()
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 12))
        app.open(link)
        let toggle = app.switches["widgets.enable"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 6))
        XCTAssertEqual(toggle.value as? String, "0")
        let hidden = app.staticTexts["Amounts hidden"].firstMatch
        XCTAssertTrue(hidden.exists)
        let masked = XCTAttachment(screenshot: app.screenshot())
        masked.name = "MaskedWidget"
        masked.lifetime = .keepAlways
        add(masked)
        XCTAssertTrue(toggle.wait(for: \.isHittable, toEqual: true, timeout: 6))
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        XCTAssertTrue(hidden.waitForNonExistence(timeout: 5))
        let preview = app.segmentedControls.firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 6))
        preview.buttons["Spending"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'to date'"))
            .firstMatch.waitForExistence(timeout: 5))
        let capture = XCTAttachment(screenshot: app.screenshot())
        capture.name = "WidgetPreview"
        capture.lifetime = .keepAlways
        add(capture)
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(toggle.waitForNonExistence(timeout: 6))
        for (path, destination) in [("spending","Spending"), ("balances","Accounts"), ("available","Budget")] {
            app.open(try XCTUnwrap(URL(string: "phooeybudget://widget/" + path)))
            XCTAssertTrue(app.navigationBars[destination].firstMatch.waitForExistence(timeout: 8))
        }
    }
}
