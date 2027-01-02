import SwiftUI

struct FirstAccountPrompt: View {
    @Environment(BudgetStore.self) private var store
    var offerSync = false
    let add: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "wallet.bifold.fill")
                .font(.largeTitle).foregroundStyle(.tint).accessibilityHidden(true)
            if store.canEdit {
                Text("Add your first account").font(.title2.bold())
                Text("Start with an account name and opening balance. Your balances and recent activity will appear here.")
                    .foregroundStyle(Color.budgetMuted).fixedSize(horizontal: false, vertical: true)
                if !store.online {
                    Text("Reconnect to add an account.").foregroundStyle(Color.budgetMuted)
                }
                let canSync = offerSync && store.isOwner
                Button(action: add) {
                    BudgetActionLabel(title: canSync ? "Add manually" : "Add Account", systemImage: "plus")
                        .font(.headline).frame(minHeight: 24)
                }
                .controlSize(.large).buttonStyle(.borderedProminent)
                .disabled(!store.planWritable)
                .accessibilityLabel(canSync ? "Add account manually" : "Add Account")
                .accessibilityIdentifier("account.first")
                if canSync {
                    NavigationLink {
                        BankConnections()
                    } label: {
                        Label("Sync with SimpleFIN", systemImage: "arrow.triangle.2.circlepath")
                            .frame(minHeight: 44)
                    }
                    .buttonStyle(.borderless)
                    .disabled(!store.online || store.busy)
                    .accessibilityIdentifier("home.simplefin")
                }
            } else {
                Text("No Accounts").font(.headline)
            }
        }
        .frame(maxWidth: .infinity)
        .multilineTextAlignment(.center)
        .padding(.vertical, 20)
    }
}

struct AccountsScreen: View {
    @Environment(\.budgetCompactRows) private var compact
    @Environment(BudgetStore.self) private var store
    @Environment(\.budgetPreferenceRevision) private var preferences
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage("budgetPreferenceRevision") private var revision = 0
    @State private var wide = false
    @State private var recentAccount = ""
    @State private var order = "Auto"
    @State private var ascending = true
    @State private var addAccount = false
    @State private var addTransaction = false
    @State private var balances = [String: JSON]()
    @State private var totals = [String: JSON]()
    @State private var error: String?
    private var accounts: [JSON] { store.data["accounts"].array }
    private var currencies: [String] { Set(accounts.map { $0["currency"].string }).sorted() }
    private var canChange: Bool { store.canEdit && store.online && !store.busy }
    private var matchBadge: Text? {
        let page = store.result["transferMatches"]
        let items = page["items"].array
        let count = items.filter { $0["kind"].string == "suggestion" }.count
        guard count > 0 else { return nil }
        return page["more"].bool && count == items.count ? Text("\(count)+") : Text("\(count)")
    }

