import SwiftUI
#if !BUDGET_UI_TESTS
    import GoogleSignIn
#endif

@main
struct PhooeyBudgetApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var pushDelegate
    #if BUDGET_UI_TESTS
        @State private var appLock = AuthenticationFixture.makeLock()
        @State private var store = AuthenticationFixture.makeStore()
    #else
        @State private var appLock = AppLock()
        @State private var store = BudgetStore(widgets: WidgetPublisher.live())
    #endif
    @Environment(\.scenePhase) private var phase
    @AppStorage("budgetAppearance") private var appearance = "system"
    var body: some Scene {
        WindowGroup {
            BudgetRoot().environment(store).environment(appLock)
                .background(LockShield(lock: appLock, covered: appLock.locked || (appLock.enabled && phase != .active)))
                .onChange(of: phase, initial: true) {
                    if phase == .background { appLock.background() }
                    if phase == .active { appLock.activate() }
                }
                .preferredColorScheme(appearance == "system" ? nil : appearance == "dark" ? .dark : .light)
        }
    }
}

private struct BudgetRoot: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var widgetRoute: WidgetRoute?

    var body: some View {
        Group {
            if !store.restored {
                ProgressView()
            } else if !store.signedIn {
                NavigationStack {
                    Welcome()
                }
            } else if store.openingTrial {
                ProgressView("Opening Budget…")
            } else if store.data.isNull || store.waitingForRenewal {
                NavigationStack {
                    Group {
                        if store.server.isHosted && store.online && !store.waitingForRenewal
                            && !store.session["userId"].string.isEmpty && store.session["households"].array.isEmpty {
                            PhooeyAccount(landing: true)
                                .id(store.session["userId"].string)
                        } else if store.busy {
                            ProgressView("Opening Budget…").foregroundStyle(Color.budgetMuted)
                        } else if !store.online || store.waitingForRenewal {
                            ContentUnavailableView {
                                Label("Can’t Reach Budget", systemImage: "wifi.slash")
                            } description: {
                                Text("Connect to load this household on this device.")
                            } actions: {
                                Button("Try Again") { Task { await store.refresh() } }
                                    .buttonStyle(.borderedProminent).controlSize(.large)
                                Button("Sign Out") { Task { await store.signOut() } }
                                    .buttonStyle(.bordered).controlSize(.large)
                            }
                        } else {
                            ContentUnavailableView {
                                Label("Couldn’t Open Budget", systemImage: "arrow.clockwise")
                            } description: {
                                if store.session["ownUnavailable"].bool {
                                    Text("Check your plan and try again.")
                                }
                            } actions: {
                                Button("Refresh") { Task { await store.refresh() } }
                                Button("Sign Out") { Task { await store.signOut() } }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.budgetCanvas)
                }
            } else {
                MainTabs(widgetRoute: $widgetRoute).id(store.scope)
            }
        }
        .overlay {
            if phase != .active && store.authenticated {
                ZStack {
                    Color(uiColor: .systemBackground).ignoresSafeArea()
                    Image(systemName: "lock.fill").font(.largeTitle).foregroundStyle(Color("SupportingText"))
                }
            }
        }
        .task {
            await store.start()
            if !store.authenticated { widgetRoute = nil }
        }
        .onChange(of: store.authenticated) { if !store.authenticated { widgetRoute = nil } }
        .task(id: store.session["userId"].string) {
            #if !BUDGET_UI_TESTS
                if !store.session["userId"].string.isEmpty { await store.purchases.listen(store) }
            #endif
        }
        .task(id: "\(phase == .active)-\(store.scope)-\(store.online)") {
            if phase == .active && store.online { await BudgetPush.shared.resume(store) }
        }
        .task(id: phase) {
            guard phase == .active else { return }
            store.checkExpiry()
            store.updateWidgets()
            while !Task.isCancelled {
                if store.authenticated { await store.refresh() }
                do { try await Task.sleep(for: .seconds(45)) } catch { break }
            }
        }
        .onOpenURL { url in
            #if !BUDGET_UI_TESTS
                if GIDSignIn.sharedInstance.handle(url) { return }
            #endif
            if let route = WidgetRoute(url: url) {
                store.checkExpiry()
                if store.authenticated || !store.restored { widgetRoute = route }
            }
        }
        .alert("Budget", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
            Button("OK") { store.error = nil }
        } message: {
            Text(store.error ?? "")
        }
    }
}

enum SectionTab: String, CaseIterable {
    case home, wallet, plan, insights
    var icon: String {
        switch self {
        case .home: "house.fill"
        case .wallet: "wallet.bifold.fill"
        case .plan: "calendar.badge.clock"
        case .insights: "chart.bar.fill"
        }
    }
}

enum BudgetDestination: Hashable {
    case transactions, accounts, budget
    var tab: SectionTab { self == .budget ? .plan : .wallet }
}

private enum AppSheet: String, Identifiable {
    case record, receipt, photo, schedule, profile, queue, bankSync, account, widgets, plan, reminders, bills, tags, prices, sharing
    var id: String { rawValue }
}

private struct MainTabs: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage("budgetPreferenceRevision") private var revision = 0
    @Binding var widgetRoute: WidgetRoute?
    @State private var tabVisits: [SectionTab: Int] = [:]
    @State private var tab = SectionTab.home
    @State private var tabBarHeight: CGFloat = 64
    @State private var registerFilter = RegisterFilter()
    @State private var sheet: AppSheet?
    @State private var walletPath: [BudgetDestination] = []
    @State private var planPath: [BudgetDestination] = []
    @Environment(\.horizontalSizeClass) private var width
    @State private var report = ReportSelection()
    @State private var showingReport = false
    @State private var lastRange: [String: JSON] = [:]
    private var sidebar: Bool { width == .regular && UIDevice.current.userInterfaceIdiom == .pad }

    var body: some View {
        let compact = preferenceValue(store, "density") == "compact" && !typeSize.isAccessibilitySize
        TabView(selection: $tab) {
            ForEach(SectionTab.allCases, id: \.self) { section in
                Tab(section.rawValue.capitalized, systemImage: section.icon, value: section) {
                    root(section)
                        .id(tabVisits[section])
                        .toolbarVisibility(sidebar ? .automatic : .hidden, for: .tabBar)
                }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .environment(\.budgetTabBarHeight, sidebar ? 0 : tabBarHeight)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !sidebar {
                HStack(spacing: 8) {
                    BudgetTabBar(selection: $tab) {
                        if tab == .wallet { walletPath.removeAll() }
                        if tab == .plan { planPath.removeAll() }
                        if tab == .insights { showingReport = false }
                    }
                    if store.canEdit { addAction }
                }
                .frame(maxWidth: 520)
                .padding(.horizontal, 20).padding(.bottom, 4)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tabBarHeight = $0 }
            }
        }
        .onChange(of: store.pendingRestore, initial: true) {
            if store.pendingRestore { sheet = .plan }
        }
        .task(id: BudgetPush.shared.link) {
            let push = BudgetPush.shared
            guard let (link, home) = await push.pendingLink(in: store, blocked: {
                sheet != nil || UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                    .contains(where: { $0.keyWindow?.rootViewController?.presentedViewController != nil })
            }) else { return }
            if home != store.household.id {
                // Changing scope replaces MainTabs. Let the new instance consume
                // this link without cancelling the in-flight household load.
                Task {
                    guard push.link == link, push.household(for: link, in: store) == home else { return }
                    await store.refresh(home)
                    if push.link == link && store.household.id != home { push.link = nil }
                }
                return
            }
            push.link = nil
            switch link.topic {
            case "transactions":
                registerFilter = RegisterFilter()
                open(.transactions)
            case "budget": open(.budget)
            case "tags": sheet = .tags
            case "prices": sheet = .prices
            case "bills": sheet = .bills
            case "household", "invitations": sheet = .sharing
            default: sheet = .reminders
            }
            store.day = store.today
            tabVisits[tab, default: 0] += 1
            Task { await store.refresh() }
        }
        .onChange(of: widgetRoute, initial: true) {
            guard let route = widgetRoute else { return }
            widgetRoute = nil
            // A deep link must never replace an editor with unsaved changes.
            guard store.authenticated, !store.data.isNull, sheet == nil,
                !UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                    .contains(where: { $0.keyWindow?.rootViewController?.presentedViewController != nil })
            else { return }
            switch route {
            case .settings: sheet = .widgets; return
            case .balances: open(.accounts)
            case .available: open(.budget)
            case .spending:
                report = ReportSelection(monthToDate: store.today)
                showingReport = true
                tab = .insights
            }
            store.day = store.today
            tabVisits[tab, default: 0] += 1
        }
        .environment(\.budgetPreferenceRevision, revision)
        .environment(\.budgetCompactRows, compact)
        .environment(\.defaultMinListRowHeight, compact ? 44 : 50)
        .sheet(item: $sheet) { item in
            switch item {
            case .plan: modal { PhooeyAccount() }
            case .account: AccountEditor()
            case .record: TransactionEditor()
            case .receipt: TransactionEditor(receiptSource: .camera)
            case .photo: TransactionEditor(receiptSource: .photo)
            case .schedule: BillEditor(store: store, bill: [:])
            case .profile: modal { HouseholdSettings() }
            case .widgets: modal { WidgetSettings() }
            case .queue: modal { PendingPurchases() }
            case .bankSync: modal { BankSyncScreen() }
            case .reminders: modal { CurrentReminders() }
            case .bills: modal { PlannedBills() }
            case .tags: modal { TagLibrary() }
            case .prices: modal { PriceBook(day: store.today) }
            case .sharing: modal { HouseholdSharing() }
            }
        }
    }

    private func open(_ destination: BudgetDestination) {
        if destination.tab == .wallet { walletPath = [destination] }
        else { planPath = [destination] }
        tab = destination.tab
    }

    private func modal<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        NavigationStack {
            content().toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { sheet = nil }
                        .buttonStyle(.borderedProminent).tint(Color.budgetAction)
                }
            }
        }
    }
    private var addAction: some View {
        let account = !store.data["accounts"].array.contains { !$0.valuedAccount && !$0["archived"].bool }
        return Menu {
            if !account {
                Button("Enter manually", systemImage: "square.and.pencil") { sheet = .record }
                    .keyboardShortcut("n")
                if ReceiptSource.cameraAvailable {
                    Button("Scan receipt", systemImage: "doc.viewfinder") { sheet = .receipt }
                }
                Button("Choose photo", systemImage: "photo.on.rectangle") { sheet = .photo }
                Divider()
                Button("Schedule payment", systemImage: "calendar.badge.plus") { sheet = .schedule }
                    .disabled(!store.planWritable)
            }
            Button("Add account", systemImage: "wallet.bifold") { sheet = .account }
                .disabled(!store.planWritable)
        } label: {
            Image(systemName: "plus").font(.system(size: 24, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: sidebar ? 44 : 60, height: sidebar ? 44 : 60)
                .background(Color.budgetAction, in: Circle())
                .shadow(color: .black.opacity(0.12), radius: 5, y: 2)
        }
        .accessibilityLabel(account ? "Add Account" : "Add Transaction")
        .disabled(store.busy || (account && !store.online))
    }

    @ViewBuilder private func root(_ section: SectionTab) -> some View {
        Group {
            switch section {
            case .home:
                NavigationStack {
                    HomeScreen(sidebar: sidebar, open: open, showTransactions: { period in
                        registerFilter = .period(period)
                        tabVisits[.wallet, default: 0] += 1
                        open(.transactions)
                    }, showQueue: { sheet = store.server.isHosted && store.online ? .bankSync : .queue }, showProfile: { sheet = .profile })
                    .toolbar {
                        if sidebar && store.canEdit {
                            ToolbarItem(placement: .primaryAction) { addAction }
                        }
                    }
                }
            case .wallet:
                NavigationStack(path: $walletPath) {
                    WalletScreen(open: { destination in
                        registerFilter = RegisterFilter()
                        open(destination)
                    })
                    .toolbar { profile }
                    .navigationDestination(for: BudgetDestination.self) { route in
                        if route == .transactions {
                            TransactionRegister(initialFilter: registerFilter)
                        } else {
                            AccountsScreen()
                        }
                    }
                }
            case .plan:
                NavigationStack(path: $planPath) {
                    PlanningScreen().toolbar { profile }
                        .navigationDestination(for: BudgetDestination.self) { _ in BudgetScreen() }
                }
            case .insights:
                NavigationStack {
                    InsightsMenu { view in
                        if report.view != view {
                            lastRange[report.view] = report.selection
                            report.selection = lastRange[view] ?? (view == "Spending" ? "month" : "last12")
                        }
                        report.view = view
                        showingReport = true
                    }
                    .toolbar { profile }
                    .navigationDestination(isPresented: $showingReport) {
                        InsightsScreen(remembering: report)
                    }
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if !store.online || !store.entries.isEmpty {
                Button {
                    sheet = .queue
                } label: {
                    HStack {
                        Label(
                            store.online ? "Sync queue" : "Offline",
                            systemImage: store.online ? "arrow.triangle.2.circlepath" : "wifi.slash")
                        Spacer()
                        if !store.entries.isEmpty {
                            Text("\(store.entries.count) waiting")
                        } else {
                            Text("Updated \(store.updated, style: .relative) ago")
                        }
                        Image(systemName: "chevron.right")
                    }.padding(.horizontal).frame(minHeight: 44).font(.subheadline.weight(.medium)).background(.bar)
                }
            }
        }
    }

    @ToolbarContentBuilder private var profile: some ToolbarContent {
        if sidebar && store.canEdit {
            ToolbarItem(placement: .primaryAction) { addAction }
        }
        if #available(iOS 26, *) {
            ToolbarItem(placement: .topBarTrailing) { ProfileButton { sheet = .profile } }
                .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarTrailing) { ProfileButton { sheet = .profile } }
        }
    }
}

