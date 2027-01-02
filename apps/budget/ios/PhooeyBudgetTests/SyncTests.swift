import XCTest

@testable import PhooeyBudget

private final class MemoryVault: CredentialStorage {
    var key: Credential? = Credential(
        token: "test", expires: .now.addingTimeInterval(3600), user: "u", household: "one")
    func load() -> Credential? { key }
    func save(_ value: Credential) throws { key = value }
    func clear() { key = nil }
}

@MainActor private final class HouseholdService {
    let engine = LedgerEngine()
    let local = LocalLedger(folder: URL.temporaryDirectory.appending(path: newID()))
    let vault = MemoryVault()
    var reachable = true
    var loseReply = false
    var rejectWrite = false
    var scanFailure: ServiceError?
    var unauthorized = false
    var role: JSON = "editor"
    var removed = false
    var ledger: JSON
    var writes: [Data] = []
    var applied = Set<String>()
    var day: JSON { .string(householdDay(ledger)) }
    var purchase: JSON {
        [
            "kind": "transaction",
            "value": [
                "id": "new", "accountId": "checking", "type": "expense", "amount": -1447, "date": day,
                "categoryId": "cat1", "payee": "Test Market",
            ],
        ]
    }
    var paymentRows: [JSON] {
        var debit = purchase["value"]
        debit["id"] = "statement-debit"
        debit["source"] = "csv"
        debit["payee"] = "Transfer to savings"
        let credit: JSON = [
            "id": "statement-credit", "source": "csv", "accountId": "savings", "type": "income",
            "amount": 1447, "date": day, "payee": "Transfer from checking",
        ]
        return [debit, credit]
    }
    func seedUnmatchedHistory() {
        ledger["transactions"] = .array(ledger["transactions"].array + paymentRows)
    }
    init() throws { ledger = try TestHousehold.load() }
    func open() async -> BudgetStore {
        let app = BudgetStore(local: local, vault: vault, monitor: nil, perform: send)
        await app.start()
        return app
    }
    func send(_ path: String, _ token: String, _ method: String, _ body: Data?) async throws -> JSON {
        guard reachable else { throw URLError(.notConnectedToInternet) }
        if unauthorized { throw ServiceError(status: 401, message: "Session expired") }
        XCTAssertEqual(token, "test")
        if path == "/api/session" {
            let second: JSON = ["id": "two", "role": "viewer"]
            let homes: JSON = removed ? [second] : [["id": "one", "role": role], second]
            return ["userId": "u", "hosted": true, "households": homes]
        }
        if path.hasPrefix("/api/households/two/data") { return try engine.call("initial", [day]) }
        if path.hasPrefix("/api/households/one/data") { return ledger }
        XCTAssertEqual(path, "/api/households/one/actions")
        XCTAssertEqual(method, "POST")
        let bytes = try XCTUnwrap(body)
        writes.append(bytes)
        if let scanFailure { throw scanFailure }
        if rejectWrite {
            rejectWrite = false
            ledger["revision"] = .int(ledger["revision"].int + 1)
            throw ServiceError(status: 409, message: "Revision conflict")
        }
        let command = try JSONDecoder().decode(JSON.self, from: bytes)
        XCTAssertFalse(command["requestKey"].string.isEmpty)
        if applied.insert(command["requestKey"].string).inserted {
            XCTAssertEqual(command["revision"], ledger["revision"])
            ledger = try engine.call("preview", [ledger, command["action"], day, day])["data"]
        }
        if loseReply {
            loseReply = false
            throw URLError(.timedOut)
        }
        return ledger
    }
    func close() {
        try? FileManager.default.removeItem(at: local.folder)
    }
}

