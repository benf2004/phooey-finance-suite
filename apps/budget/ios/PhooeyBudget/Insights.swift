import Charts
import SwiftUI
import UniformTypeIdentifiers

struct ExportedReport: FileDocument {
    static var readableContentTypes: [UTType] { [.commaSeparatedText] }
    var bytes: Data
    init(_ text: String) { bytes = Data(text.utf8) }
    init(configuration: ReadConfiguration) throws { bytes = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: bytes)
    }
}

// The Home report and the iPad tab share a selection. Spending card drill-downs
// use their own selection so inspecting a month never replaces the user's report.
@Observable final class ReportSelection {
    var filters: JSON = [:]
    var selection: JSON = "month"
    var view = "Spending"
    var payee = false
    var horizon = 30

    init(monthToDate day: String? = nil) {
        if let day {
            selection = ["start": .string(String(day.prefix(7)) + "-01"), "end": .string(day)]
        }
    }
}

struct InsightsScreen: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var options: ReportSelection
    private var filters: JSON {
        get { options.filters }
        nonmutating set { options.filters = newValue }
    }
    private var selection: JSON {
        get { options.selection }
        nonmutating set { options.selection = newValue }
    }
    private var view: String { options.view }
    private var payee: Bool { options.payee }
    private var horizon: Int { options.horizon }
    @State private var editingDates = false
    private let presets = [
        ("month", "This Month"), ("lastMonth", "Last Month"),
        ("quarter", "This Quarter"), ("year", "This Year"),
    ]

    init(report: JSON) {
        let state = ReportSelection()
        state.selection = ["start": report["start"], "end": report["end"]]
        _options = State(initialValue: state)
    }

    init(remembering options: ReportSelection = ReportSelection()) {
        _options = State(initialValue: options)
    }
    @State private var filtered: JSON = .null
    @State private var editing = false
    @State private var selected: JSON?
    @State private var wide = false
    private var split: Bool { wide && view == "Spending" && failure == nil }
    private func spending(_ content: SpendingReport.Content) -> SpendingReport {
        SpendingReport(
            compare: filters.object.isEmpty && report["start"] == store.result["report"]["start"]
                && report["end"] == store.result["report"]["end"],
            payee: $options.payee, selected: $selected, result: result, content: content)
    }
    @State private var export: ExportedReport?
    @State private var showExport = false
    @State private var failure: String?
    private var result: JSON { filtered.isNull ? store.result : filtered }
    private var report: JSON { result["report"] }
    private var budgetDates: JSON {
        let report = store.result["report"]
        return ["start": report["start"], "end": report["end"]]
    }

    private var selectedRange: JSON { selection == "budgetPeriod" ? budgetDates : selection }

    private var dateMenu: some View {
        let title = selection == "budgetPeriod" ? "Budget Period"
            : presets.first { $0.0 == selection.string }?.1 ?? "Custom"
        let dates = dayDate(report["start"].string)..<dayDate(report["end"].string)
        let subtitle = dates.formatted(.interval.year().month(.abbreviated).day())
        return Menu {
            ForEach(presets, id: \.0) { key, label in
                Button {
                    selection = .string(key)
                } label: {
                    if selection.string == key { Label(label, systemImage: "checkmark") }
                    else { Text(label) }
                }
            }
            if selection == "budgetPeriod" || (budgetDates != store.result["thisMonth"] && budgetDates != store.result["lastMonth"]) {
                Button {
                    selection = "budgetPeriod"
                } label: {
                    if selection == "budgetPeriod" { Label("Budget Period", systemImage: "checkmark") }
                    else { Text("Budget Period") }
                }
            }
            Button {
                editingDates = true
            } label: {
                if selection.string.isEmpty { Label("Custom…", systemImage: "checkmark") }
                else { Text("Custom…") }
            }
        } label: {
            HStack(spacing: 10) {
                if !typeSize.isAccessibilitySize { Image(systemName: "calendar") }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body.weight(.medium))
                    if failure == nil {
                        Text(subtitle).font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                Image(systemName: "chevron.down").font(.caption.weight(.semibold))
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Date Range")
        .accessibilityValue(failure == nil ? "\(title), \(subtitle)" : title)
        .accessibilityIdentifier("insights.range")
    }
    private var reports: [String] { ["Spending", "Cash flow", "Net worth", "Forecast"] }
    private var picker: some View {
        Picker("Report", selection: $options.view) {
            ForEach(reports, id: \.self) { option in Text(option) }
        }
    }
    var body: some View {
        HStack(spacing: 0) {
            List {
                Section {
                    let periodLayout =
                        typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                        : AnyLayout(HStackLayout(spacing: 6))
                    periodLayout {
                        dateMenu
                        Button {
                            editing = true
                        } label: {
                            Label("Accounts", systemImage: "wallet.bifold")
                                .font(.subheadline.weight(.medium))
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("insights.filter")
                    }.listRowSeparator(.hidden)
                    if typeSize >= .xxLarge {
                        picker.pickerStyle(.menu)
                    } else {
                        picker.pickerStyle(.segmented)
                    }
                    if !filters.object.isEmpty {
                        Button { filters = [:] } label: {
                            Label(scopeLabel, systemImage: "xmark.circle.fill").frame(minHeight: 44)
                        }
                        .accessibilityHint("Clear account and currency")
                        .accessibilityIdentifier("insights.clear")
                    }
                    if let failure {
                        Label(failure, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(Color.budgetNegative)
                        Button("Try Again", systemImage: "arrow.clockwise") { load() }
                    }
                }
                if failure == nil {
                    switch view {
                    case "Spending":
                        spending(split ? .chart : .combined)
                    case "Cash flow": FlowReport(result: result)
                    case "Net worth": WorthReport(result: result)
                    default: ForecastReport(result: result, horizon: $options.horizon)
                    }
                    Section {
                        Button("Export \(view) CSV", systemImage: "square.and.arrow.up") {
                            do {
                                let rows = try store.evaluate("reportCSV", [.string(view), store.data, result])
                                export = try ExportedReport(store.evaluate("encodeCSV", [rows]).string)
                                showExport = true
                            } catch { store.error = error.localizedDescription }
                        }
                    }
                }
                Section {
                    NavigationLink {
                        WealthScreen()
                    } label: {
                        Label("Assets & Debt", systemImage: "building.columns.fill")
                    }
                    Link(destination: URL(string: store.server.base + "/#reports")!) {
                        Label("Advanced Reports on the Web", systemImage: "arrow.up.right.square")
                    }
                }
            }
            .listSectionSpacing(16)
            if split {
                Divider()
                List { spending(.rows) }.listSectionSpacing(16)
            }
        }
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 740 && typeSize < .xxLarge
        } action: {
            wide = $0
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .navigationTitle("Insights")
        .refreshable { await store.refresh() }
        .task(
            id: JSON.array([selectedRange, filters, .int(horizon), .string(store.today), store.data["revision"]])
        ) { load() }
        .navigationDestination(isPresented: $editingDates) {
            CustomReportDates(report: report) { selection = $0 }
        }
        .sheet(isPresented: $editing) {
            ReportAccounts(filters: filters) { filters = $0 }
        }
        .navigationDestination(item: $selected) { item in
            ReportItems(item, in: report, payee: payee)
        }
        .fileExporter(
            isPresented: $showExport, document: export, contentType: .commaSeparatedText,
            defaultFilename: "Budget \(view)"
        ) { result in
            if case .failure(let error) = result { store.error = error.localizedDescription }
        }
    }
    private var scopeLabel: String {
        let id = filters["accountId"].string
        let account = id.isEmpty ? "" : store.account(id).planText("name", or: "Unavailable account")
        return [account, filters["currency"].string].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func load() {
        failure = nil
        var params = filters
        params["horizon"] = .int(horizon)
        do {
            filtered = try store.evaluate("calculateReport", [store.data, .string(store.today), selectedRange, params])
        } catch {
            failure = error.localizedDescription
        }
    }
}

private struct CustomReportDates: View {
    @Environment(\.dismiss) private var dismiss
    @State private var start: Date
    @State private var end: Date
    let apply: (JSON) -> Void

    init(report: JSON, apply: @escaping (JSON) -> Void) {
        _start = State(initialValue: dayDate(report["start"].string))
        _end = State(initialValue: dayDate(report["end"].string))
        self.apply = apply
    }

    var body: some View {
        Form {
            Section {
                DatePicker("From", selection: $start, displayedComponents: .date)
                DatePicker("Through", selection: $end, displayedComponents: .date)
            } footer: {
                if end < start { Text("Choose an end date on or after the start date.") }
            }
        }
        .navigationTitle("Custom Date Range")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Apply") {
                    apply(["start": .string(isoDay(start)), "end": .string(isoDay(end))])
                    dismiss()
                }.disabled(end < start)
            }
        }
        .navigationBarBackButtonHidden()
    }
}

private struct ReportAccounts: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var size
    let filters: JSON
    let apply: (JSON) -> Void
    @State private var search = ""

    private var accounts: [JSON] { store.data["accounts"].array.filter { !$0["excluded"].bool } }
    private var currencies: [String] {
        let assets = store.data["assets"].array
        let codes = Set((accounts + assets).map { $0["currency"].string })
        return [store.currency] + codes.subtracting(["", store.currency]).sorted()
    }

    private func option(_ name: String, id: String, currency: String) -> some View {
        let current = filters["currency"].string.isEmpty ? store.currency : filters["currency"].string
        let selected = current == currency && filters["accountId"].string == id
        return Button {
            var next: JSON = [:]
            if currency != store.currency { next["currency"] = .string(currency) }
            if !id.isEmpty { next["accountId"] = .string(id) }
            apply(next)
            dismiss()
        } label: {
            HStack {
                Label(name, systemImage: id.isEmpty ? "wallet.bifold" : "creditcard")
                    .foregroundStyle(Color.budgetInk)
                Spacer()
                if selected { Image(systemName: "checkmark").fontWeight(.semibold) }
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("insights.account." + currency + "." + id)
    }

    private var accountList: some View {
        List {
            let codes = currencies
            if !search.isEmpty && !accounts.contains(where: { $0["name"].string.localizedCaseInsensitiveContains(search) }) {
                ContentUnavailableView.search(text: search)
            }
            ForEach(codes, id: \.self) { code in
                let rows = accounts.filter {
                    $0["currency"].string == code &&
                        (search.isEmpty || $0["name"].string.localizedCaseInsensitiveContains(search))
                }
                if search.isEmpty || !rows.isEmpty {
                    Section {
                        if search.isEmpty { option("All Accounts", id: "", currency: code) }
                        ForEach(rows) { row in option(row["name"].string, id: row.id, currency: code) }
                    } header: {
                        if codes.count > 1 { Text(code) }
                    }
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                    .listRowBackground(Color.budgetCard)
                }
            }
        }
        .contentMargins(.top, 12, for: .scrollContent)
    }

    var body: some View {
        NavigationStack {
            Group {
                if accounts.count > 6 {
                    accountList.searchable(text: $search, prompt: "Find an account")
                } else {
                    accountList
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .navigationTitle("Accounts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .presentationDetents(size.isAccessibilitySize || currencies.count > 1 ? [.large] : [.medium, .large])
    }
}

private struct SpendingReport: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let compare: Bool
    @Binding var payee: Bool
    @Binding var selected: JSON?
    let result: JSON
    enum Content { case chart, rows, combined }
    let content: Content
    private var report: JSON { result["report"] }
    private var rows: [JSON] { report[payee ? "payees" : "categories"].array }
    private var slices: [JSON] { rows.filter { $0["amount"].int > 0 } }
    private func tint(_ item: JSON) -> Color {
        if payee { return Ledger.color(CategoryIcons.familyColor(item["name"].string) ?? "") ?? .accentColor }
        return store.categoryAppearance(store.category(item.id), on: report["start"].string).tint()
    }
    private var summary: some View {
        VStack(spacing: 4) {
            Text(selected?["name"].string ?? "Net spending").font(.subheadline).foregroundStyle(Color("SupportingText"))
                .multilineTextAlignment(.center)
            Text(store.money(selected?["amount"].int ?? report["expenses"].int, result["currency"].string))
                .font(.system(.title3, design: .rounded, weight: .bold))
                .monospacedDigit().minimumScaleFactor(0.8).lineLimit(2)
        }.accessibilityElement(children: .combine)
    }
    private var grouping: some View {
        Picker("Group by", selection: $payee) {
            Text("Categories").tag(false)
            Text("Payees").tag(true)
        }
    }
    @ViewBuilder private var chart: some View {
        if !slices.isEmpty {
            SpendingDonut(
                slices: slices, innerRadius: 0.73, selected: $selected, tint: tint,
                value: { store.money($0["amount"].int, result["currency"].string) }
            )
            .frame(height: typeSize.isAccessibilitySize ? 160 : (content == .chart ? 280 : 220))
            .accessibilityIdentifier("insights.spending.chart")
            .overlay {
                if typeSize < .xxLarge {
                    summary.frame(maxWidth: content == .chart ? 166 : 130, maxHeight: 104).allowsHitTesting(false)
                }
            }.padding(.vertical, 8).listRowSeparator(.hidden)
            if typeSize >= .xxLarge { summary.frame(maxWidth: .infinity) }
        } else if rows.isEmpty {
            ContentUnavailableView("No posted expenses", systemImage: "chart.pie",
                description: Text("Try another date range or change the filters."))
        }
    }
    var body: some View {
        if content == .chart {
            Section { chart }
        } else {
            breakdown
        }
    }
    @ViewBuilder private var breakdown: some View {
        let total = slices.reduce(0.0) { $0 + $1["amount"].double }
        Section {
            if content == .combined { chart }
            if typeSize >= .xxLarge {
                grouping.pickerStyle(.menu)
            } else {
                grouping.pickerStyle(.segmented)
            }
            ForEach(rows) { item in
                NavigationLink {
                    ReportItems(item, in: report, payee: payee)
                } label: {
                    let layout = typeSize >= .xxLarge
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                        : AnyLayout(HStackLayout(spacing: 10))
                    layout {
                        HStack(spacing: 8) {
                            Circle().fill(tint(item)).frame(width: 12, height: 12).accessibilityHidden(true)
                            Text(item["name"].string).fixedSize(horizontal: false, vertical: true)
                        }
                        if typeSize < .xxLarge { Spacer(minLength: 0) }
                        HStack(spacing: 10) {
                            if item["amount"].int > 0 && total > 0 {
                                Text((item["amount"].double / total).formatted(.percent.precision(.fractionLength(0))))
                                    .font(.subheadline).foregroundStyle(Color.budgetMuted)
                            }
                            Text(store.money(item["amount"].int, result["currency"].string))
                                .font(.subheadline.weight(.semibold)).foregroundStyle(Color.budgetInk)
                        }
                        .monospacedDigit().layoutPriority(1)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } footer: {
            if rows.contains(where: { $0["amount"].int < 0 }) {
                Text("Refunds reduce net spending. The chart and percentages use positive amounts.")
            }
        }
        if compare && !payee && !store.planRows.isEmpty {
            Section {
                DisclosureGroup("Compare Limits") {
                    ForEach(store.planRows, id: \.planLimitID) { row in
                        NavigationLink {
                            BudgetBreakdown(id: row.planLimitID, embedded: false, editing: .constant(false))
                        } label: {
                            LimitLine(item: row)
                        }
                        ForEach(row["limits"].array, id: \.self) { child in
                            NavigationLink {
                                SubcategoryDetail(ownerID: row.planLimitID, categoryID: child["categoryId"].string)
                            } label: {
                                LimitLine(item: child, nested: true)
                            }
                        }
                    }
                }
                PlanValue("Budget remaining", store.result["planned"]["remaining"].int)
                    .fontWeight(.semibold)
            }
        }
        Section {
            NavigationLink {
                ReportItems(items: report["transactions"].array, title: "Posted Activity")
            } label: {
                Text("Posted Activity")
            }
        }
    }

}

func spendingItems(_ item: JSON, in report: JSON, payee: Bool = false) -> [JSON] {
    report["transactions"].array.compactMap { row in
        guard row["type"] == "expense" else { return nil }
        if payee { return row["payee"].string == item.id ? row : nil }
        if row["splits"].array.isEmpty { return row["categoryId"].string == item.id ? row : nil }
        let parts = row["splits"].array.filter { $0["categoryId"].string == item.id }
        if parts.isEmpty { return nil }
        var copy = row
        copy["amount"] = .int(parts.reduce(0) { $0 + $1["amount"].int })
        return copy
    }
}

struct ReportItems: View {
    @Environment(BudgetStore.self) var store
    let items: [JSON]
    let title: String
    var body: some View {
        List {
            ForEach(items) { entry in
                NavigationLink {
                    TransactionDetail(entry: store.data["transactions"].array.first { $0.id == entry.id } ?? entry)
                } label: {
                    TransactionRow(entry: entry)
                }
            }
        }.accessibilityIdentifier("report.items").navigationTitle(title)
    }
}

extension ReportItems {
    init(_ slice: JSON, in report: JSON, payee: Bool = false) {
        self.init(items: spendingItems(slice, in: report, payee: payee), title: slice["name"].string)
    }
}

private struct FlowReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    var body: some View {
        Section {
            CashSummary(result: result).listRowInsets(EdgeInsets())
            if !result["report"]["savingsRate"].isNull {
                LabeledContent(
                    "Savings rate",
                    value: (result["report"]["savingsRate"].double / 100).formatted(
                        .percent.precision(.fractionLength(1))))
            }
            ForEach(["income", "expense"], id: \.self) { type in
                NavigationLink {
                    ReportItems(
                        items: result["report"]["transactions"].array.filter { $0["type"].string == type },
                        title: type.capitalized)
                } label: {
                    Text(type == "income" ? "Income" : "Expenses")
                }
            }
        }
        Section("Cash flow by period") {
            ForEach(result["trend"].array.reversed(), id: \.self) { row in
                DisclosureGroup {
                    ForEach(["income", "expenses", "net"], id: \.self) { key in
                        LabeledContent(key.capitalized, value: store.money(row[key].int, result["currency"].string))
                    }
                } label: {
                    LabeledContent(
                        dayLabel(row["start"].string), value: store.money(row["net"].int, result["currency"].string))
                }
            }
        }
    }
}

private struct WorthReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @State private var showCash = false

    var body: some View {
        let trend = result["trend"].array
        let hasCash = trend.contains { !$0["cash"].isNull }
        let cashOnly = hasCash && showCash
        let metric = cashOnly ? "cash" : "netWorth"
        let name = cashOnly ? "Cash balance" : "Net worth"
        Section("\(name) by period") {
            if hasCash {
                Picker("Chart balance", selection: $showCash) {
                    Text("Net worth").tag(false)
                    Text("Cash balance").tag(true)
                }.pickerStyle(.segmented)
            }
            Chart(trend.filter { !$0[metric].isNull }, id: \.self) { row in
                LineMark(
                    x: .value("Date", dayDate(row["start"].string)),
                    y: .value(name, units(row[metric].int, result["currency"].string))
                )
                .symbol(.circle).foregroundStyle(Color.accentColor)
                .accessibilityValue(store.money(row[metric].int, result["currency"].string))
            }.chartYScale(domain: .automatic(includesZero: false)).frame(height: 170)
            ForEach(trend.reversed(), id: \.self) { row in
                LabeledContent(
                    dayLabel(row["start"].string),
                    value: row[metric].isNull
                        ? "Unavailable" : store.money(row[metric].int, result["currency"].string))
            }
            if cashOnly {
                Text("Cash includes accounts with a known or estimated balance on that date.")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if trend.contains(where: { $0["netWorth"].isNull }) {
                Text("This report needs all included balances and asset prices. Home can show an estimate when an account has no history.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            NavigationLink("Review Assets & Debt") { WealthScreen() }
        }
    }
}

private struct ForecastReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @Binding var horizon: Int
    @State private var scenario = "scheduled"
    private var days: [JSON] { result["forecast"]["days"].array }
    private var code: String { result["currency"].string }
    var body: some View {
        Section("Forecast") {
            Picker("Horizon", selection: $horizon) {
                ForEach([7, 14, 30, 60, 90, 180, 365], id: \.self) { Text("\($0) days").tag($0) }
            }
            Picker("Projection", selection: $scenario) {
                ForEach(["scheduled", "budget", "historical"], id: \.self) { Text($0.capitalized) }
            }
            if let first = days.first { LabeledContent("Starting date", value: dayLabel(first["date"].string)) }
            LabeledContent("Starting cash", value: store.money(result["cash"].int, code))
            if days.contains(where: { !$0[scenario].isNull }) {
                Chart(days.filter { !$0[scenario].isNull }, id: \.self) { row in
                    LineMark(
                        x: .value("Day", dayDate(row["date"].string)), y: .value("Cash", units(row[scenario].int, code))
                    )
                    .interpolationMethod(.stepEnd).foregroundStyle(Color.accentColor)
                    .accessibilityValue(store.money(row[scenario].int, code))
                    RuleMark(y: .value("Zero", 0)).foregroundStyle(.secondary.opacity(0.2))
                }.chartYScale(domain: .automatic(includesZero: false)).frame(height: 172)
            } else {
                Text("Not enough history for this projection.").foregroundStyle(Color("SupportingText"))
            }
            DisclosureGroup("Daily Balances") {
                ForEach(days, id: \.self) { day in
                    LabeledContent(
                        dayLabel(day["date"].string),
                        value: day[scenario].isNull ? "Unavailable" : store.money(day[scenario].int, code))
                }
            }
        }
        Section("Scheduled payments") {
            ForEach(result["forecast"]["events"].array, id: \.self) { row in
                LabeledContent {
                    Text(store.money(row["amount"].int, code))
                } label: {
                    Text(row["name"].string)
                    Text(dayLabel(row["date"].string))
                }
            }
            NavigationLink("Manage Schedule") { PlannedBills() }
        }
    }
}
