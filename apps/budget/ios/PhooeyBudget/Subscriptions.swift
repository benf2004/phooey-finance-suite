import StoreKit
import SwiftUI

enum WebPurchaseDestination {
    case simpleFIN, budget

    func url(storefront: String?) -> URL? {
        guard storefront == "USA" else { return nil }
        switch self {
        case .simpleFIN: return URL(string: "https://bridge.simplefin.org/simplefin/create")
        case .budget: return URL(string: BudgetServer.hostedAccountOrigin + "/cloud/account?plan=budget#workspace-title")
        }
    }
}

// The device locale can differ from the App Store account. Discard the
// previous storefront whenever the scene stops being active.
struct StorefrontPurchase<Content: View>: View {
    let destination: WebPurchaseDestination
    let content: (URL?) -> Content
    @Environment(\.scenePhase) private var phase
    @State private var storefront: String?

    init(_ destination: WebPurchaseDestination, @ViewBuilder content: @escaping (URL?) -> Content) {
        self.destination = destination
        self.content = content
    }

    var body: some View {
        VStack(spacing: 0) {
            content(phase == .active ? destination.url(storefront: storefront) : nil)
        }
        .task(id: phase) {
            storefront = nil
            guard phase == .active else { return }
            #if BUDGET_UI_TESTS
                storefront = ProcessInfo.processInfo.environment["TEST_STOREFRONT"]
            #else
                let current = await Storefront.current
                guard !Task.isCancelled else { return }
                storefront = current?.countryCode
                for await update in Storefront.updates {
                    guard !Task.isCancelled else { return }
                    storefront = update.countryCode
                }
            #endif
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

struct TrialReminder: View {
    @Environment(BudgetStore.self) private var store
    @State private var deadline: Int?
    @State private var checked: String?

    static func upcomingDeadline(_ status: JSON, now: Int) -> Int? {
        let end = status["trialUntil"].int
        guard status["provider"].string.isEmpty, status["canBuy"].bool,
            ["budget", "bundle"].contains(status["trialPlan"].string),
            end > now, end <= now + 3 * 86400 else { return nil }
        return end
    }

    var body: some View {
        let key = "\(store.scope)-\(store.today)-\(store.purchases.revision)"
        VStack {
            if let deadline, checked == key {
                NavigationLink {
                    PhooeyAccount()
                } label: {
                    HStack {
                        Text("Your free trial ends " + planDate(.int(deadline)) + ".")
                            .foregroundStyle(Color.budgetInk)
                        Spacer()
                        Text("View plan")
                    }
                    .font(.subheadline).frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("trialReminder")
            }
        }
        .task(id: key) {
            guard checked != key, store.online, let status = try? await store.plan(),
                !Task.isCancelled else { return }
            deadline = Self.upcomingDeadline(status, now: Int(Date.now.timeIntervalSince1970))
            checked = key
        }
    }
}

struct PhooeyAccount: View {
    var landing = false
    var subscriptionOnly = false
    @Environment(BudgetStore.self) private var store
    @State private var status: JSON = .null
    @State private var offer: BudgetOffer?
    @State private var checkedPurchases = false
    @State private var reviewPrice: String?
    @State private var manage = false
    @State private var working = false
    @State private var message: String?
    @State private var security = false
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

    private var busy: Bool { working || store.purchases.checking }
    private var billingEnabled: Bool {
        let flag = status["storeKitEnabled"].isNull ? status["billingEnabled"] : status["storeKitEnabled"]
        return flag != false && !status["sponsored"].bool
    }
    private var issue: String? { billingEnabled ? store.purchases.issue : nil }

    var body: some View {
        GeometryReader { viewport in
            ScrollView {
                VStack(spacing: 20) {
                    if landing {
                        Spacer(minLength: 44)
                        HStack(spacing: 8) {
                            Image("PhooeyMark").resizable().scaledToFit().frame(maxWidth: 144)
                            Text("budget").font(.system(.largeTitle, design: .rounded, weight: .bold))
                                .foregroundStyle(.tint)
                        }
                        .dynamicTypeSize(...DynamicTypeSize.xLarge)
                        .accessibilityElement(children: .ignore).accessibilityLabel("Phooey Budget")
                        .accessibilityAddTraits(.isHeader)
                        .padding(.bottom, 4)
                    }
                    content
                    if landing { Spacer(minLength: 0) }
                    footer
                }
                .padding(.vertical, landing ? 8 : 16)
                .frame(maxWidth: 460, minHeight: landing ? viewport.size.height : nil)
                .padding(.horizontal, 24)
                .frame(maxWidth: .infinity)
                .overlay(alignment: .topLeading) {
                    if landing { header.padding(.leading, 16).padding(.top, 8) }
                }
            }
        }
        .background(Color.budgetCanvas.ignoresSafeArea())
        .navigationTitle(landing ? "" : (subscriptionOnly ? "Subscription" : "Phooey Account"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(landing ? .hidden : .automatic, for: .navigationBar)
        .task { run(restore: store.takeRestoreRequest()) {} }
        .onChange(of: store.purchases.revision) { if !working { refresh() } }
        .onChange(of: phase) {
            if phase == .active && !busy && !security && !manage { refresh() }
        }
        .manageSubscriptionsSheet(isPresented: $manage)
        .onChange(of: manage) {
            if !manage {
                run { _ = try await store.purchases.recover(store) }
            }
        }
        .sheet(isPresented: $security, onDismiss: { refresh() }) {
            if store.supportsDeviceMethods { DeviceSecurity() }
            else { AccountSecurity() }
        }
        .alert(
            "Subscribe to Budget?",
            isPresented: Binding(get: { reviewPrice != nil }, set: { if !$0 { reviewPrice = nil } }),
            presenting: reviewPrice
        ) { price in
            Button("Subscribe") {
                guard canCheckout, let product = offer?.product, product.displayPrice == price else { return }
                purchase(product)
            }
            Button(trial ? "Continue Trial" : "Cancel", role: .cancel) {}
        } message: { price in
            Text(purchaseExplanation(price))
        }
    }
    private func purchaseExplanation(_ price: String) -> String {
        let intro =
            "Your annual subscription starts today at " + price
            + ". It renews each year until canceled."
        guard trial else { return intro }
        let date = planDate(status["trialUntil"])
        return intro + " Your trial ends " + date + ". Other trial products stay available until then."
    }

    @ViewBuilder private var content: some View {
        if status.isNull && busy {
            ProgressView("Checking your plan…")
        }
        if let issue {
            notice(issue, title: "Check purchase") { retry() }
        } else if let message {
            notice(message, title: "Refresh") { refresh() }
        }
        if status["sponsored"].bool {
            Text("Your plan owner manages billing.").budgetSurface()
            if status["canManageProfile"] == false && status["canClose"].bool {
                Button("Delete Budget Sign-In", role: .destructive) {
                    security = true
                }
                .frame(minHeight: 44)
            }
        } else if !status.isNull {
            access
            if status["eligible"].bool || (provider.isEmpty && !trial && status["canBuy"].bool) {
                serviceDescription
            }
            if status["eligible"].bool {
                trialButton
            } else if !billingEnabled && provider.isEmpty && !trial {
                VStack(spacing: 8) {
                    Text("No active subscription").font(.headline)
                    Text(landing
                         ? "Sign in with an account that has access."
                         : "You don’t have a personal plan on this account.")
                        .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    if landing {
                        Button("Switch Account") { Task { await store.signOut() } }
                            .frame(minHeight: 44)
                    }
                }.multilineTextAlignment(.center)
            }
            if canOffer && (offer != nil || working) { budgetOffer }
        }
    }

    private var header: some View {
        HStack {
            Menu {
                if status["canManageProfile"] != false { profile }
                Button("Refresh", systemImage: "arrow.clockwise") {
                    run { await store.refresh() }
                }
                Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right") {
                    Task { await store.signOut() }
                }
            } label: {
                Image(systemName: "person.crop.circle").font(.title2).frame(width: 44, height: 44)
                    .accessibilityLabel("Account")
            }
            if busy && !status.isNull { ProgressView().controlSize(.small) }
        }
    }

    private var profile: some View {
        Button("Profile and Security", systemImage: "person.crop.circle") {
            security = true
        }
    }

    private func notice(_ text: String, title: String, action: @escaping () -> Void) -> some View {
        VStack(spacing: 12) {
            Text(text).multilineTextAlignment(.center)
            Button(title, action: action).buttonStyle(.bordered).disabled(busy)
        }.frame(maxWidth: .infinity).budgetSurface()
    }

    private var serviceDescription: some View {
        Text("Set spending limits and track expenses in one shared household budget.")
            .font(.body).foregroundStyle(Color.budgetMuted)
            .multilineTextAlignment(.center)
            .frame(maxWidth: 335)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.bottom, 4)
    }

    private var trialButton: some View {
        VStack(spacing: 9) {
            Button {
                run {
                    _ = try await store.plan(["action": "start"])
                    await store.refresh()
                }
            } label: {
                Text("Try free for 30 days").foregroundStyle(.white)
                    .font(.headline).frame(maxWidth: .infinity, minHeight: 26)
            }
            .buttonStyle(.borderedProminent).controlSize(.large).tint(Color.budgetAction)
            .disabled(busy).accessibilityHint("Creates your household and starts your free trial")
            Text("Includes Budget, Finance and Invoicer. No card required. No auto-renewal.")
                .font(.footnote).foregroundStyle(Color.budgetMuted).multilineTextAlignment(.center)
        }
    }

    @ViewBuilder private var access: some View {
        if !provider.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                Text(current.isEmpty ? provider : current).font(.title2.bold()).accessibilityIdentifier("subscription.plan")
                if current == "Bundle" {
                    Text("Budget, Finance and Invoicer").font(.subheadline).foregroundStyle(Color.budgetMuted)
                }
                LabeledContent("Billing", value: provider)
                if status["end"].int > 0 {
                    LabeledContent(
                        status["legacyTrial"].bool ? "Trial ends" : status["renew"].bool ? "Renews" : "Ends",
                        value: planDate(status["end"]))
                }
                if provider == "Apple" { Button("Manage Subscription") { manage = true } }
                if provider == "Stripe" {
                    Link(destination: URL(string: BudgetServer.hostedAccountOrigin + "/cloud/account#workspace-title")!) {
                        Label("Manage plan on Stripe", systemImage: "arrow.up.right.square")
                            .frame(maxWidth: .infinity, minHeight: 30)
                    }
                    .buttonStyle(.bordered).accessibilityIdentifier("subscription.manageWeb")
                }
                if current == "Finance" {
                    Text("Upgrade through your billing provider to add Budget.")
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

    private var canOffer: Bool { billingEnabled && status["canBuy"].bool && issue == nil }

    private var canCheckout: Bool { canOffer && checkedPurchases && !busy && offer != nil }

    static func webOfferPrice(status: JSON, applePrice: Decimal, currency: String) -> Int? {
        let usd = status["webBudgetPriceUSD"].int
        guard status["canBuy"].bool, !status["sponsored"].bool, status["provider"].string.isEmpty,
            currency == "USD", usd > 0, Decimal(usd) < applePrice else { return nil }
        return usd
    }

    private var webPrice: Int? {
        guard message == nil, let offer else { return nil }
        return Self.webOfferPrice(status: status, applePrice: offer.price, currency: offer.currency)
    }

    private var budgetOffer: some View {
        VStack(spacing: 12) {
            if status["eligible"].bool {
                HStack(spacing: 12) {
                    if !type.isAccessibilitySize { Rectangle().frame(height: 1).opacity(0.24) }
                    Text("Or subscribe today")
                        .font(.subheadline.weight(.semibold))
                        .multilineTextAlignment(.center)
                        .layoutPriority(1)
                        .accessibilityAddTraits(.isHeader)
                    if !type.isAccessibilitySize { Rectangle().frame(height: 1).opacity(0.24) }
                }
                .foregroundStyle(Color.budgetMuted)
            }
            AnnualPlanButton(price: offer?.displayPrice) { reviewPrice = offer?.displayPrice }
                .padding(.horizontal, 18)
                .background(Color.budgetCard, in: RoundedRectangle(cornerRadius: 16))
            Group {
                if offer == nil {
                    Text("Loading price…")
                } else if !checkedPurchases && working {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.mini)
                        Text("Checking purchases…")
                    }
                } else {
                    Text("Apple bills you today. Renews yearly until canceled.")
                }
            }
            .multilineTextAlignment(.center).font(.footnote).foregroundStyle(Color.budgetMuted)
            if let webPrice {
                StorefrontPurchase(.budget) { url in
                    if let url {
                        Link(destination: url) {
                            Label("Subscribe on the web · $\(webPrice)/year", systemImage: "arrow.up.right.square")
                                .font(.subheadline.weight(.semibold))
                                .frame(minHeight: 44)
                        }
                        .accessibilityIdentifier("budgetWebSubscription")
                        Text("Sign in to the same Phooey account to pay with Stripe.")
                            .font(.footnote).foregroundStyle(Color.budgetMuted)
                            .multilineTextAlignment(.center)
                    }
                }
            }
        }
        .padding(.top, 4)
        .disabled(!canCheckout)
    }

    private var footer: some View {
        VStack {
            if !landing && !subscriptionOnly && status["canManageProfile"] != false { profile.frame(minHeight: 44) }
            let row = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 20))
            row {
                if billingEnabled && !status.isNull {
                    Button {
                        run(restore: true) {}
                    } label: {
                        Text("Restore Purchases").frame(minHeight: 44).contentShape(Rectangle())
                    }.disabled(busy)
                }
                Link("Terms", destination: URL(string: "https://legal.phooey.foo/terms/")!)
                    .frame(minWidth: 44, minHeight: 44).accessibilityLabel("Terms of Use")
                Link("Privacy", destination: URL(string: "https://legal.phooey.foo/privacy/")!)
                    .frame(minWidth: 44, minHeight: 44).accessibilityLabel("Privacy Policy")
            }
            .font(.footnote).tint(Color.budgetMuted)
        }
    }
    @Environment(\.dynamicTypeSize) private var type

    private func loadOffer(_ purchases: BudgetPurchases, enabled: Bool) async {
        guard enabled else { return }
        #if BUDGET_UI_TESTS
            let storefront = ProcessInfo.processInfo.environment["TEST_STOREFRONT"] ?? "test"
        #else
            guard AppStore.canMakePayments else { offer = nil; return }
            let storefront = await Storefront.current?.id
        #endif
        let price = await purchases.offers.load(storefront: storefront)
        guard !Task.isCancelled, store.purchases === purchases else { return }
        offer = price
    }

    private func refresh() { run {} }
    private func run(restore: Bool = false, _ action: @escaping @MainActor () async throws -> Void) {
        guard !working else { return }
        working = true
        message = nil
        let purchases = store.purchases
        Task {
            defer { working = false }
            do {
                try await action()
                guard store.purchases === purchases else { return }
                status = try await store.plan()
                guard store.purchases === purchases else { return }
                if !billingEnabled {
                    if restore {
                        message = "App Store subscriptions aren’t available for this account."
                    }
                    return
                }
                // Show the price as soon as StoreKit responds. working gates both
                // checkout paths until recovery and any plan refresh also finish.
                let eligible = canOffer
                if !eligible { offer = nil }
                async let pricing: Void = loadOffer(purchases, enabled: eligible)
                if restore || (!checkedPurchases && eligible) {
                    checkedPurchases = false
                    #if !BUDGET_UI_TESTS
                        if restore { try await AppStore.sync() }
                    #endif
                    guard store.purchases === purchases else { return }
                    if try await purchases.recover(store, restore: restore) {
                        guard store.purchases === purchases else { return }
                        status = try await store.plan()
                    } else if restore {
                        message = "No active App Store subscription was found."
                    }
                    checkedPurchases = true
                }
                await pricing
                guard store.purchases === purchases else { return }
                if canOffer {
                    if !eligible { await loadOffer(purchases, enabled: true) }
                    if offer == nil && message == nil {
                        message = "The App Store couldn’t load Budget. Refresh to try again."
                    }
                }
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

    private func purchase(_ product: Product) {
        run {
            let purchases = store.purchases
            let result = try await store.plan(["action": "prepare", "product": .string(product.id)])
            guard let token = UUID(uuidString: result["token"].string) else {
                throw BudgetFailure("Refresh your account.")
            }
            switch try await product.purchase(options: [.appAccountToken(token)]) {
            case .success(let item):
                do { try await purchases.submit(item, to: store) }
                catch let failure as ServiceError where failure.isOtherPurchaseOwner {
                    message = "Apple returned a purchase that couldn’t be applied. Use Restore Purchases to check it before buying again."
                }
            case .pending: message = "Waiting for approval. Your current access is unchanged."
            case .userCancelled:
                if store.purchases === purchases { _ = try await store.plan(["action": "cancel"]) }
            @unknown default: message = "Check your subscription status."
            }
        }
    }
}