    var body: some View {
        HStack(spacing: 0) {
            accountsList
            if wide && !accounts.isEmpty {
                Divider()
                recentActivity
            }
        }
        .background(Color.budgetCanvas)
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .navigationTitle("Accounts").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) { Text("Accounts").font(.title2.bold()) }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Picker("Sort accounts by", selection: $order) {
                        ForEach(["Auto", "Name", "Balance"], id: \.self) { Text($0) }
                    }
                    if order != "Auto" {
                        Picker("Direction", selection: $ascending) {
                            Text(order == "Name" ? "A to Z" : "Lowest first").tag(true)
                            Text(order == "Name" ? "Z to A" : "Highest first").tag(false)
                        }
                    }
                } label: { Label("Sort accounts", systemImage: "arrow.up.arrow.down") }
            }
        }
        .sheet(isPresented: $addTransaction) { TransactionEditor(accountID: recentAccount) }
    }

    private var recentActivity: some View {
        let records = store.data["transactions"].array.filter {
            recentAccount.isEmpty || $0["accountId"].string == recentAccount
        }.sorted { $0["date"].string > $1["date"].string }
        return List {
            Section {
                Picker(selection: $recentAccount) {
                    Text("All Accounts").tag("")
                    ForEach(accounts.filter { !$0.valuedAccount }) { Text($0["name"].string).tag($0.id) }
                } label: {
                    Text("Recent Activity").font(.title3.bold()).foregroundStyle(Color.budgetInk)
                }
                .pickerStyle(.menu)
                .frame(minHeight: 44)
            }
            .listRowBackground(Color.budgetCard)
            Section {
                if records.isEmpty {
                    ContentUnavailableView {
                        Label("No Transactions", systemImage: "list.bullet.rectangle")
                    } actions: {
                        if store.canEdit
                            && accounts.contains(where: {
                                !$0.valuedAccount && !$0["archived"].bool && (recentAccount.isEmpty || $0.id == recentAccount)
                            })
                        {
                            Button {
                                addTransaction = true
                            } label: {
                                BudgetActionLabel(title: "Add Transaction", systemImage: "plus")
                            }
                            .buttonStyle(.borderedProminent).controlSize(.large).disabled(store.busy)
                        }
                    }
                }
                ForEach(Array(records.prefix(20))) { row in
                    TransactionLink(entry: row) {
                        TransactionRow(entry: row)
                    }
                }
                .listRowInsets(compact ? .compactRow : nil)
                if !records.isEmpty {
                    NavigationLink("All Transactions") { TransactionRegister(accountID: recentAccount) }
                }
            }
            .listRowBackground(Color.budgetCard)
        }
        .listSectionSpacing(16)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.top, 6, for: .scrollContent)
        .budgetScrollClearance(24)
        .onChange(of: accounts) {
            if !recentAccount.isEmpty && store.account(recentAccount).isNull { recentAccount = "" }
        }
    }

    private var accountsList: some View {
        let hideArchived = preferenceValue(store, "archive") == "hide"
        let shown = Dictionary(grouping: accounts.filter { !$0["archived"].bool || !hideArchived }) {
            $0["currency"].string
        }
        let visibleUnits = shown.keys.sorted()
        return List {
            if accounts.isEmpty {
                FirstAccountPrompt { addAccount = true }
                    .listRowBackground(Color.budgetCard)
            }
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.budgetNegative)
                    .listRowBackground(Color.budgetCard)
            }
            if !accounts.isEmpty && shown.isEmpty {
                Section {
                    Text("All accounts are archived.")
                        .foregroundStyle(Color.budgetMuted)
                } header: {
                    balanceHeader
                }
                .listRowBackground(Color.budgetCard)
            }
            ForEach(visibleUnits, id: \.self) { unit in
                let members = shown[unit] ?? []
                let linked = members.filter { !$0["providerId"].string.isEmpty }
                let manual = members.filter { $0["providerId"].string.isEmpty }
                Section {
                    balanceSummary(totals[unit] ?? .null, unit)
                        .budgetSurface(padding: 18).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                }
                if !linked.isEmpty || unit == visibleUnits.first {
                    Section {
                        if !linked.isEmpty {
                            DisclosureGroup {
                                accountRows(linked)
                            } label: {
                                let values = linked.compactMap { balances[$0.id] }.filter { !$0.isNull }
                                HStack(spacing: 12) {
                                    Image(systemName: "building.columns.fill").font(.title2).foregroundStyle(.tint)
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text("SimpleFIN").font(.headline)
                                        Label("Linked", systemImage: "link").font(.caption2.bold())
                                            .foregroundStyle(Color.budgetPositive)
                                            .padding(.horizontal, 8).padding(.vertical, 3)
                                            .background(Color.budgetPositive.opacity(0.1), in: Capsule())
                                    }
                                    Spacer(minLength: 0)
                                    if values.count == linked.count {
                                        Text(store.money(values.reduce(0) { $0 + $1.int }, unit))
                                            .font(.subheadline.bold()).monospacedDigit().minimumScaleFactor(0.7)
                                    }
                                }
                            }
                        }
                    } header: {
                        HStack {
                            Text("Bank connections").font(.caption.bold()).textCase(.uppercase)
                            Spacer()
                            NavigationLink { BankConnections() } label: {
                                Label(linked.isEmpty ? "Connect" : "Manage", systemImage: "link")
                                    .font(.footnote.weight(.semibold)).padding(.horizontal, 12).padding(.vertical, 6)
                                    .background(Color.accentColor.opacity(0.11), in: Capsule())
                                    .frame(minHeight: 44).contentShape(Rectangle())
                            }.buttonStyle(.borderless).accessibilityLabel("Bank Connections").textCase(nil)
                        }.listRowInsets(EdgeInsets())
                    }.listRowBackground(Color.budgetCard)
                }
                Section {
                    if manual.isEmpty {
                        Text("No manual accounts yet").font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                    accountRows(manual)
                } header: {
                    balanceHeader
                }
                .listRowBackground(Color.budgetCard)
            }
            Section {
                NavigationLink {
                    TransferMatchesScreen()
                } label: {
                    Label("Transfer Matches", systemImage: "arrow.left.arrow.right")
                }
                .badge(matchBadge)
                .accessibilityHint("Review suggested transfers and linked entries.")
                .accessibilityIdentifier("accounts.transferMatches")
                NavigationLink {
                    MatchReview()
                } label: {
                    Label("Pending & Duplicates", systemImage: "rectangle.on.rectangle")
                }
                .badge(store.data["transactions"].array.filter { $0["pending"].bool && $0["transferId"].isNull }.count)
            }
            .listRowBackground(Color.budgetCard)
            Section {
                if accounts.contains(where: { $0["archived"].bool }) {
                    Toggle("Show Archived", isOn: Binding(
                        get: { !hideArchived },
                        set: { show in
                            UserDefaults.standard.set(show ? "" : "hide", forKey: preferenceKey(store, "archive"))
                            revision &+= 1
                        }))
                }
                NavigationLink {
                    OrganizeScreen()
                } label: {
                    Label("Organize", systemImage: "square.grid.2x2")
                }
                NavigationLink {
                    FileCenter()
                } label: {
                    Label("Import & Export", systemImage: "square.and.arrow.up")
                }
            }
            .listRowBackground(Color.budgetCard)
        }
        .listSectionSpacing(16)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .budgetScrollClearance(24)
        .refreshable { await store.refresh() }
        .sheet(isPresented: $addAccount) { AccountEditor() }
        .task(id: [store.household.id, String(store.data["revision"].int), store.today, String(preferences)]) {
            refreshBalances()
        }
    }

    private func accountRows(_ members: [JSON]) -> some View {
        let ordered = members.sorted { a, b in
            switch order {
            case "Balance":
                let lhs = balances[a.id] ?? .null, rhs = balances[b.id] ?? .null
                if lhs.isNull || rhs.isNull { return rhs.isNull && !lhs.isNull }
                return ascending ? lhs.int < rhs.int : lhs.int > rhs.int
            case "Name":
                return a["name"].string.localizedStandardCompare(b["name"].string) ==
                    (ascending ? .orderedAscending : .orderedDescending)
            default: return a["groupId"].string < b["groupId"].string
            }
        }
        return ForEach(ordered) { account in
            NavigationLink {
                AccountDetails(id: account.id, balance: balances[account.id] ?? .null)
            } label: {
                AccountLine(account: account, balance: balances[account.id] ?? .null)
            }
            .listRowInsets(compact ? .compactRow : nil)
        }
    }

    private var balanceHeader: some View {
        HStack {
            Text("Manual accounts").font(.caption.bold()).textCase(.uppercase)
            Spacer(minLength: 4)
            if store.canEdit {
                Button { addAccount = true } label: {
                    Label("Create", systemImage: "plus")
                        .font(.footnote.weight(.semibold)).padding(.horizontal, 12).padding(.vertical, 6)
                        .background(Color.accentColor.opacity(0.11), in: Capsule())
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("Add Account").textCase(nil)
                .buttonStyle(.borderless).disabled(!canChange)
            }
        }.listRowInsets(EdgeInsets())
    }

    private func balanceSummary(_ total: JSON, _ unit: String) -> some View {
        let cash = total["cash"]
        let netWorth = total["netWorth"]
        let worth = netWorth.isNull ? "Unavailable" : store.money(netWorth.int, unit)
        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text("CASH BALANCE")
                    Spacer(minLength: 8)
                    Text(unit)
                }
                .font(.caption.weight(.semibold)).tracking(0.6).foregroundStyle(Color.budgetMuted)
                Text(cash.isNull ? "Unavailable" : store.money(cash.int, unit))
                    .font(.title.bold())
                    .monospacedDigit().minimumScaleFactor(0.7).allowsTightening(true).lineLimit(2)
                    .foregroundStyle(cash.int < 0 ? Color.budgetNegative : Color.budgetInk)
            }
            .accessibilityElement(children: .combine)
            LabeledContent {
                Text(worth)
                    .font(.headline).monospacedDigit()
                    .minimumScaleFactor(0.85).allowsTightening(true)
                    .fixedSize(horizontal: false, vertical: true)
                    .foregroundStyle(netWorth.int < 0 ? Color.budgetNegative : Color.budgetInk)
            } label: {
                Text("Net worth").foregroundStyle(Color.budgetMuted)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .redacted(reason: total.isNull && error == nil ? .placeholder : [])
    }

    private func refreshBalances() {
        balances = [:]
        totals = [:]
        error = nil
        let posted = store.data["transactions"].array.filter { !$0["pending"].bool }
        do {
            for unit in currencies {
                let members = accounts.filter { $0["currency"].string == unit }
                let value = try store.evaluate(
                    "balancesAt", [store.data, .array(members), .array(posted), .string(store.today), .string(unit)])
                totals[unit] = value
                for row in value["balances"].array { balances[row["accountId"].string] = row["balance"] }
            }
        } catch { self.error = error.localizedDescription }
    }
}

