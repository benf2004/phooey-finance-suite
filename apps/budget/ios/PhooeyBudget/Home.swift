import Charts
import SwiftUI

struct PeriodPicker: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    var monthOnly = false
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
    var body: some View {
        HStack(spacing: 4) {
            Button {
                year = Calendar(identifier: .gregorian).component(.year, from: dayDate(store.day))
                picking.toggle()
            } label: {
                HStack(spacing: 6) {
                    Text(browsingYear ? String(year) : label).font(.headline).multilineTextAlignment(.leading)
                    Image(systemName: picking ? "chevron.up" : "chevron.down").font(.caption.bold()).foregroundStyle(
                        .secondary)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.foregroundStyle(.primary)
                .accessibilityHint(monthOnly ? "Choose a month" : "Choose a date")
                .accessibilityIdentifier("period.choose")
            Spacer(minLength: 0)
            Button {
                if browsingYear { year -= 1 }
                else { choose(shifted(start, by: -1)) }
            } label: {
                Image(systemName: "chevron.backward").frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel(browsingYear ? "Previous year" : "Previous period")
                .disabled(browsingYear && year <= 5)
            Button {
                if browsingYear { year += 1 }
                else { choose(end) }
            } label: {
                Image(systemName: "chevron.forward").frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel(browsingYear ? "Next year" : "Next period")
                .disabled(browsingYear && year >= 9997)
        }.buttonStyle(.borderless)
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

struct HomePart: Identifiable, Codable, Hashable {
    var id: String
    var visible: Bool
    var size = 4
    var label: String {
        [
            "balances": "Balances", "review": "Needs Review", "upcoming": "Upcoming payments",
            "recent": "Recent Activity", "spending": "Spending by category", "watch": "Watchlist",
            "goals": "Savings Envelopes", "reminders": "Reminders",
        ][id] ?? id
    }
}
struct HomeLayout: Codable, Equatable {
    var widgets = [
        HomePart(id: "recent", visible: true), HomePart(id: "upcoming", visible: true),
        HomePart(id: "spending", visible: true), HomePart(id: "watch", visible: true),
        HomePart(id: "balances", visible: true), HomePart(id: "review", visible: false),
        HomePart(id: "goals", visible: false), HomePart(id: "reminders", visible: false),
    ]
    var watch = Set<String>()
    // Earlier layouts used an empty set for “all”. Keep an explicit choice
    // separate so deselecting the final limit never changes the mode.
    var usesSelection = false

    init() {}

    private enum CodingKeys: CodingKey { case widgets, watch, usesSelection }
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        widgets = try fields.decode([HomePart].self, forKey: .widgets)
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
    @Binding var tab: SectionTab
    @State private var layout = HomeLayout()
    @State private var editing = false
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
        let period = store.result["period"]
        return store.data["transactions"].array.filter {
            $0["date"].string >= period["start"].string && $0["date"].string < period["end"].string
        }
        .sorted { $0["date"].string > $1["date"].string }
    }
    var body: some View {
        let panels = layout.widgets.filter(\.visible)
        let columns = dashboardColumns(panels)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if store.server.isHosted && store.isOwner { TrialReminder() }
                if store.data["accounts"].array.isEmpty {
                    setup
                } else if wide {
                    HStack(alignment: .top, spacing: 20) {
                        VStack(spacing: 16) {
                            balance
                            dashboard(columns.left)
                        }.frame(maxWidth: .infinity)
                        dashboard(columns.right).frame(maxWidth: .infinity)
                    }
                } else {
                    balance
                    dashboard(panels)
                }
                Button {
                    editing = true
                } label: {
                    Label("Customize Home", systemImage: "slider.horizontal.3")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
            }
            .frame(maxWidth: 1100).padding(.horizontal, wide ? 24 : 16).padding(.top, 6).padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .background(Color.budgetCanvas)
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .navigationTitle("Home")
        .navigationBarTitleDisplayMode(.large)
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
                layout = value
                UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: key)
            }
        }
    }
    private var balance: some View {
        VStack(spacing: 12) {
            HomeBalance { tab = .budget }
            if store.planRows.isEmpty && store.canEdit {
                let trash = store.data["plans"].array.contains { $0["type"] == "trash" }
                if trash {
                    Button("Budget in Trash", systemImage: "trash") { tab = .budget }.frame(minHeight: 44)
                } else if store.planAccounts.isEmpty {
                    addAccount
                } else if store.data["categories"].array.isEmpty {
                    Button("Set Up Budget", systemImage: "list.bullet") { tab = .budget }.frame(minHeight: 44)
                }
            }
        }
    }

    private var addAccount: some View {
        Button("Add Account", systemImage: "plus.circle") { addingAccount = true }
            .buttonStyle(.borderedProminent).controlSize(.large).disabled(!store.planWritable)
    }

    private var setup: some View {
        FirstAccountPrompt { addingAccount = true }.budgetSurface()
    }

    private func heading(_ name: String) -> some View {
        HStack {
            Text(name).font(.title3.bold()).foregroundStyle(.primary)
            Spacer(minLength: 8)
            Image(systemName: "chevron.forward").font(.footnote.bold()).foregroundStyle(.secondary)
                .accessibilityHidden(true)
        }.frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
    }
    @ViewBuilder private func destination(_ part: HomePart) -> some View {
        switch part.id {
        case "spending":
            NavigationLink {
                InsightsScreen(report: store.result["report"])
            } label: {
                heading(part.label)
            }.accessibilityIdentifier("home.spending")
        case "recent":
            NavigationLink {
                TransactionRegister(period: store.result["period"])
            } label: {
                heading(part.label)
            }.accessibilityIdentifier("home.recent")
        case "balances":
            Button {
                tab = .accounts
            } label: {
                heading(part.label)
            }
        case "watch":
            Button {
                tab = .budget
            } label: {
                heading(part.label)
            }
        case "upcoming":
            NavigationLink {
                PlannedBills()
            } label: {
                heading(part.label)
            }
        case "goals":
            NavigationLink {
                PlanEnvelopes()
            } label: {
                heading(part.label)
            }
        case "reminders":
            NavigationLink {
                ReminderPreferences()
            } label: {
                heading(part.label)
            }
        default: Text(part.label).font(.headline).frame(minHeight: 44)
        }
    }
    // Approximate heights in rows so the default columns stay balanced
    // without measuring every transaction on each scroll.
    private func dashboardColumns(_ panels: [HomePart]) -> (left: [HomePart], right: [HomePart]) {
        var left = [HomePart](), right = [HomePart]()
        var difference = 6 // Opening chart on the left
        for panel in panels {
            let rows = panel.id == "balances" ? 3 : panel.size + (panel.id == "spending" ? 5 : 1)
            if difference >= 0 {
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
        VStack(spacing: 18) {
            ForEach(panels) { part in
                VStack(alignment: .leading, spacing: 10) {
                    destination(part).buttonStyle(.plain).padding(.top, -9)
                    widget(part)
                }.frame(maxWidth: .infinity, alignment: .leading).budgetSurface()
            }
        }
    }
    @ViewBuilder private func widget(_ part: HomePart) -> some View {
        switch part.id {
        case "spending": HomeSpending(count: part.size)
        case "balances":
            balances(store.result["homeBalances"])
        case "review":
            let rows = recent.filter { $0["review"].bool || $0["pending"].bool }
            if rows.isEmpty { Text("Nothing pending").foregroundStyle(Color("SupportingText")) }
            ForEach(Array(rows.prefix(part.size))) { row in
                NavigationLink {
                    TransactionDetail(entry: row)
                } label: {
                    TransactionRow(entry: row)
                }.buttonStyle(.plain)
            }
            NavigationLink("Transfer Matches") { TransferMatchesScreen() }.frame(minHeight: 44)
            NavigationLink("Pending & Duplicates") { MatchReview() }.frame(minHeight: 44)
        case "recent":
            let rows = Array(recent.prefix(part.size))
            if rows.isEmpty { Text("No transactions this period").foregroundStyle(Color("SupportingText")) }
            ForEach(rows) { row in
                if row.id != rows.first?.id { Divider() }
                NavigationLink {
                    TransactionDetail(entry: row)
                } label: {
                    TransactionRow(entry: row, showDate: true)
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
            ForEach(Array(store.result["envelope"]["rows"].array.prefix(part.size))) { row in
                LabeledContent(row["name"].string, value: store.money(row["balance"].int))
            }
        default:
            let items = reminders + visibleActivity(store)
            if items.isEmpty { Text("No reminders today").foregroundStyle(Color("SupportingText")) }
            ForEach(Array(items.prefix(part.size))) { row in Label(row["text"].string, systemImage: "bell") }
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

struct CashSummary: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @State private var selectedStart: String?
    var body: some View {
        let selected = result["trend"].array.first { $0["start"].string == selectedStart }
        let report = selected ?? result["report"]
        VStack(alignment: .leading, spacing: 15) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { numbers(report, horizontal: true) }
                VStack(alignment: .leading, spacing: 10) { numbers(report) }
            }
            if !result["trend"].array.allSatisfy({ $0["income"].int == 0 && $0["expenses"].int == 0 }) {
                Chart {
                    ForEach(result["trend"].array, id: \.self) { point in
                        ForEach(["income", "expenses"], id: \.self) { key in
                            BarMark(
                                x: .value("Period", String(point["start"].string)),
                                y: .value("Amount", units(point[key].int, result["currency"].string))
                            )
                            .position(by: .value("Series", key))
                            .foregroundStyle(key == "income" ? Color.accentColor : Color.orange)
                            .cornerRadius(4)
                            .opacity(selectedStart == nil || point["start"].string == selectedStart ? 1 : 0.32)
                            .accessibilityLabel("\(dayLabel(point["start"].string)), \(key)")
                            .accessibilityValue(store.money(point[key].int, result["currency"].string))
                        }
                    }
                }
                .chartXSelection(value: $selectedStart)
                .chartGesture { proxy in
                    SpatialTapGesture().onEnded { point in
                        proxy.selectXValue(at: point.location.x)
                    }
                }
                .accessibilityIdentifier("cash.chart")
                .chartYAxis(.hidden)
                .chartXAxis {
                    AxisMarks { value in
                        AxisValueLabel {
                            if let key = value.as(String.self) {
                                Text(
                                    dayDate(key).formatted(
                                        store.data["settings"]["schedule"]["unit"].string == "month"
                                            ? .dateTime.month(.abbreviated) : .dateTime.month(.narrow).day()))
                            }
                        }
                    }
                }.frame(height: 128)
                if let selected {
                    Button {
                        selectedStart = nil
                    } label: {
                        HStack {
                            Text(
                                "\(dayLabel(selected["start"].string)) – \(dayLabel(shifted(selected["end"].string, by: -1)))"
                            )
                            .font(.subheadline.weight(.medium))
                            Spacer()
                            Image(systemName: "xmark.circle.fill").symbolRenderingMode(.hierarchical)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.borderless).accessibilityHint("Clear chart selection").accessibilityIdentifier(
                        "cash.clearSelection")
                }
            }
        }.budgetSurface().onChange(of: result) { selectedStart = nil }
    }
    @ViewBuilder private func numbers(_ report: JSON, horizontal: Bool = false) -> some View {
        ForEach(["income", "expenses", "net"], id: \.self) { key in
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 4) {
                    if key != "net" {
                        Image(systemName: key == "income" ? "arrow.down.left" : "arrow.up.right").foregroundStyle(
                            key == "income" ? Color.accentColor : Color.orange)
                    }
                    Text(key.capitalized).foregroundStyle(Color("SupportingText"))
                }.font(.caption.weight(.medium))
                Text(store.money(report[key].int, result["currency"].string)).font(.subheadline.weight(.semibold))
                    .monospacedDigit()
            }.fixedSize(horizontal: horizontal, vertical: true)
                .accessibilityElement(children: .combine)
            if horizontal && key != "net" { Spacer(minLength: 0) }
        }
    }
}
private struct LayoutEditor: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dismiss) var dismiss
    @State var layout: HomeLayout
    var save: (HomeLayout) -> Void
    @State private var initial: HomeLayout?
    private var modified: Bool { initial != nil && layout != initial }
    var body: some View {
        NavigationStack {
            List {
                Section("Sections") {
                    ForEach($layout.widgets) { $item in
                        VStack {
                            Toggle(item.label, isOn: $item.visible).accessibilityIdentifier("home.show." + item.id)
                            if item.visible && item.id != "balances" {
                                Picker("Items", selection: $item.size) {
                                    ForEach([2, 4, 8, 12], id: \.self) { Text(String($0)) }
                                }.pickerStyle(.segmented)
                            }
                        }
                    }.onMove { layout.widgets.move(fromOffsets: $0, toOffset: $1) }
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
            }.environment(\.editMode, .constant(.active)).onAppear { if initial == nil { initial = layout } }
                .draftCancellation(modified: modified) { dismiss() }
                .navigationTitle("Customize Home").navigationBarTitleDisplayMode(.inline).toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") {
                            save(layout)
                            dismiss()
                        }.disabled(layout.needsSelection(store.planRows))
                    }
                }
        }.interactiveDismissDisabled(modified)
    }
}
