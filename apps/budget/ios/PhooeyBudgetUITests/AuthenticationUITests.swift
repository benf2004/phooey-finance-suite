#if DEBUG && targetEnvironment(simulator)
    import UIKit
    import XCTest

    final class AuthenticationUITests: XCTestCase {
        @MainActor private func landing(_ arguments: [String] = []) -> XCUIApplication {
            continueAfterFailure = false
            XCUIDevice.shared.orientation = .portrait
            let app = XCUIApplication()
            app.launchArguments = ["-signedOut"] + arguments
            app.launch()
            XCTAssertTrue(app.buttons["Continue with Email"].waitForExistence(timeout: 12))
            XCTAssertTrue(app.staticTexts["New accounts get 30 days free."].exists)
            XCTAssertTrue(app.buttons["signIn.passkey"].exists)
            XCTAssertFalse(app.buttons["Try free for 30 days"].exists)
            XCTAssertFalse(app.buttons["foo.phooey.budget.annual"].exists)
            XCTAssertFalse(app.buttons["Sign up"].exists)
            XCTAssertTrue(app.staticTexts["Includes Budget, Finance and Invoicer. No card required."].exists)
            XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "No automatic charge")).firstMatch.exists)
            XCTAssertFalse(app.buttons["Use invite link"].exists)
            XCTAssertFalse(app.textFields["signInEmail"].exists)
            XCTAssertFalse(app.secureTextFields["signInPassword"].exists)
            return app
        }

        @MainActor private func capture(_ app: XCUIApplication, _ title: String) {
            let image = XCTAttachment(screenshot: app.screenshot())
            image.name = title
            image.lifetime = .keepAlways
            add(image)
        }

        @MainActor func testPlansOnFirstScreen() {
            XCUIDevice.shared.orientation = .portrait
            let app = XCUIApplication()
            app.launchArguments = ["-plans"]
            app.launchEnvironment["TEST_STOREFRONT"] = "USA"
            app.launch()
            XCTAssertTrue(app.buttons["Try free for 30 days"].waitForExistence(timeout: 12))
            XCTAssertTrue(app.staticTexts["Includes Budget, Finance and Invoicer. No card required. No auto-renewal."].exists)
            XCTAssertTrue(app.buttons["foo.phooey.budget.annual"].exists)
            XCTAssertFalse(app.buttons["foo.phooey.bundle.annual"].exists)
            let description = app.staticTexts["Set spending limits and track expenses in one shared household budget."]
            let divider = app.staticTexts["Or subscribe today"]
            let trial = app.buttons["Try free for 30 days"]
            XCTAssertTrue(description.exists)
            XCTAssertTrue(divider.exists)
            XCTAssertLessThan(description.frame.maxY, trial.frame.minY)
            XCTAssertLessThan(trial.frame.maxY, divider.frame.minY)
            XCTAssertLessThan(divider.frame.maxY, app.buttons["foo.phooey.budget.annual"].frame.minY)
            XCTAssertTrue(app.buttons["Restore Purchases"].exists)
            let account = app.buttons["Account"]
            XCTAssertTrue(account.exists)
            XCTAssertLessThan(account.frame.midX, app.frame.midX)
            XCTAssertLessThan(account.frame.maxY, app.buttons["Try free for 30 days"].frame.minY)
            XCTAssertFalse(app.buttons["Use invite link"].exists)
            XCTAssertFalse(app.descendants(matching: .any)["budgetWebSubscription"].firstMatch.exists)
            capture(app, "Account plans")
        }

        @MainActor func testBudgetWebOfferOnUSStorefront() {
            let app = XCUIApplication()
            app.launchArguments = ["-plans", "-webOffer"]
            app.launchEnvironment["TEST_STOREFRONT"] = "USA"
            app.launch()
            let link = app.descendants(matching: .any)["budgetWebSubscription"].firstMatch
            XCTAssertTrue(link.waitForExistence(timeout: 12))
            XCTAssertTrue(link.label.contains("$10/year"))
            XCTAssertGreaterThan(link.frame.minY, app.buttons["foo.phooey.budget.annual"].frame.maxY)
            XCTAssertTrue(app.buttons["Restore Purchases"].exists)
            capture(app, "US Budget web offer")
        }

        @MainActor func testBudgetWebOfferHiddenOnCanadianStorefront() {
            let app = XCUIApplication()
            app.launchArguments = ["-plans", "-webOffer"]
            app.launchEnvironment["TEST_STOREFRONT"] = "CAN"
            app.launch()
            XCTAssertTrue(app.buttons["foo.phooey.budget.annual"].waitForExistence(timeout: 12))
            XCTAssertFalse(app.descendants(matching: .any)["budgetWebSubscription"].firstMatch.waitForExistence(timeout: 1))
        }

        @MainActor func testOwnerCanOpenPlanFromTrialReminder() {
            let app = XCUIApplication()
            app.launchArguments = ["-expiringTrial"]
            app.launch()
            let reminder = app.buttons["trialReminder"]
            XCTAssertTrue(reminder.waitForExistence(timeout: 10))
            capture(app, "Trial reminder")
            reminder.tap()
            XCTAssertTrue(app.buttons["foo.phooey.budget.annual"].waitForExistence(timeout: 8))
            XCTAssertFalse(app.buttons["foo.phooey.bundle.annual"].exists)
        }

        @MainActor func testFreeTrialWithoutStoreKitAccess() {
            let app = XCUIApplication()
            app.launchArguments = ["-plans", "-outsidePilot", "-trialEligible"]
            app.launch()
            XCTAssertTrue(app.buttons["Try free for 30 days"].waitForExistence(timeout: 12))
            XCTAssertFalse(app.buttons["Use invite link"].exists)
            XCTAssertFalse(app.staticTexts["No active subscription"].exists)
            XCTAssertTrue(app.staticTexts["Set spending limits and track expenses in one shared household budget."].exists)
            XCTAssertFalse(app.staticTexts["Or subscribe today"].exists)
            XCTAssertFalse(app.buttons["Switch Account"].exists)
            XCTAssertFalse(app.buttons["Restore Purchases"].exists)
            XCTAssertFalse(app.buttons["foo.phooey.budget.annual"].exists)
            XCTAssertFalse(app.buttons["foo.phooey.bundle.annual"].exists)
        }

        @MainActor func testNonPilotOffersAccountSwitchWithoutInvitation() {
            let app = XCUIApplication()
            app.launchArguments = ["-plans", "-outsidePilot"]
            app.launch()
            XCTAssertTrue(app.staticTexts["No active subscription"].waitForExistence(timeout: 12))
            XCTAssertFalse(app.buttons["Restore Purchases"].exists)
            XCTAssertFalse(app.buttons["foo.phooey.budget.annual"].exists)
            XCTAssertFalse(app.buttons["Use invite link"].exists)
            app.buttons["Switch Account"].tap()
            XCTAssertTrue(app.buttons["Continue with Email"].waitForExistence(timeout: 5))
        }

        @MainActor func testAppleConflictOffersSignIn() {
            let app = landing(["-linkRequired"])
            app.buttons["signIn.apple"].tap()
            let alert = app.alerts["This email already has a Phooey account"]
            XCTAssertTrue(alert.waitForExistence(timeout: 6))
            XCTAssertTrue(alert.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Link Apple")).firstMatch.exists)
            alert.buttons["Sign In"].tap()
            XCTAssertTrue(app.secureTextFields["signInPassword"].waitForExistence(timeout: 5))
        }

        @MainActor func testProviderButtonsKeepFormInPlaceUntilCancelled() {
            let app = landing(["-holdProvider"])
            let email = app.buttons["Continue with Email"]
            let controls = [app.buttons["signIn.apple"], app.buttons["signIn.google"], app.buttons["signIn.passkey"],
                            email, app.buttons["connectServer"]]
            let frames = controls.map { $0.frame }
            for button in controls.prefix(3) {
                let originalLabel = button.label
                button.tap()
                XCTAssertTrue(button.wait(for: \.label, toEqual: "Cancel sign-in", timeout: 5))
                XCTAssertFalse(email.isEnabled)
                XCTAssertEqual(controls.map { $0.frame }, frames)
                if button.identifier == "signIn.google" { capture(app, "Waiting for Google") }
                button.tap()
                XCTAssertTrue(button.wait(for: \.label, toEqual: originalLabel, timeout: 5))
                XCTAssertEqual(controls.map { $0.frame }, frames)
                XCTAssertTrue(email.isEnabled)
            }
        }

        @MainActor func testAutomaticTrialWithProviderName() {
            for method in ["apple", "google"] {
                let app = landing(["-plans", "-newProvider", "-providerName", "-outsidePilot", "-trialEligible"])
                capture(app, "Unified welcome")
                app.buttons["signIn." + method].tap()
                XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
                XCTAssertFalse(app.textFields["signupName"].exists)
                app.terminate()
            }
        }

        @MainActor func testReturningProviderWithoutHouseholdKeepsPlanChoice() {
            let app = landing(["-plans", "-existingProvider", "-providerName"])
            app.buttons["signIn.apple"].tap()
            XCTAssertTrue(app.buttons["Try free for 30 days"].waitForExistence(timeout: 8))
            app.buttons["foo.phooey.budget.annual"].tap()
            let review = app.alerts["Subscribe to Budget?"]
            XCTAssertTrue(review.waitForExistence(timeout: 8))
            capture(app, "Review subscription")
            review.buttons["Cancel"].tap()
        }

        @MainActor private func enterReturningEmail(_ app: XCUIApplication) {
            app.buttons["Continue with Email"].tap()
            XCTAssertTrue(app.images["authWordmark"].waitForExistence(timeout: 5))
            let email = app.textFields["signInEmail"]
            email.tap()
            email.typeText("rain@example.test")
            app.buttons["signInSubmit"].tap()
            XCTAssertTrue(app.secureTextFields["signInPassword"].waitForExistence(timeout: 6))
            XCTAssertTrue(app.images["authWordmark"].exists)
            XCTAssertEqual(email.value as? String, "rain@example.test")
            XCTAssertFalse(app.textFields["verificationCode"].exists)
            XCTAssertFalse(app.textFields["signupName"].exists)
        }

        @MainActor func testReturningEmailGoesStraightToPassword() {
            let app = landing(["-plans", "-existingEmail"])
            enterReturningEmail(app)
            capture(app, "Password")
            app.buttons["Back"].tap()
            XCTAssertTrue(app.staticTexts["Enter your email"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.secureTextFields["signInPassword"].exists)
        }

        @MainActor func testPriceAppearsBeforeRecoveryAndCheckoutWaits() {
            continueAfterFailure = false
            let app = XCUIApplication()
            app.launchArguments = ["-settingsDemo", "-otherPurchaseOwner", "-slowPlan"]
            app.launchEnvironment["TEST_STOREFRONT"] = "USA"
            app.launch()
            let account = app.buttons["Household"].firstMatch
            XCTAssertTrue(account.waitForExistence(timeout: 12))
            account.tap()
            app.buttons["Plan & billing"].firstMatch.tap()
            let offer = app.buttons["foo.phooey.budget.annual"].firstMatch
            let web = app.descendants(matching: .any)["budgetWebSubscription"].firstMatch
            XCTAssertTrue(app.staticTexts["Loading price…"].waitForExistence(timeout: 5))
            XCTAssertFalse(offer.isEnabled)
            XCTAssertFalse(web.exists)
            capture(app, "Loading price")
            XCTAssertTrue(web.waitForExistence(timeout: 6))
            XCTAssertTrue(app.staticTexts["Checking purchases…"].exists)
            XCTAssertTrue(offer.label.contains("$11.99"))
            XCTAssertFalse(offer.isEnabled)
            XCTAssertFalse(web.isEnabled)
            capture(app, "Checking purchases")
            XCTAssertTrue(offer.wait(for: \.isEnabled, toEqual: true, timeout: 10))
            XCTAssertTrue(web.isEnabled)
            XCTAssertFalse(app.staticTexts["Checking purchases…"].exists)
        }

        @MainActor func testOtherAccountPurchaseOnlyAppearsOnExplicitRestore() {
            continueAfterFailure = false
            let app = XCUIApplication()
            app.launchArguments = ["-settingsDemo", "-otherPurchaseOwner"]
            app.launch()
            let account = app.buttons["Household"].firstMatch
            XCTAssertTrue(account.waitForExistence(timeout: 12))
            account.tap()
            app.buttons["Plan & billing"].firstMatch.tap()
            let offer = app.buttons["foo.phooey.budget.annual"].firstMatch
            let warning = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@",
                "This subscription belongs to another Phooey account.")).firstMatch
            XCTAssertTrue(offer.wait(for: \.isEnabled, toEqual: true, timeout: 8))
            let trial = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@",
                "Bundle trial ends")).firstMatch
            XCTAssertTrue(trial.exists)
            XCTAssertFalse(warning.exists)
            XCTAssertFalse(app.buttons["Check purchase"].exists)
            capture(app, "Automatic recovery")
            app.buttons["Restore Purchases"].firstMatch.tap()
            XCTAssertTrue(warning.waitForExistence(timeout: 6))
            XCTAssertTrue(offer.exists)
            XCTAssertFalse(app.buttons["Check purchase"].exists)
            capture(app, "Explicit restore")
            XCTAssertFalse(offer.isEnabled)
            app.buttons["Refresh"].firstMatch.tap()
            XCTAssertTrue(offer.wait(for: \.isEnabled, toEqual: true, timeout: 8))
            XCTAssertFalse(warning.exists)
            app.navigationBars["Subscription"].buttons.firstMatch.tap()
            app.buttons["Plan & billing"].firstMatch.tap()
            XCTAssertTrue(offer.wait(for: \.isEnabled, toEqual: true, timeout: 8))
            XCTAssertFalse(warning.exists)
        }

        @MainActor func testRestoreFromWelcomeWithExistingHousehold() {
            let app = landing(["-existingProvider"])
            app.buttons["Restore Purchases"].tap()
            XCTAssertTrue(app.buttons["signIn.google"].waitForExistence(timeout: 5))
            app.buttons["signIn.google"].tap()
            XCTAssertTrue(app.staticTexts["No active App Store subscription was found."].waitForExistence(timeout: 10))
            app.buttons["Done"].firstMatch.tap()
            XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 6))
        }

        @MainActor func testCancelledRestoreReturnsToWelcome() {
            let app = landing()
            app.buttons["Restore Purchases"].tap()
            XCTAssertTrue(app.staticTexts["Restore purchases"].waitForExistence(timeout: 5))
            app.buttons["Cancel"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts["New accounts get 30 days free."].waitForExistence(timeout: 5))
        }

        @MainActor func testRestoreAsksForOriginalAccount() {
            let app = landing(["-plans", "-existingProvider"])
            app.buttons["Restore Purchases"].tap()
            XCTAssertTrue(app.staticTexts["Sign in with the Phooey account you used to subscribe."].waitForExistence(timeout: 5))
            capture(app, "Restore")
            XCTAssertFalse(app.buttons["Sign up"].exists)
            app.buttons["signIn.apple"].tap()
            XCTAssertTrue(app.staticTexts["No active App Store subscription was found."].waitForExistence(timeout: 8))
            XCTAssertTrue(app.buttons["Try free for 30 days"].exists)
        }

        @MainActor func testWebMemberSignsInToExistingHousehold() {
            let app = landing(["-existingProvider"])
            app.buttons["signIn.apple"].tap()
            let household = app.buttons["Household"].firstMatch
            XCTAssertTrue(household.waitForExistence(timeout: 10))
            XCTAssertFalse(app.buttons["Try free for 30 days"].exists)
            household.tap()
            XCTAssertTrue(app.navigationBars["Account"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["Join a Household"].exists)
        }

        @MainActor func testTrialInDarkMode() {
            let app = landing(["-budgetAppearance", "dark"])
            capture(app, "Welcome in dark mode")
        }

        @MainActor func testTrialThroughEmailAndSecondFactor() {
            let app = landing(["-plans"])
            app.buttons["Continue with Email"].tap()
            let submit = app.buttons["signInSubmit"]
            XCTAssertTrue(submit.wait(for: \.label, toEqual: "Continue", timeout: 5))
            XCTAssertFalse(app.buttons["signIn.passkey"].exists)
            XCTAssertTrue(app.images["authWordmark"].exists)
            capture(app, "Email signup")
            let email = app.textFields["signInEmail"]
            email.tap()
            email.typeText("rain@example.test")
            submit.tap()
            XCTAssertTrue(app.textFields["verificationCode"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["signIn.apple"].exists)
            XCTAssertFalse(app.buttons["signIn.google"].exists)
            let code = app.textFields["verificationCode"]
            XCTAssertTrue(app.images["authWordmark"].exists)
            capture(app, "Check email")
            code.tap()
            code.typeText("012345")
            let name = app.textFields["signupName"]
            XCTAssertTrue(name.waitForExistence(timeout: 6))
            XCTAssertTrue(app.images["authWordmark"].exists)
            capture(app, "Email profile")
            name.tap()
            name.typeText("Rain")
            // Use the visibility control to avoid system password suggestions
            // replacing the synthetic password during keyboard automation.
            app.buttons["Show New password"].tap()
            let password = app.textFields["signInPassword"]
            XCTAssertTrue(password.waitForExistence(timeout: 5))
            password.tap()
            password.typeText("Example9!")
            XCTAssertEqual(password.value as? String, "Example9!")
            app.buttons["Hide New password"].tap()
            submit.tap()
            XCTAssertTrue(app.staticTexts["Authenticator code"].waitForExistence(timeout: 8))
            code.tap()
            code.typeText("012345")
            XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
        }

        @MainActor private func startEmailVerification() -> XCUIApplication {
            let app = landing(["-plans"])
            app.buttons["Continue with Email"].tap()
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
            let verify = app.buttons["signInSubmit"].firstMatch
            XCTAssertFalse(verify.isEnabled)
            XCTAssertTrue(app.buttons["Resend Code"].firstMatch.isEnabled)
            capture(app, "Check your email")
            code.tap()
            code.typeText("01")
            XCTAssertFalse(verify.isEnabled)
            capture(app, "Partial code")
            code.typeText(XCUIKeyboardKey.delete.rawValue)
            XCTAssertEqual(code.value as? String, "0")
            code.typeText("19345")
            XCTAssertTrue(app.staticTexts["Check the code or request a new one."].waitForExistence(timeout: 5))
            XCTAssertEqual(code.value as? String, "019345")
            code.coordinate(withNormalizedOffset: CGVector(dx: 0.42, dy: 0.5)).tap()
            code.typeText("2")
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
            XCTAssertTrue(app.textFields["signupName"].waitForExistence(timeout: 5))
        }

        @MainActor func testCreateAccountWithAppleAndGoogle() {
            for method in ["apple", "google"] {
                let app = landing(["-plans", "-newProvider"])
                app.buttons["signIn." + method].tap()
                let name = app.textFields["signupName"]
                XCTAssertTrue(name.waitForExistence(timeout: 5))
                if method == "apple" {
                    app.buttons["Back"].tap()
                    XCTAssertTrue(app.buttons["Continue with Email"].waitForExistence(timeout: 5))
                    app.buttons["signIn.apple"].tap()
                    XCTAssertTrue(name.waitForExistence(timeout: 5))
                }
                XCTAssertTrue(app.staticTexts["provider@example.test"].exists)
                XCTAssertFalse(app.textFields["verificationCode"].exists)
                XCTAssertFalse(app.secureTextFields["signInPassword"].exists)
                XCTAssertEqual(app.buttons["signInSubmit"].label, "Create Account & Start Trial")
                capture(app, "SignupDetails-" + method)
                name.tap()
                name.typeText("Rain\n")
                app.buttons["signInSubmit"].tap()
                XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
                app.terminate()
            }
        }

        @MainActor func testWelcomeAndRecovery() {
            let app = landing(["-existingEmail"])
            enterReturningEmail(app)
            XCTAssertTrue(app.buttons["Forgot Password?"].waitForExistence(timeout: 5))
            app.buttons["Forgot Password?"].tap()
            XCTAssertTrue(app.buttons["Send Code"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.images["authWordmark"].exists)
            capture(app, "Recovery")
            app.buttons["Back"].tap()
            XCTAssertTrue(app.secureTextFields["signInPassword"].waitForExistence(timeout: 5))
            app.buttons["Back"].tap()
            XCTAssertTrue(app.staticTexts["Enter your email"].waitForExistence(timeout: 5))
            app.buttons["Back"].tap()
            XCTAssertTrue(app.buttons["Continue with Email"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["connectServer"].isHittable)
            XCTAssertFalse(app.buttons["Use invite link"].exists)
        }

        @MainActor func testLegacyInviteLinkDoesNotOpenJoinFlow() throws {
            continueAfterFailure = false
            let app = XCUIApplication()
            app.launchArguments = ["-signedOut"]
            let link = "phooeybudget://invite?invite=" + String(repeating: "f", count: 64)
            app.open(try XCTUnwrap(URL(string: link)))
            XCTAssertTrue(app.staticTexts["New accounts get 30 days free."].waitForExistence(timeout: 10))
            XCTAssertFalse(app.staticTexts["Use the invited email address."].exists)
            XCTAssertFalse(app.alerts["Household Invitation"].exists)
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
            let app = landing(["-existingEmail"])
            enterReturningEmail(app)
            let password = app.secureTextFields["signInPassword"]
            password.tap()
            password.typeText("Example9!\n")
            let challenge = app.textFields["verificationCode"]
            XCTAssertTrue(challenge.waitForExistence(timeout: 8))
            XCTAssertTrue(app.images["authWordmark"].exists)
            capture(app, "Verification")
            challenge.tap()
            challenge.typeText("012345")
            XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 10))
        }

        @MainActor func testSelfHostDiscoveryAndAccessKey() {
            let app = landing()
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
            for _ in 0..<4 where !app.buttons["Sign Out"].firstMatch.isHittable { app.swipeUp() }
            app.buttons["Sign Out"].firstMatch.tap()
            app.buttons["Sign Out"].firstMatch.tap()
            XCTAssertTrue(app.buttons["Continue with Email"].waitForExistence(timeout: 10))
        }
    }
#endif