private struct AccountLine: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.budgetPreferenceRevision) private var preferences
    @Environment(\.budgetCompactRows) private var compactRows
    private var compact: Bool { compactRows && !isDetail }
    let account: JSON
    let balance: JSON
    var isDetail = false

    private var kind: String { account["kind"].string }
    private var unit: String { account["currency"].string }
    private var amount: String { balance.isNull ? "—" : store.money(balance.int, unit) }
    private var detail: String {
        [
            account["archived"].bool ? "Archived" : "", account["groupId"].string,
            account["providerId"].string.isEmpty ? "" : "Connected",
            Ledger.kinds[kind] ?? kind, account["excluded"].bool ? "Excluded" : "",
        ]
        .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        let _ = preferences
        let stacked = typeSize >= .xxLarge || amount.count > 15
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
        HStack(spacing: compact ? 7 : 12) {
            if !typeSize.isAccessibilitySize {
                LedgerSymbol(
                    icon: Ledger.accountSymbols[kind] ?? "wallet.bifold", color: .accentColor,
                    initials: account["logo"].string, compact: compact)
            }
            VStack(alignment: .leading, spacing: compact ? 1 : 3) {
                if isDetail {
                    balanceText
                } else {
                    layout {
                        Text(account["name"].string)
                            .font(compact ? .subheadline.weight(.medium) : .body.weight(.medium)).foregroundStyle(Color.budgetInk)
                            .allowsTightening(true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        balanceText.layoutPriority(1)
                    }
                }
                Text(detail).font(compact ? .caption : .subheadline).foregroundStyle(Color.budgetMuted)
                if account["includeCredit"].bool && !account["creditLimit"].isNull && !balance.isNull {
                    Text("\(store.money(account["creditLimit"].int + balance.int, unit)) credit available")
                        .font(.footnote).foregroundStyle(Color.budgetMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(minHeight: 44)
        .padding(.vertical, compact ? 0 : 2)
        .accessibilityElement(children: .combine)
    }

    private var balanceText: some View {
        Text(amount)
            .font(isDetail ? .title.bold() : (compact ? Font.subheadline : .callout).weight(.semibold)).monospacedDigit()
            .foregroundStyle(balance.int < 0 ? Color.budgetNegative : Color.budgetInk)
            .minimumScaleFactor(0.75)
            .accessibilityLabel(balance.isNull ? "Balance unavailable" : "Balance, \(amount)")
    }
}

private struct AccountDetails: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String
    let balance: JSON
    @State private var editing = false
    @State private var reconciling = false
    @State private var deleting = false
    @State private var adding = false
    @State private var impact: JSON = .null
    private var account: JSON { store.account(id) }
    var body: some View {
        List {
            Section {
                AccountLine(account: account, balance: balance, isDetail: true)
                if !account["creditLimit"].isNull {
                    LabeledContent(
                        "Credit limit", value: store.money(account["creditLimit"].int, account["currency"].string))
                }
                if account["providerId"].string.isEmpty {
                    LabeledContent(
                        account.valuedAccount ? "Starting value" : "Opening balance", value: store.money(account["balance"].int, account["currency"].string))
                    LabeledContent(account.valuedAccount ? "As of" : "Opening date", value: dayLabel(account["date"].string))
                } else {
                    LabeledContent("Bank balance as of", value: dayLabel(account["date"].string))
                }
            }
            .listRowBackground(Color.budgetCard)
            Section {
                if !account.valuedAccount {
                    NavigationLink {
                        TransactionRegister(accountID: id)
                    } label: {
                        Label("Transactions", systemImage: "list.bullet")
                    }
                }
                if !account["archived"].bool && store.canEdit {
                    if !account.valuedAccount {
                        Button {
                            adding = true
                        } label: {
                            Label("Add Transaction", systemImage: "plus.circle")
                        }
                    }
                    if account["providerId"].string.isEmpty {
                        Button {
                            reconciling = true
                        } label: {
                            Label(account.valuedAccount ? "Update Value" : "Reconcile", systemImage: "checkmark.seal")
                        }.disabled(!store.online)
                    }
                }
            }
            .listRowBackground(Color.budgetCard)
            let history = store.data["observations"].array.filter { $0["accountId"].string == id }.sorted {
                $0["date"].string > $1["date"].string
            }
            if !history.isEmpty {
                Section(account.valuedAccount ? "Value history" : "Statement balances") {
                    ForEach(history, id: \.self) { row in
                        LabeledContent(
                            dayLabel(row["date"].string),
                            value: store.money(row["balance"].int, account["currency"].string))
                    }
                }
                .listRowBackground(Color.budgetCard)
            }
            if store.canEdit {
                Section {
                    Button("Edit Account") { editing = true }
                    if store.isOwner {
                        Button("Delete Account", role: .destructive) {
                            do {
                                impact = try store.evaluate("accountImpact", [store.data, .string(id)])
                                deleting = true
                            } catch { store.error = error.localizedDescription }
                        }
                    }
                }
                .listRowBackground(Color.budgetCard)
                .disabled(!store.online)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .budgetScrollClearance(24)
        .navigationTitle(account["name"].string)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $editing) { AccountEditor(account: account) }
        .sheet(isPresented: $reconciling) { ReconcileAccount(account: account) }
        .sheet(isPresented: $adding) { TransactionEditor(accountID: id) }
        .sheet(isPresented: $deleting, onDismiss: { if store.account(id).id.isEmpty { dismiss() } }) {
            DeleteAccount(account: account, impact: impact)
        }
    }
}

struct AccountEditor: View {
    @Environment(BudgetStore.self) private var store
    var account: JSON? = nil
    @State private var item: JSON = [:]
    @State private var showAppearance = false
    @State private var opening = ""
    @State private var limit = ""
    @State private var category = "sedan"
    @State private var pattern = "average"
    @State private var rate = 15.0
    @State private var floor = 10.0
    private var vehicle: Bool { item["kind"].string == "vehicle" }
    private var bank: Bool { !(account?["providerId"].string ?? "").isEmpty }
    var body: some View {
        LedgerForm(
            title: account == nil ? "Add Account" : "Edit Account", disabled: item["name"].string.ledgerTrim.isEmpty,
            keyboardDone: true,
            draft: item.id.isEmpty ? nil : [item, .strings(opening, limit, category, pattern, String(rate), String(floor))],
            action: save
        ) {
            Section {
                LedgerField("Account name", $item.ledgerString("name"), hint: "Required")
                Picker("Type", selection: $item.ledgerString("kind")) {
                    if let account, account.valuedAccount {
                        Text(Ledger.kinds[account["kind"].string] ?? "").tag(account["kind"].string)
                    } else {
                        ForEach(Ledger.accountGroups, id: \.0) { group in
                            if account == nil || group.0 != "Things you own" {
                                Section(group.0) {
                                    ForEach(group.1, id: \.self) { key in
                                        Text(Ledger.kinds[key] ?? key).tag(key)
                                    }
                                }
                            }
                        }
                        if account?["kind"].string == "asset" { Text("Other asset").tag("asset") }
                    }
                }
                LedgerChooser(
                    title: "Currency", selection: $item.ledgerString("currency"), choices: Ledger.currencies,
                    allowEmpty: false
                )
                .disabled(account != nil)
            }
            if bank {
                Label("Bank balance synced", systemImage: "building.columns")
                    .foregroundStyle(Color.budgetMuted)
            } else {
                Section {
                    LedgerField(vehicle ? "Purchase price" : item.valuedAccount ? "Starting value" : "Opening balance", $opening, hint: "0", keyboard: .numbersAndPunctuation)
                    DatePicker(
                        vehicle ? "Purchase date" : item.valuedAccount ? "As of" : "Opening date", selection: $item.ledgerDate("date", fallback: store.today),
                        displayedComponents: .date)
                } footer: {
                    if item.valuedAccount {
                        Text("Update the value by date. Transactions and transfers are unavailable.")
                    } else if !item.budgetAccount {
                        Text("Transactions appear in reports, outside your budget.")
                    } else {
                        Text("Use the balance before transactions on the opening date. Use a minus sign for debt.")
                    }
                }.disabled(account?.valuedAccount == true)
            }
            if vehicle {
                Section("Depreciation") {
                    Picker("Vehicle class", selection: $category) {
                        Text("Sedan").tag("sedan")
                        Text("SUV").tag("suv")
                        Text("Truck").tag("truck")
                        Text("Luxury").tag("luxury")
                        Text("Electric vehicle").tag("ev")
                        Text("Motorcycle").tag("motorcycle")
                        Text("Other").tag("other")
                    }
                    Picker("Pattern", selection: $pattern) {
                        Text("Class default").tag("average")
                        Text("Slow").tag("slow")
                        Text("Fast").tag("fast")
                        Text("Custom rate").tag("custom")
                    }
                    if pattern == "custom" {
                        Stepper("Annual loss · \(rate.formatted())%", value: $rate, in: 0...100, step: 0.5)
                    }
                    Stepper("Minimum retained · \(floor.formatted())%", value: $floor, in: 0...100)
                }
            }
            if item.creditAccount {
                Section {
                    LedgerField("Credit limit", $limit, keyboard: .decimalPad)
                    Toggle("Show Available Credit", isOn: $item.ledgerBool("includeCredit"))
                }
            }
            Section {
                DisclosureGroup("Group & Initials", isExpanded: $showAppearance) {
                    LedgerField("Group", $item.ledgerString("groupId"), hint: "Home / Checking")
                    LedgerField("Initials", $item.ledgerString("logo"))
                }
                Toggle("Exclude from Budget and Reports", isOn: $item.ledgerBool("excluded"))
                if account != nil { Toggle("Archive Account", isOn: $item.ledgerBool("archived")) }
            }
        }
        .onAppear {
            guard item.id.isEmpty else { return }
            item =
                account ?? [
                    "id": .string(newID()), "currency": .string(store.currency), "kind": "checking",
                    "date": .string(store.today),
                ]
            showAppearance = !item["groupId"].string.isEmpty || !item["logo"].string.isEmpty
            let unit = item["currency"].string
            if vehicle {
                let settings = item["vehicle"]
                category = settings["category"].string
                pattern = settings["pattern"].string
                rate = settings["rate"].double
                floor = settings["floor"].double
            }
            opening = moneyText(item["balance"].int, unit)
            if !item["creditLimit"].isNull { limit = moneyText(item["creditLimit"].int, unit) }
        }
    }
    private func save() async throws {
        var value = item
        let currency = item["currency"].string
        if item["archived"].bool && !(account?["archived"].bool ?? false)
            && store.data["bills"].array.contains(where: {
                ($0["accountId"].string == item.id || $0["toAccountId"].string == item.id)
                    && (!$0["repeat"].isNull || $0["due"].string >= store.today)
            })
        {
            throw BudgetFailure("Move upcoming payments to another account first.")
        }
        value["precision"] = try store.evaluate("currencyDigits", [.string(currency)])
        if !bank { value["balance"] = .int(try Ledger.amount(opening, currency: currency, signed: true)) }
        if item.valuedAccount && item["date"].string > store.today {
            throw BudgetFailure("Choose today or an earlier date.")
        }
        if vehicle {
            value["vehicle"] = ["category": .string(category), "pattern": .string(pattern),
                                 "rate": .double(rate), "floor": .double(floor)]
        }
        value.remove("creditLimit")
        if item.creditAccount && !limit.isEmpty {
            value["creditLimit"] = .int(try Ledger.amount(limit, currency: currency, signed: true))
        }
        try await store.save(["kind": "account", "value": value])
    }
}

private struct ReconcileAccount: View {
    @Environment(BudgetStore.self) private var store
    let account: JSON
    @State private var statement = ""
    @State private var date = Date()
    private var unit: String { account["currency"].string }
    private var actual: Int {
        let through = isoDay(date)
        return store.data["transactions"].array.reduce(account["balance"].int) { sum, t in
            guard t["accountId"].string == account.id, !t["pending"].bool,
                t["date"].string >= account["date"].string, t["date"].string <= through
            else { return sum }
            return sum + t["amount"].int
        }
    }
    var body: some View {
        LedgerForm(
            title: account.valuedAccount ? "Update Value" : "Reconcile", label: account.valuedAccount ? "Save" : "Reconcile",
            disabled: statement.isEmpty || isoDay(date) < account["date"].string || isoDay(date) > store.today,
            keyboardDone: true, draft: .strings(statement, isoDay(date)), action: {
                let amount = try Ledger.amount(statement, currency: unit, signed: true)
                try await store.save([
                    "kind": "reconcile", "accountId": .string(account.id), "balance": .int(amount),
                    "date": .string(isoDay(date)),
                ])
            }
        ) {
            Section(account["name"].string) {
                DatePicker(account.valuedAccount ? "As of" : "Statement date", selection: $date, displayedComponents: .date)
                LedgerField(account.valuedAccount ? "Value" : "Statement balance", $statement, hint: unit, keyboard: .numbersAndPunctuation)
            }
            if !account.valuedAccount {
                Section {
                    LabeledContent("Posted balance", value: store.money(actual, unit))
                    if let amount = minorUnits(statement, unit) {
                        LabeledContent("Adjustment", value: store.money(amount - actual, unit))
                    }
                } footer: {
                    Text("Budget records the difference as an adjustment. Pending entries are excluded.")
                }
            }
        }
        .onAppear { date = dayDate(store.today) }
    }
}

private struct DeleteAccount: View {
    @Environment(BudgetStore.self) private var store
    let account: JSON
    let impact: JSON
    @State private var name = ""
    private var blocked: Bool {
        !account["providerId"].isNull || impact["bills"].int > 0 || impact["assets"].int > 0 || impact["linked"].bool
    }
    var body: some View {
        LedgerForm(
            title: "Delete Account", label: "Delete", disabled: blocked || name != account["name"].string,
            action: {
                try await store.save(["kind": "deleteAccount", "id": .string(account.id), "name": .string(name)])
            }
        ) {
            Section {
                LabeledContent("Transactions", value: String(impact["rows"].int))
                LabeledContent("Schedules", value: String(impact["bills"].int))
                LabeledContent("Assets", value: String(impact["assets"].int))
            }
            if blocked {
                Text("Resolve linked records or archive this account to keep its history.")
            } else {
                Section {
                    Text(
                        "Permanently delete \(account["name"].string), its transactions, rules and templates? This can’t be undone."
                    )
                    TextField("Enter the account name", text: $name)
                }
            }
        }
    }
}

struct WalletScreen: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @State private var snapshot: JSON = .null
    @State private var failure: String?
    let open: (BudgetDestination) -> Void

    private var recent: [JSON] {
        let rows = store.data["transactions"].array.reversed().sorted { $0["date"].string > $1["date"].string }
        return store.previewRows(rows, limit: 3)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if !store.data["accounts"].array.isEmpty || !store.data["assets"].array.isEmpty {
                    NavigationLink { WealthScreen() } label: { worth }
                        .buttonStyle(.plain)
                }
                transactions
                groupTitle("Money")
                VStack(spacing: 0) {
                    Button { open(.accounts) } label: {
                        let active = store.data["accounts"].array.filter { !$0["archived"].bool }
                        let count = active.count
                        let bank = active.contains { !$0["providerId"].string.isEmpty } ? " · SimpleFIN" : ""
                        DestinationRow(title: "Accounts", detail: count == 0 ? "Add your first account" :
                            (count == 1 ? "1 account" : "\(count) accounts") + bank, icon: "wallet.bifold", tile: .budgetPositive)
                    }.buttonStyle(.plain)
                    Divider().padding(.leading, 64)
                    MenuDestination(title: "Assets & Debt", detail: "Holdings, loans and prices", icon: "chart.xyaxis.line", tile: .accentColor) {
                        WealthScreen()
                    }
                }.budgetSurface(padding: 0)
                groupTitle("Tools")
                VStack(spacing: 0) {
                    MenuDestination(title: "Review", detail: "Pending and duplicate transactions", icon: "checklist", tile: .budgetMuted) {
                        MatchReview()
                    }
                    Divider().padding(.leading, 64)
                    MenuDestination(title: "Transfer Matches", detail: "Link payments between accounts", icon: "arrow.left.arrow.right", tile: .budgetMuted) {
                        TransferMatchesScreen()
                    }
                    Divider().padding(.leading, 64)
                    MenuDestination(title: "Organize", detail: "Categories, payees, rules and tags", icon: "square.grid.2x2", tile: .budgetMuted) {
                        OrganizeScreen()
                    }
                    Divider().padding(.leading, 64)
                    MenuDestination(title: "Import & Export", detail: "Statements and spreadsheets", icon: "arrow.up.arrow.down", tile: .budgetMuted) {
                        FileCenter()
                    }
                    Divider().padding(.leading, 64)
                    MenuDestination(title: "Trash", detail: "Restore deleted transactions", icon: "trash", tile: .budgetMuted) {
                        TransactionTrash()
                    }
                }.budgetSurface(padding: 0)
            }
            .frame(maxWidth: 680).padding(.horizontal, 20).padding(.vertical, 16)
            .frame(maxWidth: .infinity)
        }
        .background(Color.budgetCanvas)
        .budgetScrollClearance()
        .navigationTitle("Wallet").toolbarTitleDisplayMode(.inlineLarge)
        .refreshable { await store.refresh() }
        .task(id: [store.scope, String(store.data["revision"].int), store.today]) {
            do {
                snapshot = try store.evaluate("datedWealth", [store.data, .string(store.today)])
                failure = nil
            } catch {
                snapshot = .null
                failure = error.localizedDescription
            }
        }
    }

    private func groupTitle(_ title: String) -> some View {
        Text(title.uppercased()).font(.footnote.weight(.semibold)).tracking(0.6)
            .foregroundStyle(Color.budgetMuted).padding(.top, 8).padding(.leading, 4).padding(.bottom, -6)
            .accessibilityAddTraits(.isHeader)
    }

    private var worth: some View {
        let assets = snapshot["assets"]
        let debts = snapshot["debts"]
        let total = assets.double + debts.double
        return VStack(alignment: .leading, spacing: 9) {
            Text(snapshot["estimated"].bool ? "ESTIMATED NET WORTH" : "NET WORTH")
                .font(.caption.weight(.semibold)).tracking(0.6).foregroundStyle(Color.budgetMuted)
            if let failure {
                Text(failure).foregroundStyle(Color.budgetNegative)
            } else if snapshot.isNull {
                ProgressView()
            } else if snapshot["total"].isNull {
                Label("Check balances, prices and rates", systemImage: "exclamationmark.triangle")
            } else {
                BalanceAmount(amount: snapshot["total"].int, currency: store.currency)
                if total > 0 {
                    GeometryReader { proxy in
                        HStack(spacing: 0) {
                            Color.budgetPositive.frame(width: proxy.size.width * assets.double / total)
                            Color.budgetNegative
                        }.clipShape(Capsule())
                    }.frame(height: 10).accessibilityHidden(true)
                }
                let layout = size >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                layout {
                    Text("Assets \(Text(store.wealthMoney(assets)).bold().foregroundStyle(.primary))")
                    if debts.int > 0 {
                        if size < .xxLarge { Spacer(minLength: 0) }
                        Text("Debt \(Text(store.wealthMoney(debts)).bold().foregroundStyle(Color.budgetNegative))")
                    }
                }.font(.footnote).foregroundStyle(Color.budgetMuted)
                if !snapshot["omitted"].array.isEmpty {
                    Text("Excludes accounts without balance history.").font(.footnote).foregroundStyle(Color.budgetMuted)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
        .budgetSurface(padding: 18)
    }

    private var transactions: some View {
        VStack(spacing: 4) {
            CardHeading(title: "Transactions", icon: "list.bullet").padding(.top, -6)
            ForEach(recent) { entry in
                TransactionLink(entry: entry) {
                    TransactionRow(entry: entry, preview: true, summarizeTransfer: true)
                }.buttonStyle(.plain)
                Divider()
            }
            Button { open(.transactions) } label: {
                HStack {
                    Text("See all transactions")
                    Spacer()
                    Image(systemName: "chevron.forward")
                }.font(.subheadline.weight(.semibold)).frame(minHeight: 44).contentShape(Rectangle())
            }.accessibilityLabel("Transactions").padding(.bottom, -8)
        }.budgetSurface(padding: 18)
    }
}
