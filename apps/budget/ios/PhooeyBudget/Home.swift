import Charts
import SwiftUI

struct PeriodPicker: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    var monthOnly = false
    var available: Int?
    var progressLabel: String?
    @State private var picking = false
    @State private var year = 0
    private var browsingYear: Bool { monthOnly && picking }
    private var start: String { store.result["period"]["start"].string }
    private var end: String { store.result["period"]["end"].string }
    private var label: String {
        let date = dayDate(start)
        let last = shifted(end, by: -1)
        if start.hasSuffix("-01") && end.hasSuffix("-01") && last.prefix(7) == start.prefix(7) {
            return date.formatted(.dateTime.month(size.isAccessibilitySize ? .abbreviated : .wide).year())
        }
        return start == last ? dayLabel(start) : date.formatted(.dateTime.month().day()) + " – " + dayLabel(last)
    }
    private var range: String {
        let first = dayDate(start)
        let last = dayDate(shifted(end, by: -1))
        return (first..<max(first, last)).formatted(.interval.month(.abbreviated).day().year())
    }

    private func step(_ forward: Bool) -> some View {
        Button {
            if browsingYear { year += forward ? 1 : -1 }
            else { choose(forward ? end : shifted(start, by: -1)) }
        } label: {
            Image(systemName: forward ? "chevron.forward" : "chevron.backward")
                .font(.system(size: 17, weight: .medium)).frame(width: 36, height: 36).budgetGlass(Circle())
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(browsingYear ? (forward ? "Next year" : "Previous year") : (forward ? "Next period" : "Previous period"))
        .disabled(browsingYear && (forward ? year >= 9997 : year <= 5))
    }

    var body: some View {
        let layout = size >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            HStack(spacing: 0) {
                step(false)
                Button {
                    year = Calendar(identifier: .gregorian).component(.year, from: dayDate(store.day))
                    picking.toggle()
                } label: {
                    HStack(spacing: 5) {
                        Text(browsingYear ? String(year) : monthOnly
                             ? dayDate(start).formatted(.dateTime.month(.abbreviated).year()) : label)
                            .font(.subheadline.bold()).multilineTextAlignment(.leading)
                            .fixedSize(horizontal: monthOnly && size < .xxLarge, vertical: true)
                        Image(systemName: picking ? "chevron.up" : "chevron.down").font(.system(size: 12, weight: .bold))
                    }
                    .padding(.horizontal, 12).padding(.vertical, 4).frame(minHeight: 36).budgetGlass(Capsule())
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(browsingYear ? String(year) : label)
                .accessibilityHint(monthOnly ? "Choose a month" : "Choose a date")
                .accessibilityIdentifier("period.choose")
                step(true)
            }
            .foregroundStyle(.primary).padding(.leading, -4).layoutPriority(1)
            if size < .xxLarge { Spacer(minLength: 0) }
            if let available { PlanRemaining(left: available) }
            else if let progressLabel, !browsingYear {
                Text(progressLabel).font(.footnote).foregroundStyle(Color.budgetMuted)
            } else if monthOnly && !browsingYear && size < .xxLarge {
                Text(range).font(.footnote).foregroundStyle(Color.budgetMuted).multilineTextAlignment(.trailing)
            }
        }.buttonStyle(.plain)
        if browsingYear {
            months
            Button("This Month") { choose(store.today) }
                .buttonStyle(.bordered).controlSize(.large)
        } else if picking {
            DatePicker(
                "Period containing",
                selection: Binding(
                    get: { dayDate(store.day) },
                    set: { choose(isoDay($0)) }), displayedComponents: .date
            ).datePickerStyle(.graphical)
            Button("Today") { choose(store.today) }.buttonStyle(.bordered).controlSize(.large)
        }
    }

    private var months: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: size.isAccessibilitySize ? 2 : 3)
        return LazyVGrid(columns: columns, spacing: 4) {
            ForEach(1...12, id: \.self) { month in
                let key = String(format: "%04d-%02d", year, month)
                let date = dayDate(key + "-01")
                let selected = store.day.hasPrefix(key)
                Button {
                    choose(store.today.hasPrefix(key) ? store.today : key + "-01")
                } label: {
                    Text(date, format: .dateTime.month(.abbreviated))
                        .font(.body.weight(.medium))
                        .foregroundStyle(selected ? .white : Color.accentColor)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(selected ? Color.accentColor : .clear, in: Capsule())
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(date.formatted(.dateTime.month(.wide).year()))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("period.month.\(month)")
            }
        }
    }

    private func choose(_ day: String) {
        store.day = day
        picking = false
    }
}

private struct HomePeriodSheet: View {
    @Environment(\.dismiss) private var dismiss
    let options: JSON
    let selected: JSON
    let choose: (JSON) -> Void
    private let periods = [("month", "This month"), ("last3", "Last 3 months"), ("last6", "Last 6 months"),
                           ("last12", "Last 12 months"), ("year", "Year to date"), ("previousYear", "Last year")]

