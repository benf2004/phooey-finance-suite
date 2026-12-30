import XCTest

@testable import PhooeyBudget

final class CashHistoryTests: XCTestCase {
    func testHomeBalancesFollowChartCloseAndIdentifyMissingHistory() throws {
        let engine = LedgerEngine()
        let today: JSON = "2026-12-15"
        var data = try engine.call("initial", [today])
        data["accounts"] = [
            ["id": "cash", "name": "Checking", "kind": "cash", "currency": "USD", "balance": 10000, "date": "2026-10-01"],
            ["id": "card", "name": "New card", "kind": "credit", "currency": "USD", "balance": -4000, "date": "2026-12-15"],
            ["id": "other", "name": "Other", "kind": "cash", "currency": "CAD", "balance": 30000, "date": "2026-10-01"],
        ]
        data["transactions"] = [
            ["id": "shop", "accountId": "cash", "type": "expense", "payee": "Shop", "amount": -2500, "date": "2026-11-15"],
        ]
        func summary(_ day: JSON) throws -> JSON { try engine.call("summary", [data, day, today]) }
        let result = try summary("2026-11-01")
        let november = result["homeBalances"]
        XCTAssertEqual(november, try summary("2026-11-30")["homeBalances"])
        XCTAssertEqual(november["day"], "2026-11-30")
        XCTAssertEqual(november["cash"], result["cashHistory"].array.last?["balance"])
        XCTAssertEqual(november["netWorth"], 7500)
        XCTAssertTrue(november["estimated"].bool)
        XCTAssertEqual(november["omitted"], ["New card"])
        XCTAssertTrue(result["netWorth"].isNull, "The unadjusted report must stay strict.")

        let current = try summary("2026-12-01")["homeBalances"]
        XCTAssertEqual(current["day"], today)
        XCTAssertEqual(current["netWorth"], 3500)
        XCTAssertFalse(current["estimated"].bool)
        XCTAssertTrue(try summary("2027-01-01")["homeBalances"].isNull)
        let before = try summary("2026-09-01")["homeBalances"]
        XCTAssertTrue(before["cash"].isNull)
        XCTAssertTrue(before["netWorth"].isNull)
    }

    func testHomeNetWorthPreservesZeroReconstructionAndMissingPrices() throws {
        let engine = LedgerEngine()
        let today: JSON = "2026-03-15"
        var data = try engine.call("initial", [today])
        data["accounts"] = [
            ["id": "feed", "name": "Bank", "kind": "cash", "currency": "USD", "balance": 1000,
             "date": "2026-03-10", "providerId": "bank"],
        ]
        data["transactions"] = [
            ["id": "shop", "accountId": "feed", "type": "expense", "payee": "Shop", "amount": -500, "date": "2026-02-15"],
            ["id": "pay", "accountId": "feed", "type": "income", "payee": "Pay", "amount": 1000, "date": "2026-03-02"],
        ]
        func february() throws -> JSON { try engine.call("summary", [data, "2026-02-01", today])["homeBalances"] }
        let estimated = try february()
        XCTAssertEqual(estimated["netWorth"], 0)
        XCTAssertEqual(estimated["cash"], 0)
        XCTAssertTrue(estimated["estimated"].bool)
        XCTAssertTrue(estimated["omitted"].array.isEmpty)

        data["assets"] = [
            ["id": "fund", "name": "Fund", "kind": "holding", "currency": "USD",
             "units": "10", "date": "2026-02-12", "cost": 300],
        ]
        data["prices"] = [
            ["id": "later", "assetId": "fund", "date": "2026-03-01", "source": "manual", "amount": 100],
        ]
        let missing = try february()
        XCTAssertTrue(missing["netWorth"].isNull)
        XCTAssertEqual(missing["missingPrices"], ["Fund"])
    }

    func testLinkedInvestmentWithoutCashUsesOnlyItsHistoricalPrice() throws {
        let engine = LedgerEngine()
        let today: JSON = "2026-12-15"
        var data = try engine.call("initial", [today])
        data["accounts"] = [
            ["id": "plan", "name": "Retirement", "kind": "investment", "currency": "USD",
             "balance": 35000, "date": "2026-12-01"],
        ]
        data["assets"] = [
            ["id": "fund", "name": "Fund", "kind": "holding", "currency": "USD", "accountId": "plan",
             "units": "10", "date": "2026-11-12", "cost": 300],
        ]
        data["prices"] = [
            ["id": "early", "assetId": "fund", "date": "2026-11-30", "source": "manual", "amount": 150],
            ["id": "later", "assetId": "fund", "date": "2026-12-01", "source": "manual", "amount": 200],
        ]
        let closing = try engine.call("summary", [data, "2026-11-01", today])["homeBalances"]
        XCTAssertTrue(closing["cash"].isNull)
        XCTAssertEqual(closing["netWorth"], 1500)
        XCTAssertFalse(closing["estimated"].bool)
        XCTAssertTrue(closing["omitted"].array.isEmpty)
    }

