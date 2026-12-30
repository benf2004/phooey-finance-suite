import SwiftUI
#if !BUDGET_UI_TESTS
    import GoogleSignIn
#endif

@main
struct PhooeyBudgetApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var pushDelegate
    #if BUDGET_UI_TESTS
        @State private var store = AuthenticationFixture.makeStore()
    #else
        @State private var store = BudgetStore(widgets: WidgetPublisher.live())
    #endif
    @AppStorage("budgetAppearance") private var appearance = "system"
    var body: some Scene {
        WindowGroup {
            BudgetRoot().environment(store)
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

enum SectionTab: String, Hashable {
    case home, transactions, accounts, budget, insights

    func adaptingInsights(hasTab: Bool, pushed: Bool) -> (tab: SectionTab, pushed: Bool) {
        // Widening retires the compact Home destination without stealing
        // focus if the user has since switched to another tab.
        if hasTab { return (self == .home && pushed ? .insights : self, false) }
        return self == .insights ? (.home, true) : (self, pushed)
    }
}
private enum AppSheet: String, Identifiable {
    case record, profile, queue, account, widgets, plan, reminders, bills, tags, prices, sharing
    var id: String { rawValue }
}

private struct MainTabs: View {
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0
    @Binding var widgetRoute: WidgetRoute?
    @State private var widgetVisits: [SectionTab: Int] = [:]
    @State private var tab = SectionTab.home
    @State private var sheet: AppSheet?
    @State private var leaving = false
    @Environment(\.horizontalSizeClass) private var width
    @State private var showInsights = false
    @State private var report = ReportSelection()
    private var showsReportTab: Bool { width == .regular && UIDevice.current.userInterfaceIdiom == .pad }

    var body: some View {
        TabView(selection: $tab) {
            Tab("Home", systemImage: "house.fill", value: SectionTab.home) {
                stack {
                    HomeScreen(tab: $tab)
                        .toolbar {
                            ToolbarItem(placement: .topBarTrailing) {
                                Button {
                                    if showsReportTab { tab = .insights } else { showInsights = true }
                                } label: {
                                    HStack(spacing: 5) {
                                        Image(systemName: "chart.bar.fill")
                                        if !showsReportTab { Text("Insights").lineLimit(1) }
                                    }
                                    .font(.subheadline.weight(.medium))
                                }
                                .accessibilityLabel("Insights")
                                .accessibilityIdentifier("home.insights")
                            }
                        }
                        .navigationDestination(isPresented: $showInsights) {
                            InsightsScreen(remembering: report)
                        }
                }.id(widgetVisits[.home])
            }
            Tab("Transactions", systemImage: "receipt.fill", value: SectionTab.transactions) {
                stack(register: true) { TransactionRegister() }.id(widgetVisits[.transactions])
            }
            Tab("Accounts", systemImage: "wallet.bifold.fill", value: SectionTab.accounts) {
                stack { AccountsScreen() }.id(widgetVisits[.accounts])
            }
            Tab("Budget", systemImage: "list.bullet.rectangle.fill", value: SectionTab.budget) {
                stack { BudgetScreen() }.id(widgetVisits[.budget])
            }
            if showsReportTab {
                Tab("Insights", systemImage: "chart.bar.fill", value: SectionTab.insights) {
                    stack { InsightsScreen(remembering: report) }.id(widgetVisits[.insights])
                }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .onChange(of: showsReportTab) {
            let destination = tab.adaptingInsights(hasTab: showsReportTab, pushed: showInsights)
            tab = destination.tab
            showInsights = destination.pushed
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
            case "transactions": tab = .transactions
            case "budget": tab = .budget
            case "tags": sheet = .tags
            case "prices": sheet = .prices
            case "bills": sheet = .bills
            case "household", "invitations": sheet = .sharing
            default: sheet = .reminders
            }
            store.day = store.today
            widgetVisits[tab, default: 0] += 1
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
            case .balances: tab = .accounts
            case .available: tab = .budget
            case .spending:
                report = ReportSelection(monthToDate: store.today)
                tab = showsReportTab ? .insights : .home
                showInsights = !showsReportTab
            }
            store.day = store.today
            widgetVisits[tab, default: 0] += 1
        }
        .environment(\.budgetPreferenceRevision, revision)
        .environment(\.defaultMinListRowHeight, preferenceValue(store, "density") == "compact" ? 44 : 50)
        .sheet(item: $sheet) { item in
            switch item {
            case .plan: modal { PhooeyAccount() }
            case .account: AccountEditor()
            case .record: TransactionEditor()
            case .profile: modal { HouseholdSettings() }
            case .widgets: modal { WidgetSettings() }
            case .queue: modal { PendingPurchases() }
            case .reminders: modal { CurrentReminders() }
            case .bills: modal { PlannedBills() }
            case .tags: modal { TagLibrary() }
            case .prices: modal { PriceBook(day: store.today) }
            case .sharing: modal { HouseholdSharing() }
            }
        }
        .confirmationDialog(
            "Sign out and clear local data?", isPresented: $leaving, titleVisibility: .visible
        ) {
            Button("Sign Out", role: .destructive) { Task { await store.signOut() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            if leaving, store.queuedCount > 0 {
                Text("Unsynced entries in all your households will be lost.")
            }
        }
    }
    private func modal<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        NavigationStack {
            content().toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { sheet = nil } } }
        }
    }
    private var addAction: some View {
        let account = !store.data["accounts"].array.contains { !$0.valuedAccount && !$0["archived"].bool }
        return Button {
            sheet = account ? .account : .record
        } label: {
            Label(account ? "Add Account" : "Add Transaction", systemImage: "plus")
                .labelStyle(.iconOnly).font(.title3.weight(.semibold))
        }.tint(Color.budgetAction).keyboardShortcut("n").disabled(store.busy || (account && !store.online))
    }

    private func stack<Content: View>(register: Bool = false, @ViewBuilder _ content: () -> Content) -> some View {
        NavigationStack {
            content().toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Section(store.data["settings"]["name"].string) {
                            Button("Settings", systemImage: "gearshape") { sheet = .profile }
                            Button("Reminders", systemImage: "bell") { sheet = .reminders }
                            if !store.entries.isEmpty || !store.online {
                                Button("Sync Queue", systemImage: "arrow.triangle.2.circlepath") { sheet = .queue }
                            }
                        }
                        if store.session["households"].array.count > 1 {
                            Section("Switch Household") {
                                ForEach(store.session["households"].array) { home in
                                    Button(
                                        home["name"].string,
                                        systemImage: store.household.id == home.id ? "checkmark" : "house"
                                    ) {
                                        Task { await store.refresh(home.id) }
                                    }.disabled(!store.online || store.busy)
                                }
                            }
                        }
                        if !store.server.isHosted {
                            Label(store.server.base, systemImage: "server.rack")
                        }
                        Button(
                            "Sign Out",
                            systemImage: "rectangle.portrait.and.arrow.right", role: .destructive
                        ) { leaving = true }
                        .disabled(store.busy)
                    } label: {
                        if store.session["households"].array.count > 1 && (width == .regular || !register) {
                            HStack(spacing: 6) {
                                Image(systemName: "house.circle.fill").foregroundStyle(.tint)
                                Text(store.data["settings"]["name"].string)
                                    .lineLimit(1).truncationMode(.tail).frame(maxWidth: width == .regular ? 140 : 88)
                                Image(systemName: "chevron.down").font(.caption.bold())
                            }
                        } else {
                            Label("Household", systemImage: "person.crop.circle")
                        }
                    }
                    .accessibilityLabel("Household")
                    .accessibilityValue(store.data["settings"]["name"].string)
                    .accessibilityHint("Settings, sync and sign out")
                }
                if store.canEdit && !register {
                    if #available(iOS 26, *) {
                        ToolbarItem(placement: .primaryAction) {
                            addAction.buttonStyle(.glassProminent).buttonBorderShape(.circle)
                        }
                    } else {
                        ToolbarItem(placement: .primaryAction) {
                            addAction.buttonStyle(.borderedProminent).buttonBorderShape(.circle)
                        }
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
}
extension EnvironmentValues { @Entry var budgetPreferenceRevision: Int = 0 }

private struct PendingPurchases: View {
    @Environment(BudgetStore.self) var store
    @State var remove: QueuedEntry?
    var body: some View {
        List {
            Section {
                LabeledContent("Last sync", value: store.updated.formatted(date: .abbreviated, time: .shortened))
                Button("Sync Now", systemImage: "arrow.triangle.2.circlepath") { Task { await store.refresh() } }
                    .disabled(store.busy)
            } footer: {
                Text("Pending entries count toward totals after sync.")
            }
            if store.entries.isEmpty { ContentUnavailableView("Nothing Waiting", systemImage: "checkmark.circle") }
            ForEach(store.entries) { item in
                Section {
                    TransactionRow(entry: item.entry)
                    if let reason = item.warning {
                        Text(reason).foregroundStyle(Color("SupportingText"))
                        if let match = store.data["transactions"].array.first(where: { $0.id == item.possibleMatch }) {
                            NavigationLink {
                                TransactionDetail(entry: match)
                            } label: {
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
        .navigationTitle("Sync Queue")
        .confirmationDialog(
            "Remove this local entry? Your posted records won’t change.",
            isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }), titleVisibility: .visible,
            presenting: remove
        ) { item in
            Button("Remove Local Entry", role: .destructive) { Task { await store.resolve(item, keep: false) } }
        }
    }
}
