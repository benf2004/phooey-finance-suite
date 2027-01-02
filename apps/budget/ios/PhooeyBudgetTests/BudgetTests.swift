import XCTest

@testable import PhooeyBudget

final class BudgetTests: XCTestCase {
    private let date: JSON = "2026-12-12"

    func testAppDeclaresItsUseOfPrivatePreferences() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil)
        let manifest = try XCTUnwrap(plist as? [String: Any])
        let apis = try XCTUnwrap(manifest["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        let defaults = try XCTUnwrap(apis.first {
            $0["NSPrivacyAccessedAPIType"] as? String == "NSPrivacyAccessedAPICategoryUserDefaults"
        })
        let reasons = try XCTUnwrap(defaults["NSPrivacyAccessedAPITypeReasons"] as? [String])
        XCTAssertTrue(reasons.contains("CA92.1"))
    }

    func testStatementImportOnlyAcceptsRecognizedOrSavedColumns() throws {
        let engine = LedgerEngine()
        for (header, expected) in [("Date,Payee,Amount", true), ("Posted,Merchant,Net Amount", true),
                                    ("Transaction_Date,Merchant Name,Net-Amount", true),
                                    ("Updated,Payee,Amount", false), ("Date,Merchant ID,Amount", false),
                                    ("Date,Payee,Fee Amount,Balance Amount", false),
                                    ("When,What,Total", false), ("Date,Payee,Total", false)] {
            let parsed = try engine.call("readCSV", [.string(header + "\n2026-12-12,Cafe,-4.50")])
            let headers = parsed["headers"].array.map(\.string)
            let mapping = parsed["mapping"]
            XCTAssertEqual(StatementColumns.usable(headers, mapping: mapping, saved: false), expected)
            XCTAssertTrue(StatementColumns.usable(headers, mapping: mapping, saved: true))
        }
        let columns = ["When", "What", "Total"]
        XCTAssertFalse(StatementColumns.usable(columns, mapping: ["date": 0, "payee": 1, "amount": 3], saved: true))
        XCTAssertFalse(StatementColumns.usable(columns, mapping: ["date": 0, "payee": 1, "amount": 1], saved: true))
    }

    func testAmbiguousStatementDatesRequireAProfileOrWebConfirmation() throws {
        let engine = LedgerEngine()
        let csv = "Date,Payee,Amount\n03/04/2026,Cafe,-4.50"
        let parsed = try engine.call("readCSV", [.string(csv)])
        let headers = parsed["headers"].array.map(\.string)
        let ambiguous = parsed["ambiguousDates"].bool
        XCTAssertFalse(StatementColumns.usable(headers, mapping: parsed["mapping"], saved: false, ambiguousDates: ambiguous))
        var saved = parsed["mapping"]
        saved["dateFormat"] = "dmy"
        XCTAssertTrue(StatementColumns.usable(headers, mapping: saved, saved: true, ambiguousDates: ambiguous))
        let resolved = try engine.call("readCSV", [.string(csv + "\n15/04/2026,Cafe,-3")])
        XCTAssertFalse(resolved["ambiguousDates"].bool)
        XCTAssertEqual(resolved["mapping"]["dateFormat"], "dmy")
    }

    #if targetEnvironment(simulator)
        @MainActor func testHouseholdWebLinksStayOnConfiguredServer() async throws {
            let store = AuthenticationFixture.makeStore()
            await store.start()
            XCTAssertEqual(store.webPage("danger").absoluteString, "https://budget.phooey.foo/#settings?household=local&section=danger")
            XCTAssertEqual(store.webPage("data").fragment, "settings?household=local&section=data")
            for page in ["connections", "reports"] {
                XCTAssertEqual(store.webPage(page).fragment, "\(page)?household=local")
            }
        }
    #endif

    func testExternalPurchasesRequireUSAppStore() {
        XCTAssertEqual(WebPurchaseDestination.simpleFIN.url(storefront: "USA")?.absoluteString,
                       "https://bridge.simplefin.org/simplefin/create")
        XCTAssertEqual(WebPurchaseDestination.budget.url(storefront: "USA")?.absoluteString,
                       "https://account.phooey.foo/cloud/account?plan=budget#workspace-title")
        for country in ["CAN", "FRA", "US", "usa", "", nil] {
            XCTAssertNil(WebPurchaseDestination.simpleFIN.url(storefront: country))
            XCTAssertNil(WebPurchaseDestination.budget.url(storefront: country))
        }
    }

    @MainActor
    func testBudgetPriceCacheExpiresAndRespectsStorefrontAndSession() async {
        let cache = BudgetOfferCache()
        let now = ContinuousClock.now
        var calls = 0
        let fetch: @MainActor () async -> BudgetOffer? = {
            calls += 1
            return BudgetOffer(displayPrice: "$11.99", price: 11.99, currency: "USD", product: nil)
        }
        _ = await cache.load(storefront: "USA", now: now, fetch: fetch)
        _ = await cache.load(storefront: "USA", now: now.advanced(by: .seconds(299)), fetch: fetch)
        XCTAssertEqual(calls, 1)
        _ = await cache.load(storefront: "USA", now: now.advanced(by: .seconds(300)), fetch: fetch)
        XCTAssertEqual(calls, 2)
        _ = await cache.load(storefront: "CAN", fetch: fetch)
        _ = await BudgetOfferCache().load(storefront: "CAN", fetch: fetch)
        XCTAssertEqual(calls, 4)
        _ = await cache.load(storefront: nil, fetch: fetch)
        _ = await cache.load(storefront: nil, fetch: fetch)
        XCTAssertEqual(calls, 6)
        _ = await cache.load(storefront: "CAN") { nil }
        let retry = await cache.load(storefront: "CAN", fetch: fetch)
        XCTAssertEqual(retry?.displayPrice, "$11.99")
        XCTAssertEqual(calls, 7)
    }

    @MainActor
    func testBudgetWebOfferRequiresEligibleAccountAndLowerAnnualPriceInUSD() {
        var status: JSON = ["canBuy": true]
        func price(_ apple: Decimal = 11.99, currency: String = "USD") -> Int? {
            PhooeyAccount.webOfferPrice(status: status, applePrice: apple, currency: currency)
        }
        XCTAssertNil(price())
        status["webBudgetPriceUSD"] = 10
        XCTAssertEqual(price(), 10)
        XCTAssertNil(price(10))
        XCTAssertNil(price(9.99))
        XCTAssertNil(price(currency: "CAD"))
        status["provider"] = "Apple"
        XCTAssertNil(price())
        status["provider"] = ""
        status["sponsored"] = true
        XCTAssertNil(price())
        status["sponsored"] = false
        status["canBuy"] = false
        XCTAssertNil(price())
    }

    func testMoneyAndHouseholdCalendar() throws {
        XCTAssertEqual(minorUnits("42.50", "USD"), 4250)
        XCTAssertNil(minorUnits("42.501", "USD"))
        XCTAssertEqual(minorUnits("−10", "JPY"), -10)
        XCTAssertNil(minorUnits("3.5", "JPY"))
        XCTAssertEqual(minorUnits("0.012", "KWD"), 12)
        XCTAssertNil(minorUnits("1e4", "USD"))
        XCTAssertEqual(shifted("2028-02-28", by: 1), "2028-02-29")
        let when = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-01T02:00:00Z"))
        XCTAssertEqual(householdDay(["settings": ["timeZone": "America/New_York"]], now: when), "2026-11-30")
    }

    func testReportSnapshotsUseObservationDayAndRespectMissingHistory() throws {
        let engine = LedgerEngine()
        let data = try engine.call("initial", [date])
        let result = try engine.call("calculateReport", [data, date, "last6", [:]])
        let snapshots = BalancePoint.snapshots(result)
        XCTAssertEqual(snapshots.map(\.day), ["2026-07-31", "2026-08-31", "2026-09-30",
                                              "2026-10-31", "2026-11-30", "2026-12-12"])
        let rows: [(day: String, row: JSON)] = [
            ("2026-10-31", ["cash": 120]), ("2026-11-30", ["cash": .null]), ("2026-12-12", ["cash": 0]),
        ]
        XCTAssertEqual(BalancePoint.recent(rows, metric: "cash").map(\.amount), [0])
        XCTAssertTrue(BalancePoint.recent(rows, metric: "netWorth").isEmpty)
    }

    func testWorthHistorySamplesCurrentMonthAndUsesReportScope() throws {
        let engine = LedgerEngine()
        var data = try engine.call("initial", [date])
        data["accounts"] = [
            ["id": "bank", "kind": "checking", "name": "Bank", "currency": "USD",
             "date": "2026-11-30", "balance": 10000],
            ["id": "card", "kind": "credit", "name": "Card", "currency": "USD",
             "date": "2026-12-08", "balance": -5000],
        ]
        data["transactions"] = [
            ["id": "food", "accountId": "bank", "type": "expense", "amount": -500, "date": "2026-12-02"],
            ["id": "hold", "accountId": "bank", "type": "expense", "amount": -200, "date": "2026-12-03", "pending": true],
        ]
        let report = try engine.call("calculateReport", [data, date, "month", ["accountId": "bank"], true])
        let daily = report["dailyFlow"].array
        XCTAssertEqual(daily.count, 31)
        XCTAssertEqual(daily.first { $0["start"] == "2026-12-02" }?["expenses"], 500)
        XCTAssertEqual(daily.first { $0["start"] == "2026-12-03" }?["expenses"], 0)
        XCTAssertEqual(daily.reduce(0) { $0 + $1["net"].int }, report["report"]["net"].int)
        let history = report["worthHistory"].array
        XCTAssertEqual(history.count, 13)
        XCTAssertEqual(history.first?["day"], "2026-11-30")
        XCTAssertEqual(history.first?["netWorth"], 10000)
        XCTAssertEqual(history.last?["day"], date)
        XCTAssertEqual(history.last?["netWorth"], 9500)
        XCTAssertEqual(history.last?["assets"], 9500)
        XCTAssertEqual(history.last?["debts"], 0)
        let full = try engine.call("calculateReport", [data, date, "year", [:], true])
        XCTAssertTrue(full["dailyFlow"].array.isEmpty)
        XCTAssertLessThanOrEqual(full["worthHistory"].array.count, 49)
        XCTAssertTrue(full["worthHistory"][0]["netWorth"].isNull)
        XCTAssertEqual(full["worthHistory"].array.last?["netWorth"], 4500)
        XCTAssertEqual(full["worthHistory"].array.last?["assets"], 9500)
        XCTAssertEqual(full["worthHistory"].array.last?["debts"], 5000)
    }

    func testReportCashRequiresCompleteStartingBalances() throws {
        let engine = LedgerEngine()
        var data = try engine.call("initial", [date])
        let accounts: [JSON] = [
            ["id": "bank", "kind": "checking", "name": "Bank", "currency": "USD",
             "date": "2026-12-01", "balance": 0],
            ["id": "new", "kind": "savings", "name": "Savings", "currency": "USD",
             "date": "2026-12-15", "balance": 1000],
            ["id": "card", "kind": "credit", "name": "Card", "currency": "USD",
             "date": "2026-12-01", "balance": -2000],
        ]
        data["accounts"] = .array(accounts)
        func status(_ filters: JSON) throws -> ReportCash {
            let result = try engine.call("calculateReport", [data, date, "month", filters])
            return ReportCash(result: result) { id in accounts.first { $0.id == id } ?? .null }
        }
        XCTAssertEqual(try status([:]), .incomplete)
        XCTAssertEqual(try status(["accountId": "new"]), .incomplete)
        XCTAssertEqual(try status(["accountId": "bank"]), .known)
        XCTAssertEqual(try status(["accountId": "card"]), .noAccounts)
        data["transactions"] = [
            ["id": "deposit", "accountId": "new", "date": "2026-12-10",
             "amount": 500, "type": "income", "payee": "Deposit"]
        ]
        XCTAssertEqual(try status([:]), .estimated)
    }

    func testHomePeriodNavigationAndRegisterBoundaries() throws {
        let engine = LedgerEngine()
        let today: JSON = "2027-01-01"
        let data = try engine.call("initial", [today])
        let options = try engine.call("homePeriods", [data, today])
        XCTAssertEqual(options["last3"], ["start": "2026-11-01", "end": "2027-01-31"])
        XCTAssertEqual(options["year"], ["start": today, "end": today])
        let range = try engine.call("homeReport", [data, today, options["last3"]])
        XCTAssertEqual(range["previous"], ["start": "2026-08-01", "end": "2026-10-31"])
        XCTAssertEqual(range["next"], ["start": "2027-02-01", "end": "2027-04-30"])
        XCTAssertEqual(range["period"], ["start": "2026-11-01", "end": "2027-02-01"])
        let single = try engine.call("homeReport", [data, today, options["year"]])
        XCTAssertEqual(single["next"], ["start": "2027-01-02", "end": "2027-01-02"])
        XCTAssertEqual(single["period"]["end"], "2027-01-02")
    }

    func testReportCalendarAndCustomDates() throws {
        let engine = LedgerEngine()
        let data = try engine.call("initial", [date])
        let cases: [(JSON, JSON, JSON)] = [
            ("month", "2026-12-01", "2026-12-31"),
            ("lastMonth", "2026-11-01", "2026-11-30"),
            ("quarter", "2026-10-01", "2026-12-31"),
            ("year", "2026-01-01", "2026-12-31"),
            (["start": date, "end": date], date, date),
        ]
        for (selection, start, end) in cases {
            let result = try engine.call("calculateReport", [data, date, selection, [:]])
            XCTAssertEqual(result["report"]["start"], start)
            XCTAssertEqual(result["report"]["end"], end)
            XCTAssertEqual(result["trend"].array.first?["start"], start)
        }
    }

    func testMovingLimitChangesFoodWithoutChangingBank() throws {
        let engine = LedgerEngine()
        let empty = try engine.call("initial", [date])
        let setup: JSON = [
            [
                "kind": "account",
                "value": [
                    "id": "a", "name": "Bank", "balance": 200000, "currency": "USD", "kind": "cash",
                    "date": "2026-11-30",
                ],
            ],
            ["kind": "category", "value": ["id": "g", "name": "Groceries"]],
            ["kind": "category", "value": ["id": "d", "name": "Dining"]],
            ["kind": "category", "value": ["id": "travel", "name": "Travel"]],
            [
                "kind": "budget",
                "value": [
                    "id": "food", "name": "Food", "from": "2026-12-01", "amount": 20000, "categories": ["g"],
                    "rollover": true,
                ],
            ],
            [
                "kind": "budget",
                "value": [
                    "id": "dining", "name": "Dining", "from": "2026-12-01", "amount": 5000, "categories": ["d"],
                    "rollover": false,
                ],
            ],
            [
                "kind": "transaction",
                "value": [
                    "id": "t", "accountId": "a", "type": "expense", "amount": -4250, "payee": "Grocer",
                    "categoryId": "g", "date": date,
                ],
            ],
            [
                "kind": "transaction",
                "value": [
                    "id": "x", "accountId": "a", "type": "expense", "amount": -500, "payee": "Other", "date": date,
                ],
            ],
        ]
        func food(_ report: JSON) throws -> JSON {
            try XCTUnwrap(report["plan"]["budgets"].array.first { $0["budgetId"] == "food" })
        }
        let original = try engine.call("preview", [empty, setup, date, date])
        let report = original["result"]
        XCTAssertEqual(try food(report)["remaining"], 15750)
        XCTAssertEqual(try food(report)["transactionIds"], ["t"])
        XCTAssertEqual(report["outsideSpent"], 500)
        let move: JSON = [
            "kind": "plan",
            "value": [
                "type": "move", "id": "one", "period": "2026-12-01", "source": "dining", "destination": "food",
                "amount": 2500,
            ],
        ]
        let changed = try engine.call("preview", [original["data"], move, date, date])
        XCTAssertEqual(try food(changed["result"])["remaining"], 18250)
        XCTAssertEqual(changed["result"]["balances"], report["balances"])
        let next = try engine.call("summary", [changed["data"], "2027-01-01", date])
        XCTAssertEqual(try food(next)["carry"], 18250)
    }

    func testEnvelopeFundingUsesHouseholdTodayAndPreservesCash() throws {
        let engine = LedgerEngine()
        let now = JSON.string(householdDay(["settings": ["timeZone": "UTC"]]))
        let empty = try engine.call("initial", [now])
        let setup: JSON = [
            [
                "kind": "account",
                "value": [
                    "id": "a", "name": "Bank", "balance": 200000, "currency": "USD", "kind": "cash", "date": now,
                ],
            ],
            ["kind": "category", "value": ["id": "travel", "name": "Travel"]],
        ]
        let initial = try engine.call("preview", [empty, setup, now, now])
        let envelopes: JSON = [
            ["kind": "funding", "value": ["id": "household", "accounts": ["a"], "days": 30]],
            [
                "kind": "envelope",
                "value": ["id": "trip", "name": "Vacation", "from": now, "categories": ["travel"], "target": 100000],
                "opening": 20000,
            ],
        ]
        let funded = try engine.call("preview", [initial["data"], envelopes, now, now])
        XCTAssertEqual(funded["result"]["envelope"]["rows"][0]["balance"], 20000)
        XCTAssertEqual(funded["result"]["balances"], initial["result"]["balances"])
    }

    func testExportsAndPivot() throws {
        let engine = LedgerEngine()
        let d = try TestHousehold.load()
        let now = JSON.string(householdDay(d))
        let report = try engine.call("summary", [d, now, now])
        let sheet = try engine.call("exportRows", [d, d["transactions"], "xlsx"])
        let files = try engine.call("unpack", [sheet])
        XCTAssertTrue(files["xl/worksheets/sheet4.xml"].string.contains("Split index"))
        let table = try engine.call("pivot", [d, report, "category", "payee"])
        XCTAssertTrue(table["columns"].array.contains("Market House"))
        XCTAssertEqual(table["cells"]["Groceries"]["Market House"]["amount"], 4250)
        let csv = try engine.call("exportRows", [d, d["transactions"], "csv"])
        XCTAssertTrue(csv.string.contains("Market House"))
    }
}