    static func label(_ dates: JSON) -> String {
        let start = dayDate(dates["start"].string)
        let end = dayDate(dates["end"].string)
        if start >= end { return dayLabel(dates["start"].string) }
        if Calendar.current.isDate(start, equalTo: .now, toGranularity: .year),
           Calendar.current.isDate(end, equalTo: .now, toGranularity: .year) {
            return (start..<end).formatted(.interval.month(.abbreviated).day())
        }
        return (start..<end).formatted(.interval.month(.abbreviated).day().year())
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Quick select") {
                    ForEach(periods, id: \.0) { key, name in
                        let dates = options[key]
                        let checked = dates == selected && periods.first(where: { options[$0.0] == selected })?.0 == key
                        Button {
                            choose(dates)
                            dismiss()
                        } label: {
                            HStack(spacing: 8) {
                                ViewThatFits(in: .horizontal) {
                                    HStack(spacing: 8) {
                                        Text(name).fixedSize()
                                        Spacer(minLength: 0)
                                        Text(Self.label(dates)).font(.footnote).foregroundStyle(Color.budgetMuted).fixedSize()
                                    }
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(name)
                                        Text(Self.label(dates)).font(.footnote).foregroundStyle(Color.budgetMuted)
                                    }.frame(maxWidth: .infinity, alignment: .leading)
                                }
                                if checked { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.accentColor) }
                            }.foregroundStyle(Color.budgetInk).contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityAddTraits(checked ? .isSelected : [])
                            .accessibilityIdentifier("period." + key)
                    }
                }
                Section("Custom") {
                    NavigationLink {
                        HomeCustomPeriod(selected: selected, bounds: options["all"]) { dates in
                            choose(dates)
                            dismiss()
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Custom period")
                            Text("Is, before, after, between").foregroundStyle(Color.budgetMuted)
                        }
                    }.accessibilityIdentifier("period.custom")
                }
            }
            .budgetPanel().navigationTitle("Period")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

private struct HomeCustomPeriod: View {
    enum Rule: String, CaseIterable { case on = "Is", before = "Before", after = "After", between = "Between" }
    @State private var rule = Rule.between
    @State private var start: Date
    @State private var end: Date
    let bounds: JSON
    let choose: (JSON) -> Void

    init(selected: JSON, bounds: JSON, choose: @escaping (JSON) -> Void) {
        _start = State(initialValue: dayDate(selected["start"].string))
        _end = State(initialValue: dayDate(selected["end"].string))
        self.bounds = bounds
        self.choose = choose
    }

