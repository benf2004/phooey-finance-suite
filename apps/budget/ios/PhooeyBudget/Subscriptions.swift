import StoreKit
import SwiftUI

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
    var join: (() -> Void)?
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

    private var picker: Bool { status["canBuy"].bool || status["eligible"].bool }
    private var busy: Bool { working || store.purchases.checking }
    private var issue: String? { store.purchases.issue }
    private var landing: Bool { join != nil }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                if landing { header }
                if status.isNull && busy {
                    ProgressView("Checking your plan…").padding(.vertical, 48)
                }
                if let issue {
                    notice(issue, title: "Check purchase") { retry() }
                } else if let message {
                    notice(message, title: "Refresh") { refresh() }
                }
                if !status.isNull {
                    if status["sponsored"].bool {
                        Text("Your sign-in uses a shared plan. The plan owner manages billing.").budgetSurface()
                    } else {
                        if picker && issue == nil && landing {
                            VStack(spacing: 8) {
                                BudgetWallet()
                                Text("Budget together").foregroundStyle(Color.budgetInk).font(.system(.largeTitle, design: .rounded, weight: .bold))
                                    .accessibilityAddTraits(.isHeader)
                                Text("Plan spending, track bills and save for goals in one shared household.")
                                    .font(.body).foregroundStyle(Color.budgetMuted).frame(maxWidth: 335)
                            }.multilineTextAlignment(.center)
                        }
                        access
                        if issue == nil {
                            if status["eligible"].bool { trialButton }
                            if status["canBuy"].bool { offers }
                        }
                    }
                }
                footer
            }
            .frame(maxWidth: 500).padding(.horizontal, 20).padding(.bottom, 20)
            .padding(.top, landing ? 4 : 16)
            .frame(maxWidth: .infinity)
        }
        .background(Color.budgetCanvas.ignoresSafeArea())
        .navigationTitle(landing ? "" : "Phooey Account")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(landing ? .hidden : .automatic, for: .navigationBar)
        .task { refresh() }
        .onChange(of: store.purchases.revision) { if !working { refresh() } }
        .onChange(of: phase) { if phase == .active && !busy && !security && !manage { refresh() } }
        .manageSubscriptionsSheet(isPresented: $manage)
        .onChange(of: manage) {
            if !manage {
                run { _ = try await store.purchases.recover(store) }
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
            "Subscribe to " + (selection?.id == BudgetPurchases.bundle ? "Bundle" : "Budget") + "?",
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

    private var header: some View {
        HStack(spacing: 5) {
            Image("PhooeyMark").resizable().scaledToFit().frame(width: 84).accessibilityLabel("Phooey")
            Text("budget").font(.system(.headline, design: .rounded, weight: .bold)).foregroundStyle(.tint)
            Spacer()
            if busy && !status.isNull { ProgressView().controlSize(.small) }
            Menu {
                profile
                Button("Refresh", systemImage: "arrow.clockwise") {
                    run { await store.refresh() }
                }
                Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right") {
                    Task { await store.signOut() }
                }
            } label: {
                Image(systemName: "person.crop.circle").font(.title2).frame(width: 44, height: 44)
                    .background(Color.budgetCard, in: Circle()).accessibilityLabel("Account")
            }
        }
    }

    private var profile: some View {
        Button("Profile and Security", systemImage: "person.crop.circle") {
            cancelStripe = false
            security = true
        }
    }

    private func notice(_ text: String, title: String, action: @escaping () -> Void) -> some View {
        VStack(spacing: 12) {
            Text(text).multilineTextAlignment(.center)
            Button(title, action: action).buttonStyle(.bordered).disabled(busy)
        }.frame(maxWidth: .infinity).budgetSurface()
    }

    private var trialButton: some View {
        VStack(spacing: 9) {
            Button {
                run {
                    _ = try await store.plan(["action": "start"])
                    await store.refresh()
                }
            } label: {
                Text("Try Budget free for 30 days").foregroundStyle(.white)
                    .font(.headline).frame(maxWidth: .infinity, minHeight: 26)
            }
            .buttonStyle(.borderedProminent).controlSize(.large).tint(Color.budgetAction)
            .disabled(busy).accessibilityHint("Creates your household and starts your free trial")
            Text("No card needed. No automatic charge.")
                .font(.footnote).foregroundStyle(Color.budgetMuted)
        }
    }

    @ViewBuilder private var access: some View {
        if !provider.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                Text(current.isEmpty ? provider : current).font(.title2.bold())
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
                    Text("Upgrade through your billing provider to add Budget, or join an invited household.")
                }
                if landing {
                    Button("Refresh Household") { run { await store.refresh() } }
                }
            }.budgetSurface().disabled(busy)
        }
        if let remainingTrial {
            VStack(alignment: .leading, spacing: 12) {
                LabeledContent(remainingTrial + " trial ends", value: planDate(status["trialUntil"]))
                    .font(.headline)
                if status["canExpand"].bool {
                    Button("Try all three apps until then") {
                        run {
                            _ = try await store.plan(["action": "expand"])
                            await store.refresh()
                        }
                    }
                }
                Text("Trial access ends without a charge. Paid access continues separately.")
                    .font(.subheadline).foregroundStyle(Color.budgetMuted)
            }.budgetSurface().disabled(busy)
        }
    }

    private var offers: some View {
        VStack(spacing: 12) {
            HStack(spacing: 12) {
                if !type.isAccessibilitySize { Rectangle().frame(height: 1).opacity(0.2) }
                Text(status["eligible"].bool ? "Or subscribe today" : "Annual plans")
                    .font(.subheadline.weight(.semibold)).layoutPriority(1).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                if !type.isAccessibilitySize { Rectangle().frame(height: 1).opacity(0.2) }
            }.foregroundStyle(Color.budgetMuted)
            #if BUDGET_UI_TESTS
                AnnualPlanButton(id: BudgetPurchases.budget, price: "$11.99") {}
                AnnualPlanButton(id: BudgetPurchases.bundle, price: "$21.99") {}
            #else
                ForEach(products, id: \.id) { product in
                    AnnualPlanButton(id: product.id, price: product.displayPrice) { selection = product }
                }
            #endif
            Text("Apple charges you today. Plans renew yearly until canceled in App Store settings.")
                .multilineTextAlignment(.center).font(.footnote).foregroundStyle(Color.budgetMuted)
        }
        .disabled(busy)
    }

    private var footer: some View {
        VStack(spacing: 0) {
            let row = type.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout(spacing: 20))
            row {
                if let join {
                    Button("Use invite link", action: join).frame(minHeight: 44)
                }
                if !status["sponsored"].bool {
                    Button("Restore Purchases") { restore() }.frame(minHeight: 44).disabled(busy)
                }
            }.font(.subheadline.weight(.semibold))
            if !landing { profile.frame(minHeight: 44) }
            row {
                Link("Terms of Use", destination: URL(string: "https://legal.phooey.foo/terms/")!)
                Link("Privacy Policy", destination: URL(string: "https://legal.phooey.foo/privacy/")!)
            }.font(.footnote).tint(Color.budgetMuted).frame(minHeight: 44)
        }
    }
    @Environment(\.dynamicTypeSize) private var type

    private func refresh() { run {} }
    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard !working else { return }
        working = true
        message = nil
        let purchases = store.purchases
        Task {
            defer { working = false }
            do {
                try await action()
                guard store.purchases === purchases else { return }
                var next = try await store.plan()
                #if !BUDGET_UI_TESTS
                    if next["canBuy"].bool && issue == nil && status.isNull {
                        if try await purchases.recover(store) { next = try await store.plan() }
                    }
                #endif
                status = next
                #if !BUDGET_UI_TESTS
                    if status["canBuy"].bool && issue == nil {
                        products = try await Product.products(for: BudgetPurchases.ids).sorted {
                            $0.price < $1.price
                        }
                        if products.count < BudgetPurchases.ids.count {
                            message = "The App Store couldn’t load all plans. Refresh to try again."
                        }
                    }
                #endif
            } catch is CancellationError {
                if store.purchases === purchases && status.isNull {
                    message = "Your account changed. Refresh to check your plan."
                }
            } catch { message = error.localizedDescription }
        }
    }

    private func retry() {
        run {
            if try await !store.purchases.recover(store) {
                message = "No active purchase found. Use Restore Purchases to check with Apple."
            }
        }
    }

    private func restore() {
        run {
            try await AppStore.sync()
            if try await !store.purchases.recover(store) {
                message = "No active App Store subscription was found."
            }
        }
    }

    private func purchase(_ product: Product) {
        run {
            let purchases = store.purchases
            let result = try await store.plan(["action": "prepare", "product": .string(product.id)])
            guard let token = UUID(uuidString: result["token"].string) else {
                throw BudgetFailure("Refresh your account.")
            }
            switch try await product.purchase(options: [.appAccountToken(token)]) {
            case .success(let item): try await purchases.submit(item, to: store)
            case .pending: message = "Waiting for approval. Your current access is unchanged."
            case .userCancelled:
                if store.purchases === purchases { _ = try await store.plan(["action": "cancel"]) }
            @unknown default: message = "Check your subscription status."
            }
        }
    }
}