final class SyncTests: XCTestCase {
    @MainActor func testPlanGroupsCountParentAllocationsOnce() async throws {
        let service = try HouseholdService()
        let store = await service.open()
        let groups = PlanGroup.grouped(store.planRows, store: store)
        let housing = try XCTUnwrap(groups.first { $0.owner == "cat0" })
        XCTAssertEqual(housing.lines.map { $0["categoryId"].string }, ["rent", "repairs", "plumbing"])
        XCTAssertEqual(housing.assigned, 154000)
        let standalone = groups.filter { $0.name == nil }.flatMap(\.lines)
        XCTAssertTrue(standalone.contains { $0.planLimitID == "cat1" })
        XCTAssertTrue(standalone.contains { $0["rollover"].bool })
        XCTAssertFalse(groups.contains { $0.id == "rollover" || $0.id == "period" })
        XCTAssertEqual(groups.reduce(0) { $0 + $1.assigned }, store.result["planned"]["target"].int)
        XCTAssertEqual(groups.reduce(0) { $0 + $1.available }, store.result["planned"]["remaining"].int)
    }

    @MainActor func testTransferPreviewKeepsBothEntriesInRegister() async throws {
        let service = try HouseholdService()
        service.ledger = try TestHousehold.load(includeTransfers: true)
        let store = await service.open()
        let rows = store.data["transactions"].array
        let outgoing = try XCTUnwrap(rows.first { $0.id == "card-out" })
        let incoming = try XCTUnwrap(rows.first { $0.id == "card-in" })
        XCTAssertEqual(store.transferPeer(outgoing), incoming)
        let purchase = try XCTUnwrap(rows.first { $0["type"] == "expense" })
        XCTAssertEqual(store.previewRows([incoming, outgoing, purchase], limit: 2), [incoming, purchase])
        XCTAssertEqual(store.previewRows([outgoing], limit: 2), [outgoing])
        XCTAssertEqual(store.data["transactions"].array, rows)
    }

