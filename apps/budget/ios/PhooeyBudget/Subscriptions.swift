import StoreKit
import SwiftUI

@MainActor
enum BudgetPurchases {
    static let budget = "foo.phooey.budget.annual"
    static let bundle = "foo.phooey.bundle.annual"
    static let ids = [budget, bundle]

    static func submit(_ result: VerificationResult<StoreKit.Transaction>, to store: BudgetStore)
        async throws
    {
        let transaction = try result.payloadValue
        guard ids.contains(transaction.productID), store.server.isHosted, store.authenticated else {
            return
        }
        _ = try await store.plan([
            "action": "sync", "original": .string(String(transaction.originalID)),
        ])
        await transaction.finish()
        await store.refresh()
    }

    static func listen(_ store: BudgetStore) async {
        guard store.server.isHosted, store.authenticated else { return }
        for await item in StoreKit.Transaction.unfinished {
            if Task.isCancelled { return }
            try? await submit(item, to: store)
        }
        for await item in StoreKit.Transaction.updates {
            if Task.isCancelled { return }
            // A failed server check leaves this transaction unfinished for retry.
            try? await submit(item, to: store)
        }
    }
}

extension BudgetStore {
    func plan(_ requestBody: JSON = ["action": "status"]) async throws -> JSON {
        guard server.isHosted else { throw BudgetFailure("Subscriptions apply to hosted accounts.") }
        return try await request("/api/native-subscription", method: "POST", body: requestBody)
    }
}

func planDate(_ value: JSON) -> String {
    Date(timeIntervalSince1970: Double(value.int)).formatted(date: .abbreviated, time: .omitted)
}

struct PhooeyAccount: View {
    @Environment(BudgetStore.self) private var store
    @State private var status: JSON = .null
    @State private var products: [Product] = []
    @State private var selection: Product?
    @State private var manage = false
    @State private var working = false
    @State private var message: String?
    @State private var confirmCancel = false
    @State private var security = false
    @State private var cancelStripe = false
    @Environment(\.scenePhase) private var phase
    private var provider: String { status["provider"].string }
    private var trial: Bool { status["trialUntil"].int > 0 }
    private var remainingTrial: String? {
        guard trial else { return nil }
        let trialPlan = status["trialPlan"].string.capitalized
        if current == "Bundle" || current == trialPlan { return nil }
        if trialPlan == "Bundle" && current == "Budget" { return "Finance and Invoicer" }
        if trialPlan == "Bundle" && current == "Finance" { return "Budget" }
        return trialPlan == "Finance" ? "Finance and Invoicer" : trialPlan
    }
    private var current: String { status["plan"].string.capitalized }

    var body: some View {
        List {
            if working { ProgressView("Checking account…") }
            if let message {
                Section {
                    Text(message)
                    Button("Refresh") { refresh() }
                }
            }
            if !status.isNull {
                if status["sponsored"].bool {
                    Text("Your separate Budget sign-in uses a shared plan. The plan owner manages billing.")
                } else {
                    access
                    offers
                    Section {
                        Button("Restore Purchases") { restore() }
                    } footer: {
                        Text(
                            "Use the Phooey account that made the purchase. If you used another account, sign out and sign in to that account or choose Forgot Password."
                        )
                    }
                }
            }
            Section {
                Button {
                    cancelStripe = false
                    security = true
                } label: {
                    Label("Profile and Security", systemImage: "person.crop.circle")
                }
            } header: {
                Text("Account")
            } footer: {
                Text(
                    "Confirm your identity to edit your profile, manage sign-in methods and devices, or delete your account."
                )
            }
        }
        .disabled(working)
        .navigationTitle("Phooey Account")
        .task { refresh() }
        .onChange(of: phase) { if phase == .active && !working && !security { refresh() } }
        .manageSubscriptionsSheet(isPresented: $manage)
        .onChange(of: manage) {
            if !manage {
                run {
                    for await item in StoreKit.Transaction.currentEntitlements {
                        if BudgetPurchases.ids.contains(try item.payloadValue.productID) {
                            try await BudgetPurchases.submit(item, to: store)
                            break
                        }
                    }
                }
            }
        }
        .sheet(isPresented: $security, onDismiss: { refresh() }) {
            AccountSecurity(cancelStripe: cancelStripe)
        }
        .alert("Stop automatic renewal?", isPresented: $confirmCancel) {
            Button("Keep Subscription", role: .cancel) {}
            Button("Turn Off Renewal", role: .destructive) {
                cancelStripe = true
                security = true
            }
        } message: {
            Text(
                "Access continues through " + planDate(status["end"]) + ". Confirm your identity to finish."
            )
        }
        .alert(
            "Subscribe today?",
            isPresented: Binding(get: { selection != nil }, set: { if !$0 { selection = nil } }),
            presenting: selection
        ) { product in
            Button("Subscribe") { purchase(product) }
            Button(trial ? "Continue Trial" : "Cancel", role: .cancel) {}
        } message: { product in
            Text(purchaseExplanation(product))
        }
    }
    private func purchaseExplanation(_ product: Product) -> String {
        let intro =
            "Your annual subscription starts today at " + product.displayPrice
            + ". It renews each year until canceled."
        guard trial else { return intro }
        let date = planDate(status["trialUntil"])
        return intro + " Your trial ends " + date + ". Other trial products stay available until then."
    }

