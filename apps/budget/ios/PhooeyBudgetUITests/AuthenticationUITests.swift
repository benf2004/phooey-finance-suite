#if DEBUG && targetEnvironment(simulator)
    import UIKit
    import XCTest

    final class AuthenticationUITests: XCTestCase {
        @MainActor private func launch(_ arguments: [String] = []) -> XCUIApplication {
            continueAfterFailure = false
            XCUIDevice.shared.orientation = .portrait
            let app = XCUIApplication()
            app.launchArguments = ["-signedOut"] + arguments
            app.launch()
            XCTAssertTrue(app.textFields["signInEmail"].waitForExistence(timeout: 12))
            return app
        }

        @MainActor private func capture(_ app: XCUIApplication, _ title: String) {
            let image = XCTAttachment(screenshot: app.screenshot())
            image.name = title
            image.lifetime = .keepAlways
            add(image)
        }

        @MainActor func testProviderButtonsKeepFormInPlaceUntilCancelled() {
            let app = launch(["-holdProvider"])
            let email = app.textFields["signInEmail"]
            let controls = [app.buttons["signIn.apple"], app.buttons["signIn.google"], app.buttons["signIn.passkey"],
                            email, app.buttons["signInSubmit"], app.buttons["connectServer"]]
            let frames = controls.map { $0.frame }
            for button in controls.prefix(3) {
                let originalLabel = button.label
                button.tap()
                XCTAssertTrue(button.wait(for: \.label, toEqual: "Cancel sign-in", timeout: 5))
                XCTAssertFalse(app.buttons["signInSubmit"].isEnabled)
                XCTAssertEqual(controls.map { $0.frame }, frames)
                if button.identifier == "signIn.google" { capture(app, "Waiting for Google") }
                button.tap()
                XCTAssertTrue(button.wait(for: \.label, toEqual: originalLabel, timeout: 5))
                XCTAssertEqual(controls.map { $0.frame }, frames)
                XCTAssertTrue(app.buttons["signInSubmit"].isEnabled)
            }
        }

        @MainActor func testSignUpKeepsSocialLoginsAndEmail() {
            let app = launch(["-holdProvider"])
            app.buttons["Sign up"].tap()
            let submit = app.buttons["signInSubmit"]
            XCTAssertTrue(submit.wait(for: \.label, toEqual: "Send Code", timeout: 5))
            XCTAssertFalse(app.buttons["signIn.passkey"].exists)
            let email = app.textFields["signInEmail"]
            email.tap()
            email.typeText("rain@example.test")
            for method in ["apple", "google"] {
                let button = app.buttons["signIn." + method]
                button.tap()
                XCTAssertTrue(button.wait(for: \.label, toEqual: "Cancel sign-in", timeout: 5))
                XCTAssertFalse(submit.isEnabled)
                button.tap()
                XCTAssertTrue(submit.wait(for: \.isEnabled, toEqual: true, timeout: 5))
                XCTAssertEqual(submit.label, "Send Code")
                XCTAssertEqual(email.value as? String, "rain@example.test")
            }
            submit.tap()
            XCTAssertTrue(app.textFields["verificationCode"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["signIn.apple"].exists)
            XCTAssertFalse(app.buttons["signIn.google"].exists)
        }

        @MainActor private func startEmailVerification() -> XCUIApplication {
            let app = launch()
            app.buttons["Sign up"].tap()
            let email = app.textFields["signInEmail"]
            email.tap()
            email.typeText("rain@example.test")
            app.buttons["signInSubmit"].tap()
            let code = app.textFields["verificationCode"]
            XCTAssertTrue(code.waitForExistence(timeout: 5))
            return app
        }

        @MainActor func testSignUpVerificationCode() {
            let app = startEmailVerification()
            let code = app.textFields["verificationCode"]
            capture(app, "Check your email")
            code.tap()
            code.typeText("01")
            capture(app, "Partial code")
            code.typeText(XCUIKeyboardKey.delete.rawValue)
            XCTAssertEqual(code.value as? String, "0")
            code.typeText("193456")
            XCTAssertEqual(code.value as? String, "019345")
            code.coordinate(withNormalizedOffset: CGVector(dx: 0.42, dy: 0.5)).tap()
            code.typeText("2")
            XCTAssertEqual(code.value as? String, "012345")
            app.buttons["signInSubmit"].tap()
            XCTAssertTrue(app.textFields["signupName"].waitForExistence(timeout: 5))
        }

        @MainActor func testPasteVerificationCode() {
            let app = startEmailVerification()
            let code = app.textFields["verificationCode"]
            UIPasteboard.general.setItems([["public.utf8-plain-text": "Code 012-345"]], options: [.localOnly: true])
            code.tap()
            code.typeText("9")
            code.press(forDuration: 1)
            app.menuItems["Paste"].tap()
            XCTAssertEqual(code.value as? String, "012345")
        }

        @MainActor func testCreateAccountWithAppleAndGoogle() {
            for method in ["apple", "google"] {
                let app = launch(["-newProvider"])
                app.buttons["Sign up"].tap()
                app.buttons["signIn." + method].tap()
                let name = app.textFields["signupName"]
                XCTAssertTrue(name.waitForExistence(timeout: 5))
                if method == "apple" {
                    app.buttons["Back to Sign Up"].tap()
                    XCTAssertTrue(app.buttons["joinInvitation"].waitForExistence(timeout: 5))
                    app.buttons["signIn.apple"].tap()
                    XCTAssertTrue(name.waitForExistence(timeout: 5))
                }
                XCTAssertTrue(app.staticTexts["provider@example.test"].exists)
                XCTAssertFalse(app.textFields["verificationCode"].exists)
                XCTAssertFalse(app.secureTextFields["signInPassword"].exists)
                XCTAssertEqual(app.buttons["signInSubmit"].label, "Create Account")
                capture(app, "SignupDetails-" + method)
                name.tap()
                name.typeText("Rain\n")
                app.buttons["signInSubmit"].tap()
                XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
                app.terminate()
            }
        }

        @MainActor func testWelcomeAndSignUp() {
            let app = launch()
            for method in ["apple", "google", "passkey"] {
                let button = app.buttons["signIn." + method]
                XCTAssertTrue(button.isHittable)
                button.tap()
                XCTAssertTrue(app.textFields["signInEmail"].waitForExistence(timeout: 5))
            }
            XCTAssertFalse(app.buttons["joinInvitation"].exists)
            XCTAssertTrue(app.buttons["connectServer"].isHittable)
            app.buttons["Sign up"].tap()
            XCTAssertTrue(app.buttons["joinInvitation"].waitForExistence(timeout: 5))
            capture(app, "Signup")
            app.buttons["joinInvitation"].tap()
            XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 5))
        }

        @MainActor func testOpenInvitationWhileSignedOut() throws {
            continueAfterFailure = false
            let app = XCUIApplication()
            app.launchArguments = ["-signedOut"]
            let link = "phooeybudget://invite?invite=" + String(repeating: "f", count: 64)
            app.open(try XCTUnwrap(URL(string: link)))
            XCTAssertTrue(app.staticTexts["Use the invited email address."].waitForExistence(timeout: 10))
            XCTAssertEqual(app.buttons["signInSubmit"].label, "Sign In to Join")
            capture(app, "Invitation")
        }

        @MainActor func testWelcomeAtAccessibilitySize() {
            continueAfterFailure = false
            let app = XCUIApplication()
            app.launchArguments = ["-signedOut", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
            app.launch()
            XCTAssertTrue(app.buttons["signIn.passkey"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["signIn.apple"].isHittable)
            capture(app, "LargeWelcome")
            for _ in 0..<4 {
                if app.buttons["connectServer"].isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(app.buttons["connectServer"].isHittable)
            capture(app, "LargeFields")
        }

        @MainActor func testNativePasswordThenAuthenticator() {
            let app = launch()
            capture(app, "Welcome")
            let email = app.textFields["signInEmail"]
            email.tap()
            email.typeText("rain@example.test")
            let password = app.secureTextFields["signInPassword"]
            password.tap()
            password.typeText("Example9!\n")
            let challenge = app.textFields["verificationCode"]
            XCTAssertTrue(challenge.waitForExistence(timeout: 8))
            capture(app, "Verification")
            challenge.tap()
            challenge.typeText("012345")
            app.buttons["signInSubmit"].tap()
            XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
        }

        @MainActor func testSelfHostDiscoveryAndAccessKey() {
            let app = launch()
            app.buttons["connectServer"].tap()
            let field = app.textFields["serverAddress"]
            XCTAssertTrue(field.waitForExistence(timeout: 6))
            capture(app, "Connect")
            field.tap()
            field.typeText("house.example.test/budget\n")
            let key = app.secureTextFields["serverKey"]
            XCTAssertTrue(key.waitForExistence(timeout: 8))
            XCTAssertTrue(app.staticTexts["checkedServer"].exists)
            capture(app, "Access Key")
            key.tap()
            key.typeText("exampleonly\n")
            XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
            app.buttons["Household"].firstMatch.tap()
            XCTAssertFalse(app.buttons["Join a Household"].exists)
            app.buttons["Sign Out"].firstMatch.tap()
            app.buttons["Sign Out"].firstMatch.tap()
            XCTAssertTrue(app.textFields["signInEmail"].waitForExistence(timeout: 10))
        }
    }
#endif