    @MainActor func testPushLinksResolveOnlyForTheSignedInDeviceAndHousehold() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        service.vault.key?.device = BudgetDevice(id: "fixture", signingKey: Data())
        let app = await service.open()
        let push = BudgetPush()
        let route = UUID().uuidString
        let link = try XCTUnwrap(PushLink(["route": route, "topic": "transactions"]))
        XCTAssertNil(PushLink(["route": "one", "topic": "transactions"]))
        XCTAssertNil(PushLink(["route": route, "topic": "unexpected"]))
        push.remember(["route": .string(route)], scope: app.scope)
        defer { push.remember(.null, scope: app.scope) }
        XCTAssertEqual(push.household(for: link, in: app), "one")
        push.remember(.null, scope: app.scope)
        XCTAssertNil(push.household(for: link, in: app))
    }

    @MainActor func testPushDefersHouseholdNavigationUntilTheEditorCloses() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        service.vault.key?.device = BudgetDevice(id: "fixture", signingKey: Data())
        let app = await service.open()
        let push = BudgetPush()
        let route = UUID().uuidString
        let link = try XCTUnwrap(PushLink(["route": route, "topic": "budget"]))
        push.remember(["route": .string(route)], scope: "u.two")
        defer { push.remember(.null, scope: "u.two") }
        push.link = link
        var checks = 0
        let destination = await push.pendingLink(in: app) {
            checks += 1
            return checks == 1
        }
        XCTAssertEqual(checks, 2)
        XCTAssertEqual(destination?.1, "two")
        XCTAssertEqual(push.link, link)
        await app.refresh("two")
        XCTAssertEqual(app.household.id, "two")
        let ready = await push.pendingLink(in: app) { false }
        XCTAssertEqual(ready?.0, link)
        push.link = nil
        let empty = await push.pendingLink(in: app) { false }
        XCTAssertNil(empty)
    }

    @MainActor func testAccountDeletionClearsOnlyTheConfirmedHostedSession() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        app.accountDeleted(user: "someone-else")
        XCTAssertTrue(app.authenticated)
        XCTAssertNotNil(try service.local.read("u", "one"))
        app.accountDeleted(user: "u")
        XCTAssertFalse(app.authenticated)
        XCTAssertTrue(app.data.isNull)
        XCTAssertNil(service.vault.key)
        XCTAssertNil(try service.local.read("u", "one"))
    }

    @MainActor func testReminderPreferencesAndActivityAreScopedToMemberAndHousehold() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        service.ledger["tags"] = [["id": "claim", "name": "Reimbursement", "reminder": service.day]]
        var requests: [JSON] = []
        let app = BudgetStore(local: service.local, vault: service.vault, monitor: nil) { path, token, method, body in
            if path == "/api/households/one/notifications" {
                XCTAssertEqual(method, body == nil ? "GET" : "POST")
                requests.append(try body.map { try JSONDecoder().decode(JSON.self, from: $0) } ?? .null)
                return ["available": true, "topics": ["tags"], "weeklyDigest": false, "events": [
                    ["id": "a", "topic": "invitations", "text": "Invitation activity"],
                    ["id": "b", "topic": "household", "text": "Household changes"],
                ]]
            }
            return try await service.send(path, token, method, body)
        }
        await app.start()
        let settings = try await app.reminderPreferences()
        XCTAssertEqual(settings["weeklyDigest"], false)
        _ = try await app.reminderPreferences(weeklyDigest: true)
        _ = try await app.reminderPreferences(topics: [])
        _ = try await app.reminderPreferences(weeklyDigest: false)
        XCTAssertEqual(requests, [.null, ["weeklyDigest": true], ["topics": []], ["weeklyDigest": false]])
        _ = try await app.reminderPreferences(emailRevision: "current")
        _ = try await app.reminderPreferences(weeklyDigest: true, emailRevision: "current")
        XCTAssertEqual(Array(requests.suffix(2)), [.null, ["weeklyDigest": true, "emailRevision": "current"]])

        let defaults = UserDefaults.standard
        let keys = ["tags", "invitations", "household"].map { preferenceKey(app, "reminder." + $0) }
        let old = keys.map { defaults.string(forKey: $0) }
        defer { for (key, value) in zip(keys, old) { defaults.set(value, forKey: key) } }
        for key in keys { defaults.removeObject(forKey: key) }
        XCTAssertTrue(deviceReminders(app).contains { $0["topic"] == "tags" })
        XCTAssertEqual(visibleActivity(app).map(\.id), ["a", "b"])
        defaults.set("hide", forKey: keys[0])
        defaults.set("hide", forKey: keys[1])
        XCTAssertFalse(deviceReminders(app).contains { $0["topic"] == "tags" })
        XCTAssertEqual(visibleActivity(app).map(\.id), ["b"])

        await app.refresh("two")
        XCTAssertEqual(app.household.id, "two")
        XCTAssertTrue(app.reminderEvents.isEmpty)
    }

    @MainActor func testPurchaseRecoverySkipsForeignTransactionsAndFinishesOnlyTheMatchingOne() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let mismatch = "This subscription belongs to another Phooey account. Sign in with the original account or use account recovery."
        var requests = [String]()
        let app = BudgetStore(local: service.local, vault: service.vault, monitor: nil) { path, _, _, body in
            if path == "/api/session" { return ["userId": "u", "hosted": true, "households": []] }
            XCTAssertEqual(path, "/api/native-subscription")
            let request = try JSONDecoder().decode(JSON.self, from: XCTUnwrap(body))
            XCTAssertEqual(request["action"], "sync")
            let original = request["original"].string
            requests.append(original)
            if original == "1" { throw ServiceError(status: 409, message: mismatch) }
            if original == "3" { throw ServiceError(status: 409, message: "Billing changed.") }
            return [:]
        }
        await app.start()
        let purchases = app.purchases
        var finished = [UInt64]()
        var scan = PurchaseScan()
        for id: UInt64 in [1, 1, 2] {
            let matched = try await scan.attempt(id) {
                try await purchases.sync(id: id, original: id, to: app) { finished.append(id) }
            }
            XCTAssertEqual(matched, id == 2)
            XCTAssertNil(purchases.issue)
        }
        XCTAssertEqual(requests, ["1", "2"])
        XCTAssertEqual(finished, [2])
        XCTAssertEqual(purchases.revision, 1)

        // Unrelated conflicts must still surface, even when a different owner was seen first.
        do {
            _ = try await scan.attempt(3) {
                try await purchases.sync(id: 3, original: 3, to: app) { finished.append(3) }
            }
            XCTFail("Expected the billing conflict")
        } catch let failure as ServiceError {
            XCTAssertEqual(failure.message, "Billing changed.")
        }
        XCTAssertEqual(purchases.issue, "Billing changed.")
        XCTAssertEqual(finished, [2])
    }

    @MainActor func testHouseholdRefreshDoesNotCancelPlanCheckBeforeFirstPurchase() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        weak var active: BudgetStore?
        let app = BudgetStore(local: service.local, vault: service.vault, monitor: nil) { path, _, _, _ in
            if path == "/api/session" { return ["userId": "u", "hosted": true, "households": []] }
            XCTAssertEqual(path, "/api/native-subscription")
            await active?.refresh()
            return ["canBuy": true]
        }
        active = app
        await app.start()
        let response = try await app.plan()
        XCTAssertTrue(response["canBuy"].bool)
        XCTAssertTrue(app.data.isNull)
    }

    @MainActor func testEditorOpeningHistoryMatchesOnceAcrossRefreshAndRelaunch() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        service.seedUnmatchedHistory()
        let app = await service.open()
        XCTAssertNil(app.error)
        XCTAssertEqual(service.writes.count, 1)
        let request = try JSONDecoder().decode(JSON.self, from: XCTUnwrap(service.writes.first))
        XCTAssertEqual(request["action"]["kind"], "matchTransfers")
        let matches = app.result["transferMatches"]
        XCTAssertFalse(matches["needsScan"].bool)
        XCTAssertEqual(matches["items"][0]["kind"], "automatic")
        XCTAssertEqual(matches["items"][0]["outgoing"], "statement-debit")
        let updated = try XCTUnwrap(service.local.read("u", "one"))
        XCTAssertEqual(updated.ledger, service.ledger)
        await app.refresh()
        let reopened = await service.open()
        XCTAssertEqual(reopened.result["transferMatches"], matches)
        XCTAssertEqual(service.writes.count, 1)
    }

    @MainActor func testHistoryScanWaitsForImportAndToleratesAnOlderService() async throws {
        for status in [409, 400] {
            let service = try HouseholdService()
            defer { service.close() }
            service.seedUnmatchedHistory()
            service.scanFailure = ServiceError(status: status, message: status == 409 ? "Busy" : "Unknown budget edit.")
            let app = await service.open()
            XCTAssertNil(app.error)
            XCTAssertTrue(app.online)
            XCTAssertTrue(app.result["transferMatches"]["needsScan"].bool)
            service.scanFailure = nil
            await app.refresh()
            if status == 400 {
                XCTAssertNotNil(app.transferScanIssue)
                XCTAssertEqual(service.writes.count, 1)
                service.ledger["revision"] = .int(service.ledger["revision"].int + 1)
                await app.refresh()
            }
            XCTAssertEqual(service.writes.count, 2)
            XCTAssertNil(app.transferScanIssue)
            XCTAssertFalse(app.result["transferMatches"]["needsScan"].bool)
        }
    }

    @MainActor func testViewerCanSeeCandidatesButCannotTriggerHistoryScan() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        service.seedUnmatchedHistory()
        service.role = "viewer"
        let app = await service.open()
        await app.refresh()
        XCTAssertFalse(app.canEdit)
        XCTAssertTrue(service.writes.isEmpty)
        XCTAssertTrue(app.result["transferMatches"]["needsScan"].bool)
        XCTAssertEqual(app.result["transferMatches"]["items"][0]["kind"], "suggestion")
        service.role = "editor"
        await app.refresh()
        XCTAssertTrue(app.canEdit)
        XCTAssertEqual(service.writes.count, 1)
        XCTAssertEqual(app.result["transferMatches"]["items"][0]["kind"], "automatic")
    }

    @MainActor func testOfflineEntryStillDetectsAnImportedTransferAsDuplicate() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.reachable = false
        await app.refresh()
        try await app.save(service.purchase)
        XCTAssertNil(app.entries.first?.submitted)

        // Another device imports both sides while this expense is still queued.
        service.seedUnmatchedHistory()
        let imported = try service.engine.call("preview", [
            service.ledger, ["kind":"matchTransfers"], service.day, service.day
        ])["data"]
        service.ledger = imported
        let debit = try XCTUnwrap(imported["transactions"].array.first { $0.id == "statement-debit" })
        XCTAssertEqual(debit["type"], "transfer")
        XCTAssertEqual(debit["transferOrigin"]["type"], "expense")
        XCTAssertTrue(debit["transferOrigin"]["automatic"].bool)

        service.reachable = true
        let reopened = await service.open()
        let entry = try XCTUnwrap(reopened.entries.first)
        XCTAssertEqual(entry.possibleMatch, "statement-debit")
        XCTAssertNotNil(entry.warning)
        XCTAssertNil(entry.submitted)
        XCTAssertTrue(service.writes.isEmpty)
        await reopened.resolve(entry, keep: false)
        await reopened.refresh()
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertTrue(service.writes.isEmpty)
        XCTAssertFalse(reopened.data["transactions"].array.contains { $0.id == "new" })
        XCTAssertEqual(reopened.result["transferMatches"]["items"][0]["kind"], "automatic")
    }

    @MainActor func testConflictIsPreservedUntilExplicitRetry() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.rejectWrite = true
        try await app.save(service.purchase)
        let reopened = await service.open()
        let item = try XCTUnwrap(reopened.entries.first)
        XCTAssertEqual(item.warning, "Revision conflict")
        XCTAssertNil(item.submitted)
        XCTAssertEqual(service.writes.count, 1)
        await reopened.resolve(item, keep: true)
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(service.writes.count, 2)
        XCTAssertNotEqual(service.writes.first, service.writes.last)
        XCTAssertEqual(reopened.data["transactions"].array.filter { $0.id == "new" }.count, 1)
    }

    @MainActor func testUnauthorizedResponseLocksAndRequiresNewSession() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.unauthorized = true
        await app.refresh()
        XCTAssertFalse(app.authenticated)
        XCTAssertTrue(app.data.isNull)
        XCTAssertNil(service.vault.load())
        XCTAssertTrue(app.household.isNull)
    }

    @MainActor func testOfflineRestartDemotionSwitchAndReconnection() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        XCTAssertTrue(app.canEdit)
        let before = app.result["planned"]["remaining"].int
        service.reachable = false
        await app.refresh()
        XCTAssertFalse(app.online)
        try await app.save(service.purchase)
        XCTAssertEqual(app.result["planned"]["remaining"].int, before)
        XCTAssertTrue(service.writes.isEmpty)
        let reopened = await service.open()
        XCTAssertEqual(reopened.entries.map(\.id), ["new"])
        XCTAssertNil(try service.local.read("another", "one"))
        service.reachable = true
        service.role = "viewer"
        await reopened.refresh()
        XCTAssertFalse(reopened.canEdit)
        XCTAssertEqual(service.writes.count, 0)
        await reopened.refresh("two")
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(reopened.queuedCount, 1)
        service.role = "editor"
        await reopened.refresh("one")
        XCTAssertEqual(service.writes.count, 1)
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(reopened.result["planned"]["remaining"].int, before - 1447)
        service.removed = true
        await reopened.refresh()
        XCTAssertEqual(reopened.household.id, "two")
        XCTAssertNil(try service.local.read("u", "one"))
    }

    @MainActor func testLostReplyRetriesExactRequestAfterRestart() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.loseReply = true
        try await app.save(service.purchase)
        XCTAssertEqual(app.entries.first?.submitted, service.writes.first)
        XCTAssertFalse(app.online)
        let reopened = await service.open()
        XCTAssertEqual(service.writes.count, 2)
        XCTAssertEqual(service.writes.first, service.writes.last)
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(reopened.data["transactions"].array.filter { $0.id == "new" }.count, 1)
    }

    @MainActor func testDuplicateReviewCanUseExistingOrKeepBoth() async throws {
        for keep in [false, true] {
            let service = try HouseholdService()
            defer { service.close() }
            let app = await service.open()
            service.reachable = false
            await app.refresh()
            try await app.save(service.purchase)
            var other = service.purchase
            other["value"]["id"] = "imported"
            other["value"]["payee"] = "Bank record"
            service.ledger = try service.engine.call("preview", [service.ledger, other, service.day, service.day])[
                "data"]
            service.reachable = true
            await app.refresh()
            let item = try XCTUnwrap(app.entries.first)
            XCTAssertEqual(item.possibleMatch, "imported")
            XCTAssertTrue(service.writes.isEmpty)
            await app.resolve(item, keep: keep)
            XCTAssertTrue(app.entries.isEmpty)
            XCTAssertEqual(service.writes.count, keep ? 1 : 0)
        }
    }

    @MainActor func testChangedCategoryPausesEntryAndExpiryLocksCache() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.reachable = false
        await app.refresh()
        try await app.save(service.purchase)
        var categories = service.ledger["categories"].array
        let index = try XCTUnwrap(categories.firstIndex(where: { $0.id == "cat1" }))
        categories[index]["name"] = "Different"
        service.ledger["categories"] = .array(categories)
        service.reachable = true
        await app.refresh()
        XCTAssertNotNil(app.entries.first?.warning)
        XCTAssertTrue(service.writes.isEmpty)
        service.vault.key = Credential(token: "expired", expires: .distantPast, user: "u", household: "one")
        let locked = await service.open()
        XCTAssertTrue(locked.data.isNull)
        XCTAssertFalse(locked.signedIn)
    }
}