    func testManualOpenBankCloseAndReconciliation() throws {
        let engine = LedgerEngine()
        let data: JSON = [
            "settings": ["currency": "USD"],
            "accounts": [
                ["id": "manual", "kind": "cash", "currency": "USD", "balance": 10000, "date": "2026-02-28"],
                [
                    "id": "feed", "kind": "cash", "currency": "USD", "balance": 25000, "date": "2026-03-01",
                    "providerId": "bank",
                ],
                [
                    "id": "closed", "kind": "cash", "currency": "USD", "balance": 9000, "date": "2026-02-28",
                    "archived": true,
                ],
                [
                    "id": "ignored", "kind": "cash", "currency": "USD", "balance": 9500, "date": "2026-02-28",
                    "excluded": true,
                ],
                ["id": "other", "kind": "cash", "currency": "CAD", "balance": 39000, "date": "2026-02-28"],
            ],
            "observations": [["accountId": "manual", "balance": 15000, "date": "2026-03-02"]],
            "transactions": [
                ["accountId": "manual", "amount": 1000, "date": "2026-02-28"],
                ["accountId": "manual", "amount": -500, "date": "2026-03-01"],
                ["accountId": "feed", "amount": 5000, "date": "2026-03-01"],
                ["accountId": "manual", "amount": -300, "date": "2026-03-02"],
                ["accountId": "feed", "amount": 700, "date": "2026-03-02", "pending": true],
                ["accountId": "feed", "amount": -1200, "date": "2026-03-03"],
                ["accountId": "manual", "amount": -250, "date": "2026-03-04"],
            ],
        ]
        let period: JSON = ["start": "2026-03-01", "end": "2026-04-01"]
        let rows = try engine.call("cashHistory", [data, period, "2026-03-03"]).array
        XCTAssertEqual(rows.map { $0["balance"].int }, [11000, 35500, 40000, 38800])
        XCTAssertEqual(rows.last?["day"].string, "2026-03-03")
        XCTAssertEqual(try engine.call("cashHistory", [data, period, "2026-02-22"]).array, [])
        let none: JSON = ["accounts": [], "settings": ["currency": "USD"]]
        XCTAssertTrue(try engine.call("cashHistory", [none, period, "2026-03-03"]).array.isEmpty)
    }

    func testOlderEntriesStartHistoryMidPeriodAndCarryIntoNextPeriod() throws {
        let engine = LedgerEngine()
        let data: JSON = [
            "settings": ["currency": "USD"],
            "accounts": [
                ["id": "feed", "kind": "cash", "currency": "USD", "balance": 10000,
                 "date": "2026-03-03", "providerId": "bank"]
            ],
            "observations": [],
            "transactions": [
                ["accountId": "feed", "amount": -500, "date": "2026-03-03"],
                ["accountId": "feed", "amount": -300, "date": "2026-02-27"],
                ["accountId": "feed", "amount": 2000, "date": "2026-03-01"],
                ["accountId": "feed", "amount": -800, "date": "2026-02-12", "pending": true],
            ],
        ]
        let feb: JSON = ["start": "2026-02-01", "end": "2026-03-01"]
        let mar: JSON = ["start": "2026-03-01", "end": "2026-04-01"]
        let early = try engine.call("cashHistory", [data, feb, "2026-03-03"]).array
        XCTAssertEqual(early.first?["day"].string, "2026-02-26")
        XCTAssertEqual(early.map { $0["balance"].int }, [8800, 8500, 8500])
        let later = try engine.call("cashHistory", [data, mar, "2026-03-03"]).array
        XCTAssertEqual(later.map { $0["balance"].int }, [8500, 10500, 10500, 10000])
    }

    func testMatchesEngineAtEachSample() throws {
        let engine = LedgerEngine()
        let ledger = try TestHousehold.load(includeTransfers: true)
        let today = householdDay(ledger)
        let from = shifted(today, by: -64)
        let period: JSON = ["start": .string(from), "end": .string(shifted(today, by: 1))]
        let series = try engine.call("cashHistory", [ledger, period, .string(today)]).array
        XCTAssertEqual(series.count, 49)
        XCTAssertEqual(series.last?["day"].string, today)
        for point in series {
            let result = try engine.call("calculate", [ledger, point["day"]])
            XCTAssertEqual(point["balance"], result["cash"], point["day"].string)
        }
    }
}