    private var dates: JSON {
        var first = isoDay(start)
        var last = first
        switch rule {
        case .on: break
        case .between: last = isoDay(end)
        case .before:
            last = shifted(first, by: -1)
            first = min(bounds["start"].string, last)
        case .after:
            first = shifted(first, by: 1)
            last = max(bounds["end"].string, first)
        }
        return ["start": .string(first), "end": .string(last)]
    }
    var body: some View {
        Form {
            Section {
                Picker("Date", selection: $rule) {
                    ForEach(Rule.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                DatePicker(rule == .between ? "From" : "Day", selection: $start, displayedComponents: .date)
                if rule == .between {
                    DatePicker("Through", selection: $end, in: start..., displayedComponents: .date)
                }
            } footer: { Text(HomePeriodSheet.label(dates)) }
        }
        .onChange(of: start) { if end < start { end = start } }
        .budgetPanel().navigationTitle("Custom period")
        .toolbar { ToolbarItem(placement: .confirmationAction) {
            Button("Apply") { choose(dates) }.buttonStyle(.borderedProminent)
        } }
    }
}

struct HomePart: Identifiable, Codable, Hashable {
    var id: String
    var visible: Bool
    var size = 4
    var icon: String {
        switch id {
        case "pace": "chart.line.uptrend.xyaxis"
        case "tagAnalysis": "tag"
        case "flow": "chart.bar.fill"
        case "topPayees": "storefront"
        case "savingRate": "percent"
        case "worth": "chart.xyaxis.line"
        case "assets": "chart.bar.xaxis"
        case "trend": "wallet.bifold"
        case "balances": "building.columns"
        case "review": "checklist"
        case "upcoming": "repeat"
        case "recent": "list.bullet.rectangle"
        case "spending": "chart.pie"
        case "watch": "eye"
        case "goals": "flag"
        default: "bell"
        }
    }
    var label: String {
        [
            "pace": "Spending pace", "tagAnalysis": "Tag analysis", "flow": "Cash flow",
            "topPayees": "Top payees", "savingRate": "Savings rate", "worth": "Net worth",
            "assets": "Assets & liabilities",
            "trend": "Balance trend", "balances": "Balances", "review": "Needs Review", "upcoming": "Upcoming payments",
            "recent": "Latest transactions", "spending": "Spending by category", "watch": "Watchlist",
            "goals": "Savings Envelopes", "reminders": "Reminders",
        ][id] ?? id
    }
}
struct HomeLayout: Codable, Equatable {
    static let metrics = ["pace", "tagAnalysis", "flow", "topPayees", "savingRate", "worth", "assets"]
    var widgets = [
        HomePart(id: "trend", visible: true),
        HomePart(id: "recent", visible: true), HomePart(id: "upcoming", visible: true),
        HomePart(id: "spending", visible: true), HomePart(id: "watch", visible: true),
        HomePart(id: "balances", visible: true), HomePart(id: "review", visible: false),
        HomePart(id: "goals", visible: false), HomePart(id: "reminders", visible: false),
    ] + HomeLayout.metrics.map { HomePart(id: $0, visible: false) }
    var watch = Set<String>()
    // Earlier layouts used an empty set for “all”. Keep an explicit choice
    // separate so deselecting the final limit never changes the mode.
    var usesSelection = false

    init() {}

    private enum CodingKeys: CodingKey { case widgets, watch, usesSelection }
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        widgets = try fields.decode([HomePart].self, forKey: .widgets)
        // Older layouts always displayed the balance above the configurable cards.
        if !widgets.contains(where: { $0.id == "trend" }) {
            widgets.insert(HomePart(id: "trend", visible: true), at: 0)
        }
        for id in Self.metrics where !widgets.contains(where: { $0.id == id }) {
            widgets.append(HomePart(id: id, visible: false))
        }
        watch = try fields.decode(Set<String>.self, forKey: .watch)
        usesSelection = try fields.decodeIfPresent(Bool.self, forKey: .usesSelection) ?? !watch.isEmpty
    }
    var showsWatch: Bool { widgets.contains { $0.id == "watch" && $0.visible } }
    func includes(_ id: String) -> Bool { !usesSelection || watch.contains(id) }
    func needsSelection(_ rows: [JSON]) -> Bool {
        showsWatch && usesSelection && !rows.contains { watch.contains($0.planLimitID) }
    }
}
struct HomeScreen: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dynamicTypeSize) var typeSize
    @Environment(\.budgetPreferenceRevision) var preferences
    @Environment(\.scenePhase) private var phase
    let sidebar: Bool
    let open: (BudgetDestination) -> Void
    let showTransactions: (JSON) -> Void
    @State private var periods: JSON?
    @State private var dates: JSON = .null
    @State private var custom: JSON = .null
    private var dashboardData: JSON { custom.isNull ? store.result : custom }
    private var selectedDates: JSON {
        let report = dashboardData["report"]
        return ["start": report["start"], "end": report["end"]]
    }

    private func selectDates(_ selection: JSON) {
        do {
            if selection == store.result["thisMonth"] && HomeBalance.usesMonthGrid(store.data["settings"]) {
                dates = .null
                custom = .null
                store.day = store.today
            } else {
                custom = try store.evaluate("homeReport", [store.data, .string(store.today), selection])
                dates = selection
            }
        } catch { store.error = error.localizedDescription }
    }

    private func movePeriod(_ next: Bool) {
        if custom.isNull {
            let period = store.result["period"]
            store.day = next ? period["end"].string : shifted(period["start"].string, by: -1)
        } else {
            selectDates(custom[next ? "next" : "previous"])
        }
    }

    private var periodControl: some View {
        let start = selectedDates["start"].string
        let end = selectedDates["end"].string
        let monthly = start.hasSuffix("-01") && shifted(end, by: 1).hasSuffix("-01") && start.prefix(7) == end.prefix(7)
        let title = monthly ? dayDate(start).formatted(.dateTime.month(.abbreviated).year()) : HomePeriodSheet.label(selectedDates)
        return HStack(spacing: 0) {
            Button { movePeriod(false) } label: { periodArrow("chevron.backward") }.accessibilityLabel("Previous period")
            Button {
                do { periods = try store.evaluate("homePeriods", [store.data, .string(store.today)]) }
                catch { store.error = error.localizedDescription }
            } label: {
                HStack(spacing: 5) {
                    Text(title).font(.subheadline.bold()).multilineTextAlignment(.leading).lineLimit(2)
                    Image(systemName: "chevron.down").font(.caption.bold())
                }.padding(.horizontal, 12).padding(.vertical, 4).frame(minHeight: 36).budgetGlass(Capsule())
                    .frame(minHeight: 44).contentShape(Rectangle())
            }.accessibilityIdentifier("period.choose")
            Button { movePeriod(true) } label: { periodArrow("chevron.forward") }.accessibilityLabel("Next period")
            if monthly && typeSize < .xxLarge {
                Spacer(minLength: 4)
                Text(HomePeriodSheet.label(selectedDates)).font(.footnote).foregroundStyle(Color.budgetMuted)
                    .multilineTextAlignment(.trailing)
            }
        }.buttonStyle(.plain).foregroundStyle(.primary)
    }

    private func periodArrow(_ icon: String) -> some View {
        Image(systemName: icon).font(.body.weight(.medium)).frame(width: 36, height: 36).budgetGlass(Circle())
            .frame(width: 44, height: 44).contentShape(Rectangle())
    }

    let showQueue: () -> Void
    let showProfile: () -> Void
    @State private var layout = HomeLayout()
    @State private var editing = false
    @State private var adjusting: HomePart?
    @State private var addingAccount = false
    @State private var wide = false
    @State private var reminders: [JSON] = []
    private var key: String { "dashboard." + store.scope }
    private var showsReminders: Bool {
        layout.widgets.contains { $0.id == "reminders" && $0.visible } && !store.data["accounts"].array.isEmpty
    }
    private var showsActivity: Bool {
        showsReminders && store.online && phase == .active
            && (showsReminder(store, "invitations") || showsReminder(store, "household"))
    }
    private var recent: [JSON] {
        let period = dashboardData["period"]
        return store.data["transactions"].array.reversed().filter {
            $0["date"].string >= period["start"].string && $0["date"].string < period["end"].string
        }
        .sorted { $0["date"].string > $1["date"].string }
    }
    private var syncButton: some View {
        let bank = store.server.isHosted && store.online
        return Button(bank ? "Bank sync" : "Sync Queue",
                      systemImage: !store.online ? "icloud.slash" : store.busy ? "arrow.triangle.2.circlepath.icloud" : "icloud",
                      action: showQueue)
    }

    var body: some View {
        let panels = layout.widgets.filter(\.visible)
        let columns = dashboardColumns(panels)
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    if !store.data["accounts"].array.isEmpty {
                        periodControl
                    }
                    if sidebar {
                        Spacer(minLength: 0)
                        syncButton
                            .frame(width: 44, height: 44).budgetGlass(Circle())
                        Button("Customize Home", systemImage: "slider.horizontal.3") { editing = true }
                            .frame(width: 44, height: 44).budgetGlass(Circle())
                    }
                }.labelStyle(.iconOnly).padding(.bottom, 2)
                if store.server.isHosted && store.isOwner { TrialReminder() }
                if store.data["accounts"].array.isEmpty {
                    setup
                } else {
                    setupPlan
                    if panels.isEmpty {
                        Button("Add widgets", systemImage: "plus.circle") { editing = true }
                            .frame(maxWidth: .infinity, minHeight: 44).budgetSurface()
                    } else if wide {
                        HStack(alignment: .top, spacing: 20) {
                            dashboard(columns.left).frame(maxWidth: .infinity)
                            dashboard(columns.right).frame(maxWidth: .infinity)
                        }
                    } else {
                        dashboard(panels)
                    }
                }
            }
            .frame(maxWidth: 1100).padding(.horizontal, wide ? 24 : 20).padding(.top, 2).padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .background(Color.budgetCanvas)
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .budgetScrollClearance()
        .sheet(item: $periods) { choices in
            HomePeriodSheet(options: choices, selected: selectedDates, choose: selectDates)
        }
        .onChange(of: store.scope) { dates = .null; custom = .null; periods = nil }
        .onChange(of: [store.data["revision"], .string(store.today)]) {
            if !dates.isNull { selectDates(dates) }
        }
        .navigationTitle("Home")
        .toolbarTitleDisplayMode(.inlineLarge)
        .toolbar {
            if !sidebar {
                ToolbarItem(placement: .topBarTrailing) {
                    syncButton
                }
                if #available(iOS 26, *) { ToolbarSpacer(.fixed, placement: .topBarTrailing) }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Customize Home", systemImage: "slider.horizontal.3") { editing = true }
                }
                if #available(iOS 26, *) { ToolbarSpacer(.fixed, placement: .topBarTrailing) }
            }
            if #available(iOS 26, *) {
                ToolbarItem(placement: .topBarTrailing) { ProfileButton(action: showProfile) }
                    .sharedBackgroundVisibility(.hidden)
            } else {
                ToolbarItem(placement: .topBarTrailing) { ProfileButton(action: showProfile) }
            }
        }
        .sheet(item: $adjusting) { part in
            CardSettings(part: part) { updated in
                guard let index = layout.widgets.firstIndex(where: { $0.id == part.id }) else { return }
                layout.widgets[index] = updated
                persist(layout)
            }
        }
        .sheet(isPresented: $addingAccount) { AccountEditor() }
        .refreshable {
            await store.refresh()
            if showsActivity { _ = try? await store.reminderPreferences() }
        }
        .onAppear {
            if let bytes = UserDefaults.standard.data(forKey: key),
                let decoded = try? JSONDecoder().decode(HomeLayout.self, from: bytes)
            {
                layout = decoded
                if !layout.widgets.contains(where: { $0.id == "spending" }) {
                    layout.widgets.insert(HomePart(id: "spending", visible: true), at: min(2, layout.widgets.count))
                }
            }
        }
        .task(id: showsActivity ? store.today : nil) {
            if showsActivity { _ = try? await store.reminderPreferences() }
        }
        .task(id: "\(showsReminders)-\(store.data["revision"].int)-\(preferences)-\(store.today)") {
            reminders = showsReminders ? deviceReminders(store) : []
        }
        .sheet(isPresented: $editing) {
            LayoutEditor(layout: layout) { value in
                persist(value)
            }
        }
    }
    private func persist(_ value: HomeLayout) {
        layout = value
        UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: key)
    }
    @ViewBuilder private var setupPlan: some View {
        Group {
            if store.planRows.isEmpty && store.canEdit {
                let trash = store.data["plans"].array.contains { $0["type"] == "trash" }
                if trash {
                    Button("Budget in Trash", systemImage: "trash") { open(.budget) }.frame(minHeight: 44)
                } else if store.planAccounts.isEmpty {
                    addAccount
                } else if store.data["categories"].array.isEmpty {
                    Button("Set Up Budget", systemImage: "list.bullet") { open(.budget) }.frame(minHeight: 44)
                }
            }
        }
    }

    private var addAccount: some View {
        Button {
            addingAccount = true
        } label: {
            BudgetActionLabel(title: "Add Account", systemImage: "plus.circle")
        }
        .buttonStyle(.borderedProminent).controlSize(.large).disabled(!store.planWritable)
    }

    private var setup: some View {
        FirstAccountPrompt(offerSync: true) { addingAccount = true }.budgetSurface()
    }

    @ViewBuilder private func destination(_ part: HomePart) -> some View {
        switch part.id {
        case "spending":
            NavigationLink {
                InsightsScreen(report: dashboardData["report"])
            } label: {
                CardHeading(title: part.label, icon: part.icon, linked: true)
            }.accessibilityIdentifier("home.spending")
        case "recent":
            Button { showTransactions(dashboardData["period"]) } label: {
                CardHeading(title: part.label, icon: part.icon, linked: true)
            }.accessibilityIdentifier("home.recent")
        case "balances":
            Button {
                open(.accounts)
            } label: {
                CardHeading(title: part.label, icon: part.icon, linked: true)
            }
        case "watch":
            Button {
                open(.budget)
            } label: {
                CardHeading(title: part.label, icon: part.icon, linked: true)
            }
        case "upcoming":
            NavigationLink {
                PlannedBills()
            } label: {
                CardHeading(title: part.label, icon: part.icon, linked: true)
            }
        case "goals":
            NavigationLink {
                PlanEnvelopes()
            } label: {
                CardHeading(title: part.label, icon: part.icon, linked: true)
            }
        case "reminders":
            NavigationLink {
                CurrentReminders()
            } label: {
                CardHeading(title: part.label, icon: part.icon, linked: true)
            }
        default: CardHeading(title: part.label, icon: part.icon)
        }
    }
    // Approximate heights in rows so the default columns stay balanced
    // without measuring every transaction on each scroll.
    private func dashboardColumns(_ panels: [HomePart]) -> (left: [HomePart], right: [HomePart]) {
        var left = [HomePart](), right = [HomePart]()
        var difference = 0
        for panel in panels {
            let rows = panel.id == "balances" ? 3 : panel.id == "trend" ? 6 : panel.size + (panel.id == "spending" ? 4 : 1)
            if difference > 0 {
                right.append(panel)
                difference -= rows
            } else {
                left.append(panel)
                difference += rows
            }
        }
        return (left, right)
    }

    private func dashboard(_ panels: [HomePart]) -> some View {
        VStack(spacing: 12) {
            ForEach(panels) { part in
                if part.id == "trend" {
                    HomeBalance(data: dashboardData, custom: !custom.isNull) { adjusting = part }
                } else {
                    card(part)
                }
            }
        }
    }

    private func card(_ part: HomePart) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                destination(part)
                Button { adjusting = part } label: {
                    CardControl(icon: "gearshape").frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Customize " + part.label).padding(.trailing, -6)
            }.buttonStyle(.plain).padding(.top, -8)
            widget(part)
        }.frame(maxWidth: .infinity, alignment: .leading).budgetSurface(padding: 18)
    }
    @ViewBuilder private func widget(_ part: HomePart) -> some View {
        switch part.id {
        case let id where HomeLayout.metrics.contains(id): DashboardMetric(part: part, source: dashboardData)
        case "spending": HomeSpending(count: part.size, report: dashboardData["report"])
        case "balances":
            balances(dashboardData["homeBalances"])
        case "review":
            let rows = recent.filter { $0["review"].bool || $0["pending"].bool }
            if rows.isEmpty { Text("Nothing pending").foregroundStyle(Color("SupportingText")) }
            ForEach(Array(rows.prefix(part.size))) { row in
                TransactionLink(entry: row) {
                    TransactionRow(entry: row)
                }.buttonStyle(.plain)
            }
            NavigationLink("Transfer Matches") { TransferMatchesScreen() }.frame(minHeight: 44)
            NavigationLink("Pending & Duplicates") { MatchReview() }.frame(minHeight: 44)
        case "recent":
            let rows = store.previewRows(recent, limit: part.size)
            if rows.isEmpty { Text("No transactions this period").foregroundStyle(Color("SupportingText")) }
            ForEach(rows) { row in
                if row.id != rows.first?.id { Divider() }
                TransactionLink(entry: row) {
                    TransactionRow(entry: row, preview: true, summarizeTransfer: true)
                }.buttonStyle(.plain)
            }
        case "watch":
            let rows = Array(
                store.planRows.filter { layout.includes($0.planLimitID) }.prefix(
                    part.size))
            if rows.isEmpty {
                if layout.usesSelection {
                    Button("Choose Watchlist Limits") { editing = true }.frame(minHeight: 44)
                } else {
                    Text("No limits this period").foregroundStyle(Color("SupportingText"))
                }
            }
            if !store.planRows.isEmpty {
                Button { open(.budget) } label: {
                    let left = store.result["planned"]["remaining"].int
                    LabeledContent(left < 0 ? "Over budget" : "Left to spend") {
                        Text(store.money(abs(left))).font(.headline)
                            .foregroundStyle(left < 0 ? Color.budgetNegative : Color.budgetPositive)
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("home.plan")
                Divider()
            }
            ForEach(rows, id: \.planLimitID) { row in
                NavigationLink {
                    BudgetBreakdown(id: row.planLimitID, embedded: false, editing: .constant(false))
                } label: {
                    HStack {
                        CategoryIcon(category: store.category(row["categories"][0].string), size: 32)
                        Text(row.planName)
                        Spacer()
                        let left = row["remaining"].int
                        Text(left < 0 ? "\(store.money(abs(left))) over" : "\(store.money(left)) left")
                            .font(.subheadline.weight(.semibold)).monospacedDigit()
                            .foregroundStyle(left < 0 ? Color("OverBudget") : Color("PrimaryAmount"))
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        case "upcoming":
            let events = Array(
                store.result["forecast"]["events"].array.sorted { $0["date"].string < $1["date"].string }.prefix(
                    part.size))
            if events.isEmpty {
                NavigationLink {
                    PlannedBills()
                } label: {
                    Label("No payments in the next 30 days", systemImage: "calendar.badge.checkmark")
                        .font(.subheadline).foregroundStyle(Color.budgetMuted).frame(minHeight: 44)
                }.buttonStyle(.plain)
            }
            ForEach(events, id: \.self) { row in
                NavigationLink {
                    PlannedBills()
                } label: {
                    LabeledContent {
                        let amount = row["amount"].int
                        Text((amount > 0 ? "+" : "") + store.money(amount)).monospacedDigit().fontWeight(.semibold)
                            .foregroundStyle(amount < 0 ? Color.budgetNegative : Color.budgetPositive)
                    } label: {
                        Text(row["name"].string)
                        Text(dayLabel(row["date"].string))
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        case "goals":
            if store.result["envelope"]["rows"].array.isEmpty { Text("No savings envelopes yet").foregroundStyle(Color.budgetMuted) }
            ForEach(Array(store.result["envelope"]["rows"].array.prefix(part.size))) { row in
                LabeledContent(row["name"].string, value: store.money(row["balance"].int))
            }
        default:
            let items = reminders + visibleActivity(store)
            if items.isEmpty { Text("No reminders today").foregroundStyle(Color("SupportingText")) }
            ForEach(Array(items.prefix(part.size))) { row in ReminderLink(item: row) }
        }
    }

    @ViewBuilder private func balances(_ snapshot: JSON) -> some View {
        if snapshot.isNull {
            Text("No balances yet").foregroundStyle(Color.budgetMuted)
        } else {
            let cash = snapshot["cash"]
            let worth = snapshot["netWorth"]
            let omitted = snapshot["omitted"].array.map(\.string)
            let missing = snapshot["missingPrices"].array.map(\.string)
            let estimated = snapshot["estimated"].bool && !worth.isNull
            LabeledContent("Cash", value: cash.isNull ? "No history" : store.money(cash.int))
            LabeledContent(
                estimated ? "Estimated net worth" : "Net worth",
                value: worth.isNull ? (missing.isEmpty ? "No history" : "Missing price") : store.money(worth.int))
            if !missing.isEmpty {
                Text("No price for \(missing.formatted()) on \(dayLabel(snapshot["day"].string)).")
                    .font(.footnote).foregroundStyle(Color.budgetMuted)
            }
            if !omitted.isEmpty {
                Text("Balances leave out \(omitted.formatted()) because there’s no history as of \(dayLabel(snapshot["day"].string)).")
                    .font(.footnote).foregroundStyle(Color.budgetMuted)
            } else if estimated {
                Text("Estimated from posted transactions and recorded balances.")
                    .font(.footnote).foregroundStyle(Color.budgetMuted)
            }
        }
    }
}

@MainActor func spendingCaption(_ store: BudgetStore, _ totals: JSON) -> some View {
    Text("\(store.money(totals["spent"].int)) spent of \(store.money(totals["available"].int))")
        .font(.subheadline).foregroundStyle(Color("SupportingText")).fixedSize(horizontal: false, vertical: true)
}

private struct LayoutEditor: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dismiss) var dismiss
    @State var layout: HomeLayout
    var save: (HomeLayout) -> Void
    @State private var initial: HomeLayout?
    @State private var adding = false
    @State private var adjusting: HomePart?
    private var visible: [HomePart] { layout.widgets.filter(\.visible) }
    private var hidden: [HomePart] { layout.widgets.filter { !$0.visible } }
    private var modified: Bool { initial != nil && layout != initial }
    @Environment(\.dynamicTypeSize) private var textSize
    @ViewBuilder private func gallery(_ label: String, ids: [String]) -> some View {
        let parts = ids.compactMap { id in hidden.first { $0.id == id } }
        if !parts.isEmpty {
            Text(label.uppercased()).font(.caption.weight(.semibold)).foregroundStyle(Color.budgetMuted)
            if parts.count > 1 && !textSize.isAccessibilitySize {
                HStack(alignment: .top, spacing: 12) {
                    preview(parts[0])
                    preview(parts[1])
                }
            }
            ForEach(Array(parts.dropFirst(parts.count > 1 && !textSize.isAccessibilitySize ? 2 : 0))) { part in
                preview(part)
            }
        }
    }

    private func preview(_ part: HomePart) -> some View {
        Button {
            layout.widgets.removeAll { $0.id == part.id }
            var added = part
            added.visible = true
            layout.widgets.append(added)
            adding = false
        } label: {
            VStack(alignment: .leading, spacing: 9) {
                Text(part.label).font(.subheadline.weight(.semibold)).foregroundStyle(Color.budgetMuted)
                if HomeLayout.metrics.contains(part.id) {
                    DashboardMetric(part: part, preview: true)
                } else {
                    Image(systemName: part.icon).font(.largeTitle).foregroundStyle(.tint)
                }
            }.frame(maxWidth: .infinity, minHeight: 116, alignment: .topLeading).budgetSurface()
        }.buttonStyle(.plain).accessibilityLabel(part.label).accessibilityHint("Add to Home")
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Widgets") {
                    ForEach(visible) { part in
                        Button { adjusting = part } label: {
                            HStack {
                                Label(part.label, systemImage: part.icon).foregroundStyle(.primary, Color.accentColor)
                                Spacer()
                                Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.tertiary)
                            }.frame(minHeight: 28).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("home.show." + part.id)
                    }
                    .onDelete { offsets in
                        let removed = offsets.map { visible[$0].id }
                        for index in layout.widgets.indices where removed.contains(layout.widgets[index].id) {
                            layout.widgets[index].visible = false
                        }
                    }
                    .onMove { offsets, target in
                        var ordered = visible
                        ordered.move(fromOffsets: offsets, toOffset: target)
                        layout.widgets = ordered + hidden
                    }
                }
                if !hidden.isEmpty {
                    Button { adding = true } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "plus.circle.fill").font(.title2)
                            VStack(alignment: .leading) {
                                Text("Add widget").foregroundStyle(Color.budgetInk)
                                Text("\(hidden.count) available").font(.footnote).foregroundStyle(Color.budgetMuted)
                            }
                        }.frame(minHeight: 44)
                    }.accessibilityLabel("Add widget")
                }
                if layout.showsWatch {
                    Section("Watchlist") {
                        Picker("Show limits", selection: $layout.usesSelection) {
                            Text("All limits").tag(false)
                            Text("Selected").tag(true)
                        }.pickerStyle(.segmented)
                        if layout.usesSelection {
                            if layout.needsSelection(store.planRows) {
                                Text("Choose a limit, show all limits or turn off Watchlist.").foregroundStyle(
                                    Color.budgetMuted)
                            }
                            ForEach(store.planRows, id: \.planLimitID) { row in
                                let id = row.planLimitID
                                Button {
                                    if layout.watch.contains(id) { layout.watch.remove(id) }
                                    else { layout.watch.insert(id) }
                                } label: {
                                    HStack {
                                        Text(row.planName).foregroundStyle(.primary)
                                        Spacer()
                                        if layout.watch.contains(id) { Image(systemName: "checkmark") }
                                    }.frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .accessibilityAddTraits(layout.watch.contains(id) ? .isSelected : [])
                                .accessibilityIdentifier("watch." + id)
                            }
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden).background(Color.budgetCanvas)
            .environment(\.editMode, .constant(.active)).onAppear { if initial == nil { initial = layout } }
            .sheet(isPresented: $adding) {
                NavigationStack {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            Text("Tap a widget to add it to the end of Home.")
                                .font(.subheadline).foregroundStyle(Color.budgetMuted)
                            gallery("Spending", ids: ["pace", "tagAnalysis", "flow", "topPayees", "savingRate", "spending", "watch"])
                            gallery("Wealth", ids: ["worth", "assets", "balances", "trend", "goals"])
                            gallery("Activity", ids: ["recent", "upcoming", "review", "reminders"])
                        }.padding(20).frame(maxWidth: 640)
                    }.background(Color.budgetCanvas)
                    .navigationTitle("Add widget").navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { adding = false } } }
                }.presentationDragIndicator(.visible)
            }
            .sheet(item: $adjusting) { part in
                CardSettings(part: part) { updated in
                    if let index = layout.widgets.firstIndex(where: { $0.id == part.id }) {
                        layout.widgets[index] = updated
                    }
                }
            }
                .draftCancellation(modified: modified) { dismiss() }
                .navigationTitle("Edit dashboard").navigationBarTitleDisplayMode(.inline).toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save", systemImage: "checkmark") {
                            save(layout)
                            dismiss()
                        }.buttonStyle(.borderedProminent).tint(Color.budgetAction).disabled(layout.needsSelection(store.planRows))
                    }
                }
        }.interactiveDismissDisabled(modified)
    }
}

