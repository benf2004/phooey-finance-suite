import StoreKit
import Observation

/// One coordinator per signed-in session. StoreKit can deliver the same
/// purchase through the checkout sheet, the listener and a restore.
@MainActor @Observable final class BudgetPurchases {
    static let budget = "foo.phooey.budget.annual"
    // Older Bundle transactions must remain restorable after removal from sale.
    private static let restorableIDs = [budget, "foo.phooey.bundle.annual"]

    private var checks: [UInt64: Task<Void, Error>] = [:]
    private(set) var issue: String?
    private(set) var revision = 0
    var checking: Bool { !checks.isEmpty }

    func submit(_ result: VerificationResult<StoreKit.Transaction>, to store: BudgetStore) async throws {
        let transaction: StoreKit.Transaction
        do { transaction = try result.payloadValue }
        catch {
            issue = "Apple couldn’t verify this transaction on your device. Try Restore Purchases."
            throw error
        }
        guard Self.restorableIDs.contains(transaction.productID), store.server.isHosted,
              store.authenticated, store.purchases === self else { throw CancellationError() }
        if let check = checks[transaction.id] { return try await check.value }
        let check = Task {
            guard store.purchases === self else { throw CancellationError() }
            do {
                _ = try await store.plan(["action": "sync", "original": .string(String(transaction.originalID))])
            } catch {
                // Keep this transaction unfinished. A retry must never call purchase().
                if let failure = error as? ServiceError, [403, 409].contains(failure.status) {
                    issue = failure.message
                } else {
                    issue = "Your App Store purchase hasn’t synced with Phooey yet. Retry here without paying again."
                }
                throw error
            }
            await transaction.finish()
            guard store.purchases === self else { return }
            issue = nil
            revision += 1
            await store.refresh()
        }
        checks[transaction.id] = check
        defer { checks[transaction.id] = nil }
        try await check.value
    }

    /// Never prompts for Apple credentials. Explicit Restore calls AppStore.sync first.
    func recover(_ store: BudgetStore) async throws -> Bool {
        for await item in StoreKit.Transaction.currentEntitlements
            where Self.restorableIDs.contains(item.unsafePayloadValue.productID) {
            try await submit(item, to: store)
            return true
        }
        for await item in StoreKit.Transaction.unfinished
            where Self.restorableIDs.contains(item.unsafePayloadValue.productID) {
            try await submit(item, to: store)
            return true
        }
        issue = nil
        return false
    }

    func listen(_ store: BudgetStore) async {
        guard store.server.isHosted, store.authenticated else { return }
        for await item in StoreKit.Transaction.unfinished {
            if Task.isCancelled { return }
            if Self.restorableIDs.contains(item.unsafePayloadValue.productID) { try? await submit(item, to: store) }
        }
        for await item in StoreKit.Transaction.updates {
            if Task.isCancelled { return }
            if Self.restorableIDs.contains(item.unsafePayloadValue.productID) { try? await submit(item, to: store) }
        }
    }
}