    @ViewBuilder private var access: some View {
        if !provider.isEmpty {
            Section("Subscription") {
                LabeledContent("Plan", value: current.isEmpty ? provider : current)
                LabeledContent("Billing", value: provider)
                if status["end"].int > 0 {
                    LabeledContent(
                        status["legacyTrial"].bool ? "Trial ends" : status["renew"].bool ? "Renews" : "Ends",
                        value: planDate(status["end"]))
                }
                if provider == "Apple" { Button("Manage Subscription") { manage = true } }
                if provider == "Stripe" && status["renew"].bool {
                    Button("Turn Off Renewal", role: .destructive) { confirmCancel = true }
                }
                if current == "Finance" {
                    Text("Your plan includes Finance and Invoicer. You can still join an invited household.")
                }
            }
        }
        if status["eligible"].bool {
            Section {
                Button("Create My Household") {
                    run {
                        _ = try await store.plan(["action": "start"])
                        await store.refresh()
                    }
                }
            } footer: {
                Text("Start a 30-day Budget trial. No card required. You won’t be charged when it ends.")
            }
        } else if let remainingTrial {
            Section("Free trial") {
                LabeledContent(
                    remainingTrial + " trial ends",
                    value: planDate(status["trialUntil"]))
                if status["canExpand"].bool {
                    Button("Try All Three Apps Until Then") {
                        run {
                            _ = try await store.plan(["action": "expand"])
                            await store.refresh()
                        }
                    }
                }
                Text("Trial access ends without a charge. Paid access continues separately.")
            }
        }
    }

    @ViewBuilder private var offers: some View {
        if status["canBuy"].bool {
            Section {
                ForEach(products, id: \.id) { product in
                    Button {
                        selection = product
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(product.id == BudgetPurchases.bundle ? "Bundle" : "Budget").font(.headline)
                            Text(product.displayPrice + " / year").font(.title2.bold())
                            Text(
                                product.id == BudgetPurchases.bundle
                                    ? "Budget, Finance and Invoicer" : "A hosted household with shared budgeting"
                            ).foregroundStyle(.secondary)
                        }.padding(.vertical, 6)
                    }
                }
                Link("Terms of Use", destination: URL(string: "https://legal.phooey.foo/terms/")!)
                Link("Privacy Policy", destination: URL(string: "https://legal.phooey.foo/privacy/")!)
            } header: {
                Text("Annual plans")
            } footer: {
                Text(
                    "Payment starts immediately. Plans renew annually until canceled in App Store settings.")
            }
        }
    }
    private func refresh() { run {} }
    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard !working else { return }
        working = true
        message = nil
        Task {
            defer { working = false }
            do {
                try await action()
                status = try await store.plan()
                if status["canBuy"].bool {
                    products = try await Product.products(for: BudgetPurchases.ids).sorted {
                        $0.price < $1.price
                    }
                    if products.isEmpty { message = "The App Store could not load plans. Try again later." }
                }
            } catch { message = error.localizedDescription }
        }
    }
    private func restore() {
        run {
            try await AppStore.sync()
            for await item in StoreKit.Transaction.currentEntitlements {
                if BudgetPurchases.ids.contains(try item.payloadValue.productID) {
                    try await BudgetPurchases.submit(item, to: store)
                    message = "Subscription restored."
                    return
                }
            }
            message = "No active App Store subscription was found."
        }
    }
    private func purchase(_ product: Product) {
        run {
            let result = try await store.plan(["action": "prepare", "product": .string(product.id)])
            guard let token = UUID(uuidString: result["token"].string) else {
                throw BudgetFailure("Refresh your account.")
            }
            switch try await product.purchase(options: [.appAccountToken(token)]) {
            case .success(let item): try await BudgetPurchases.submit(item, to: store)
            case .pending: message = "Waiting for approval. Your current access is unchanged."
            case .userCancelled: _ = try await store.plan(["action": "cancel"])
            @unknown default: message = "Check your subscription status."
            }
        }
    }
}