private struct CardSettings: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var size
    @State var part: HomePart
    let save: (HomePart) -> Void

    var body: some View {
        NavigationStack {
            Form {
                Toggle("Show on Home", isOn: $part.visible).listRowBackground(Color.budgetCard)
                if part.visible && !["balances", "trend", "assets", "pace", "worth", "flow", "savingRate"].contains(part.id) {
                    let recent = part.id == "recent"
                    let label = recent ? "Transactions to show" : "Items to show"
                    VStack(alignment: .leading, spacing: 8) {
                        Text(label).font(.subheadline.weight(.medium)).accessibilityHidden(true)
                        Picker(label, selection: $part.size) {
                            ForEach([2, 4, 8, 12], id: \.self) { count in
                                Text(String(count))
                                    .accessibilityLabel(recent ? "\(count) transactions" : "\(count) items")
                            }
                        }.pickerStyle(.segmented).accessibilityLabel(label)
                    }.listRowBackground(Color.budgetCard)
                }
            }
            .tint(.accentColor)
            .scrollContentBackground(.hidden).background(Color.budgetCanvas)
            .navigationTitle(part.label).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        save(part)
                        dismiss()
                    }.buttonStyle(.borderedProminent).tint(Color.budgetAction)
                }
            }
        }
        .presentationDetents(size.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible)
    }
}