extension SyncTests {
    @MainActor func testWidgetHouseholdIsolationAndPending() async throws {
        let service = try HouseholdService()
        let file = WidgetFile(url: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let name = UUID().uuidString
        let prefs = try XCTUnwrap(UserDefaults(suiteName: name))
        defer {
            try? file.replace(with: nil)
            prefs.removePersistentDomain(forName: name)
        }
        let publisher = WidgetPublisher(file: file, preferences: prefs) {}
        let store = BudgetStore(local: service.local, vault: service.vault, monitor: nil,
            widgets: publisher, perform: service.send)
        await store.start()
        store.enableWidgets(true)
        let first = try XCTUnwrap(file.read()?.totals)
        service.reachable = false
        await store.refresh()
        XCTAssertTrue(try XCTUnwrap(file.read()).offline)
        try await store.save(service.purchase)
        XCTAssertTrue(try XCTUnwrap(file.read()).pending)
        XCTAssertEqual(file.read()?.totals, first)
        service.reachable = true
        await store.refresh("two")
        XCTAssertNil(file.read())
        store.enableWidgets(true)
        XCTAssertNil(try XCTUnwrap(file.read()).totals)
        await store.refresh("one")
        let next = try XCTUnwrap(file.read())
        XCTAssertFalse(next.pending)
        XCTAssertEqual(next.totals?.spending, first.spending + 1447)
        service.unauthorized = true
        await store.refresh()
        XCTAssertNil(file.read())
    }
}
