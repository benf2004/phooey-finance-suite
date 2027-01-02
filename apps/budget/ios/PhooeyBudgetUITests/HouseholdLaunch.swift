import XCTest

extension XCUIApplication {
    @MainActor func openHousehold() {
        var arguments = launchArguments
        var destination = ""
        if let index = arguments.firstIndex(of: "-destination") {
            destination = arguments[index + 1]
            arguments.removeSubrange(index...index + 1)
        }
        launchArguments = arguments
        launch()
        if !destination.isEmpty { navigate(to: destination) }
    }

    @MainActor func navigate(to destination: String) {
        func select(_ name: String) {
            let button = buttons[name].firstMatch
            guard button.waitForExistence(timeout: 14) else { return XCTFail("Missing \(name)") }
            for _ in 0..<5 where !button.isHittable { swipeUp(velocity: .slow) }
            button.tap()
        }
        switch destination {
        case "transactions", "accounts":
            select("Wallet")
            select(destination.capitalized)
        case "budget":
            select("Plan")
            select("Budget")
        case "insights":
            select("Insights")
            select("Spending")
        case "record":
            select("Add Transaction")
            select("Enter manually")
        default: select(destination.capitalized)
        }
    }
}