private struct DashboardMetric: View {
    @Environment(BudgetStore.self) private var store
    var part: HomePart
    var preview = false
    var source: JSON = .null
    private var data: JSON { source.isNull ? store.result : source }
    private var report: JSON { data["report"] }
    private var snapshot: JSON { data["homeBalances"] }
    private var activity: JSON { data["spendingActivity"] }
    private var trend: [JSON] { data["trend"].array }

    private func headline(_ amount: String, _ caption: String, color: Color = .budgetInk) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(amount).font(preview ? .title3.bold() : .title.bold()).monospacedDigit()
                .foregroundStyle(color).lineLimit(1).minimumScaleFactor(0.6)
            Text(caption).font(.caption).foregroundStyle(Color.budgetMuted)
        }
    }

    @ViewBuilder private func trendChart(_ field: String, bars: Bool = false) -> some View {
        let visible = trend.filter { !$0[field].isNull }
        Chart(visible, id: \.self) { row in
            let value = row[field].double
            let date = row["start"].string
            if bars {
                BarMark(x: .value("Period", date), y: .value("Value", value))
                    .cornerRadius(3).foregroundStyle(value < 0 ? Color.budgetNegative : Color.budgetPositive)
            } else {
                LineMark(x: .value("Period", date), y: .value("Value", value)).foregroundStyle(Color.accentColor)
                PointMark(x: .value("Period", date), y: .value("Value", value)).symbolSize(14).foregroundStyle(Color.accentColor)
            }
        }.chartXAxis(.hidden).chartYAxis(.hidden).frame(height: preview ? 46 : 82)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Period history")
            .accessibilityValue(visible.map { row in
                dayLabel(row["start"].string) + " " + (field == "savingsRate"
                    ? "\(Int(row[field].double))%" : store.money(row[field].int))
            }.joined(separator: ", "))
    }

    private func ranked(_ rows: [JSON]) -> some View {
        VStack(spacing: 7) {
            ForEach(Array(rows.prefix(preview ? 3 : part.size)), id: \.self) { row in
                HStack {
                    Text(row["name"].string).lineLimit(1)
                    Spacer(minLength: 2)
                    Text(store.money(row["amount"].int)).monospacedDigit().fontWeight(.medium).layoutPriority(1)
                }.font(preview ? .caption : .subheadline)
            }
        }
    }

    @ViewBuilder var body: some View {
        switch part.id {
        case "flow":
            let net = report["net"].int
            headline((net > 0 ? "+" : "") + store.money(net), "Net this period", color: net < 0 ? .budgetNegative : .budgetPositive)
            trendChart("net", bars: true)
        case "savingRate":
            let rate = report["savingsRate"]
            headline(rate.isNull ? "—" : (rate.double / 100).formatted(.percent.precision(.fractionLength(1))),
                     rate.isNull ? "No income this period" : "Of income saved")
            trendChart("savingsRate", bars: true)
        case "worth", "assets":
            if snapshot["netWorth"].isNull {
                Text("No valuation available").font(.subheadline).foregroundStyle(Color.budgetMuted)
            } else {
                let estimated = snapshot["estimated"].bool || !snapshot["omitted"].array.isEmpty
                headline(store.money(snapshot["netWorth"].int), (estimated ? "Estimate · " : "") + dayLabel(snapshot["day"].string))
                if part.id == "worth" {
                    trendChart("netWorth")
                } else {
                    let assets = snapshot["assets"].int
                    let debt = snapshot["debts"].int
                    if assets + debt > 0 {
                        ProgressView(value: Double(assets), total: Double(assets + debt)).tint(Color.budgetPositive)
                            .background(Color.budgetNegative, in: Capsule())
                    }
                    LabeledContent("Assets", value: store.money(assets)).font(.footnote)
                    LabeledContent("Liabilities", value: store.money(debt)).font(.footnote)
                }
            }
        case "topPayees":
            let rows = report["payees"].array
            if rows.isEmpty { Text("No spending this period").font(.footnote) }
            ranked(rows)
        case "tagAnalysis":
            let rows = activity["tags"].array
            headline(store.money(activity["tagged"].int), rows.isEmpty ? "No tagged spending" : "Tagged spending")
            if preview && rows.contains(where: { $0["amount"].int > 0 }) {
                let shown = Array(rows.prefix(3))
                let palette: [Color] = [.budgetNegative, .budgetPositive, .orange]
                HStack(spacing: 9) {
                    Chart(Array(shown.enumerated()), id: \.offset) { index, row in
                        SectorMark(angle: .value("Amount", max(0, row["amount"].int)),
                                   innerRadius: .ratio(0.68), angularInset: 1)
                            .foregroundStyle(palette[index])
                    }.frame(width: 46, height: 46).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(shown.enumerated()), id: \.offset) { index, row in
                            HStack(spacing: 4) {
                                Circle().fill(palette[index]).frame(width: 6, height: 6)
                                Text(row["name"].string).lineLimit(1)
                            }.font(.caption2)
                        }
                    }
                }
            } else { ranked(rows) }
            if !preview && !rows.isEmpty { Text("A purchase can appear in several tags.").font(.caption).foregroundStyle(Color.budgetMuted) }
        default:
            headline(store.money(report["expenses"].int), "Spent this period")
            Chart(activity["pace"].array, id: \.self) { point in
                let date = dayDate(point["date"].string)
                let value = point["total"].double
                AreaMark(x: .value("Day", date), y: .value("Spent", value)).foregroundStyle(Color.accentColor.opacity(0.12))
                LineMark(x: .value("Day", date), y: .value("Spent", value)).foregroundStyle(Color.accentColor)
                PointMark(x: .value("Day", date), y: .value("Spent", value)).symbolSize(8).foregroundStyle(Color.accentColor)
            }.chartXAxis(.hidden).chartYAxis(.hidden).frame(height: preview ? 46 : 82).accessibilityHidden(true)
        }
    }
}