struct ProfileButton: View {
    @Environment(BudgetStore.self) private var store
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            let name = store.session["name"].string
            let label = name.isEmpty ? store.data["settings"]["name"].string : name
            let initials = label.split(separator: " ").prefix(2).map { $0.prefix(1) }.joined()
            Text(initials.isEmpty ? "?" : initials.uppercased())
                .font(.subheadline.bold()).foregroundStyle(.tint)
                .frame(width: 44, height: 44)
                .background(Color.accentColor.opacity(0.12), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Household")
        .accessibilityValue(store.data["settings"]["name"].string)
        .accessibilityHint("Open account and household settings")
    }
}

private struct BudgetTabBar: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var selection: SectionTab
    var pop: () -> Void
    @Namespace private var indicator

    var body: some View {
        HStack(spacing: 0) {
            ForEach(SectionTab.allCases, id: \.self) { section in
                let selected = selection == section
                Button {
                    if selected { pop() } else { selection = section }
                } label: {
                    VStack(spacing: 2) {
                        Image(systemName: section.icon).font(.system(size: 22, weight: .medium))
                        Text(section.rawValue.capitalized).font(.caption2.weight(.semibold))
                            .lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .foregroundStyle(selected ? Color.accentColor : Color.primary)
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .background {
                        if selected {
                            Capsule().fill(Color.primary.opacity(0.09))
                                .matchedGeometryEffect(id: "selection", in: indicator)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(section.rawValue.capitalized)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(4).budgetGlass(Capsule())
        .animation(reduceMotion ? nil : .smooth(duration: 0.24), value: selection)
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isTabBar)
    }
}

extension EnvironmentValues {
    @Entry var budgetPreferenceRevision: Int = 0
    @Entry var budgetCompactRows = false
    @Entry var budgetTabBarHeight: CGFloat = 0
}

extension EdgeInsets {
    static let compactRow = EdgeInsets(top: 0, leading: 12, bottom: 0, trailing: 12)
}

struct PendingPurchases: View {
    @Environment(BudgetStore.self) var store
    @State var remove: QueuedEntry?
    var body: some View {
        List {
            Section {
                HStack(spacing: 12) {
                    LedgerSymbol(icon: store.online ? "icloud.fill" : "icloud.slash", color: .accentColor)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(store.online ? "Last sync" : "Offline").font(.headline)
                        Text(store.updated.formatted(date: .abbreviated, time: .shortened))
                            .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                }.padding(.vertical, 5)
                Button("Sync Now", systemImage: "arrow.triangle.2.circlepath") { Task { await store.refresh() } }
                    .disabled(store.busy)
            } footer: {
                Text("Pending entries count toward totals after sync.")
            }
            if store.entries.isEmpty {
                Label("Nothing Waiting", systemImage: "checkmark.circle.fill").foregroundStyle(Color.budgetPositive)
                    .listRowBackground(Color.budgetCard)
            }
            ForEach(store.entries) { item in
                Section {
                    TransactionRow(entry: item.entry)
                    if let reason = item.warning {
                        Text(reason).foregroundStyle(Color("SupportingText"))
                        if let match = store.data["transactions"].array.first(where: { $0.id == item.possibleMatch }) {
                            TransactionLink(entry: match) {
                                TransactionRow(entry: match)
                            }
                        }
                        if store.canEdit {
                            Button(item.possibleMatch == nil ? "Try Again" : "Keep Both") {
                                Task { await store.resolve(item, keep: true) }
                            }
                            .disabled(!store.online || store.busy)
                        }
                    }
                    if item.submitted == nil {
                        Button(
                            item.possibleMatch == nil ? "Discard Entry" : "Use Existing Purchase", role: .destructive
                        ) { remove = item }.disabled(store.busy)
                    }
                } header: {
                    Text(item.warning == nil ? "Waiting to sync" : "Review")
                }
            }
        }
        .budgetPanel().navigationTitle("Sync Queue")
        .confirmationDialog(
            "Remove this local entry? Your posted records won’t change.",
            isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }), titleVisibility: .visible,
            presenting: remove
        ) { item in
            Button("Remove Local Entry", role: .destructive) { Task { await store.resolve(item, keep: false) } }
        }
    }
}
