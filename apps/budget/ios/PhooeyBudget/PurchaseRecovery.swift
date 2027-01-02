import StoreKit
import Observation

struct BudgetOffer {
    let displayPrice: String
    let price: Decimal
    let currency: String
    let product: Product?

    static func fetch() async -> BudgetOffer? {
        #if BUDGET_UI_TESTS
            if ProcessInfo.processInfo.arguments.contains("-slowPlan") {
                try? await Task.sleep(for: .seconds(3))
            }
            return BudgetOffer(displayPrice: "$11.99", price: 11.99, currency: "USD", product: nil)
        #else
            guard let products = try? await Product.products(for: [BudgetPurchases.budget]),
                  let product = products.first(where: { $0.id == BudgetPurchases.budget }) else { return nil }
            return BudgetOffer(displayPrice: product.displayPrice, price: product.price,
                               currency: product.priceFormatStyle.currencyCode, product: product)
        #endif
    }
}

/// Session-local StoreKit metadata only. Eligibility and ownership are always checked separately.
@MainActor final class BudgetOfferCache {
    private var cached: (storefront: String, expires: ContinuousClock.Instant, offer: BudgetOffer)?
    private var pending: (storefront: String, task: Task<BudgetOffer?, Never>)?

    func load(storefront: String?, now: ContinuousClock.Instant = .now,
              fetch: @escaping @MainActor () async -> BudgetOffer? = BudgetOffer.fetch) async -> BudgetOffer? {
        if let cached, cached.storefront == storefront, now < cached.expires { return cached.offer }
        cached = nil
        if let pending, pending.storefront == storefront {
            let offer = await pending.task.value
            return pending.task.isCancelled ? nil : offer
        }
        pending?.task.cancel()
        pending = nil
        guard let storefront else { return await fetch() }
        let task = Task { await fetch() }
        pending = (storefront, task)
        let offer = await task.value
        guard !task.isCancelled else { return nil }
        pending = nil
        if let offer { cached = (storefront, now.advanced(by: .seconds(300)), offer) }
        return offer
    }
}

extension ServiceError {
    // The deployed sync endpoint uses 409 for several unrelated billing failures.
    var isOtherPurchaseOwner: Bool {
        status == 409 && message.hasPrefix("This subscription belongs to another Phooey account.")
    }
}

/// A single App Store account can have purchases for several Phooey accounts.
/// Only report an ownership conflict if an explicit restore found no match.
@MainActor struct PurchaseScan {
    private var mismatch: ServiceError?
    private var seen = Set<UInt64>()

    mutating func attempt(_ id: UInt64, submit: () async throws -> Void) async throws -> Bool {
        guard seen.insert(id).inserted else { return false }
        do {
            try await submit()
            return true
        } catch let failure as ServiceError where failure.isOtherPurchaseOwner {
            mismatch = failure
            return false
        }
    }

    func finishWithoutMatch(restore: Bool) throws {
        if restore, let mismatch { throw mismatch }
    }
}

/// One coordinator per signed-in session. StoreKit can deliver the same
/// purchase through the checkout sheet, the listener and a restore.
@MainActor @Observable final class BudgetPurchases {
    nonisolated static let budget = "foo.phooey.budget.annual"
    let offers = BudgetOfferCache()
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
        try await sync(id: transaction.id, original: transaction.originalID, to: store) {
            await transaction.finish()
        }
    }

    func sync(id: UInt64, original: UInt64, to store: BudgetStore, finish: @escaping @MainActor () async -> Void) async throws {
        if let check = checks[id] { return try await check.value }
        let check = Task {
            guard store.purchases === self else { throw CancellationError() }
            do {
                _ = try await store.plan(["action": "sync", "original": .string(String(original))])
            } catch let failure as ServiceError where failure.isOtherPurchaseOwner {
                // The listener and the restore flow may share this task. Never persist
                // another account's failure as a retryable issue on this session.
                throw failure
            } catch {
                // Keep this transaction unfinished. A retry must never call purchase().
                if let failure = error as? ServiceError, [403, 409].contains(failure.status) {
                    issue = failure.message
                } else {
                    issue = "Your App Store purchase hasn’t synced with Phooey yet. Retry here without paying again."
                }
                throw error
            }
            await finish()
            guard store.purchases === self else { return }
            issue = nil
            revision += 1
            await store.refresh()
        }
        checks[id] = check
        defer { checks[id] = nil }
        try await check.value
    }

    /// Never prompts for Apple credentials. Explicit Restore calls AppStore.sync first.
    func recover(_ store: BudgetStore, restore: Bool = false) async throws -> Bool {
        var scan = PurchaseScan()
        #if BUDGET_UI_TESTS
        if ProcessInfo.processInfo.arguments.contains("-otherPurchaseOwner") {
            if try await scan.attempt(1, submit: { try await sync(id: 1, original: 1, to: store, finish: {}) }) {
                return true
            }
        }
        #else
        for await item in StoreKit.Transaction.currentEntitlements
            where Self.restorableIDs.contains(item.unsafePayloadValue.productID) {
            if try await scan.attempt(item.unsafePayloadValue.id, submit: { try await submit(item, to: store) }) {
                return true
            }
        }
        for await item in StoreKit.Transaction.unfinished
            where Self.restorableIDs.contains(item.unsafePayloadValue.productID) {
            if try await scan.attempt(item.unsafePayloadValue.id, submit: { try await submit(item, to: store) }) {
                return true
            }
        }
        #endif
        try scan.finishWithoutMatch(restore: restore)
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
