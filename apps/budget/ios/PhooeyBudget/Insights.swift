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
    // A nil start follows the household clock, including across midnight.
    var forecastStart: String?

    func range(today: String, budgetDates: JSON) -> JSON {
        if view == "Forecast" {
            let day = JSON.string(forecastStart ?? today)
            return ["start": day, "end": day]
        }
        return selection == "budgetPeriod" ? budgetDates : selection
    }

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
        ("quarter", "This Quarter"), ("last6", "Last 6 Months"), ("year", "This Year"),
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

    private var selectedRange: JSON { options.range(today: store.today, budgetDates: budgetDates) }
    private var cash: ReportCash { ReportCash(result: result, account: store.account) }

    private var forecastMenu: some View {
        let days = result["forecast"]["days"].array
        let first = days.first?["date"].string ?? store.today
        let last = days.last?["date"].string ?? first
        let dates = (dayDate(first)..<dayDate(last)).formatted(.interval.year().month(.abbreviated).day())
        return Menu {
            Picker("Forecast length", selection: $options.horizon) {
                ForEach([7, 14, 30, 60, 90, 180, 365], id: \.self) { Text("\($0) days").tag($0) }
            }
            Divider()
            Button("Start Today", systemImage: "calendar") { options.forecastStart = nil }
            Button("Choose Start Date…", systemImage: "calendar.badge.clock") { editingDates = true }
        } label: {
            rangeLabel(title: "\(horizon) days", subtitle: dates)
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Forecast length")
        .accessibilityValue("\(horizon) days")
        .accessibilityHint(dates)
        .accessibilityIdentifier("insights.horizon")
    }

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
            rangeLabel(title: title, subtitle: subtitle)
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Date Range")
        .accessibilityValue(failure == nil ? "\(title), \(subtitle)" : title)
        .accessibilityIdentifier("insights.range")
    }
    private func rangeLabel(title: String, subtitle: String) -> some View {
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
                        if view == "Forecast" { forecastMenu } else { dateMenu }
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
                        if view == "Net worth" { assetsLink }
                    }
                }
                if failure == nil {
                    switch view {
                    case "Spending":
                        spending(split ? .chart : .combined)
                    case "Cash flow": FlowReport(result: result)
                    case "Net worth":
                        WorthReport(result: result, cashStatus: cash, selection: $options.selection)
                    default:
                        if let message = cash.forecastIssue {
                            Section {
                                Text(message).foregroundStyle(Color.budgetMuted)
                                    .accessibilityIdentifier("insights.missingCash")
                                Button("Choose Account") { editing = true }
                            }
                        } else {
                            ForecastReport(result: result, estimated: cash == .estimated)
                        }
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
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if failure == nil && (view != "Forecast" || cash.forecastIssue == nil) {
                        Button("Export \(view) CSV", systemImage: "square.and.arrow.up") {
                            do {
                                let rows = try store.evaluate("reportCSV", [.string(view), store.data, result])
                                export = try ExportedReport(store.evaluate("encodeCSV", [rows]).string)
                                showExport = true
                            } catch { store.error = error.localizedDescription }
                        }
                    }
                    Link(destination: store.webPage("reports")) {
                        Label("Advanced Reports on the Web", systemImage: "arrow.up.right.square")
                    }
                } label: {
                    Label("Report options", systemImage: "ellipsis")
                }
                .accessibilityIdentifier("insights.tools")
            }
        }
        .refreshable { await store.refresh() }
        .task(
            id: JSON.array([selectedRange, filters, .int(horizon), .string(store.today), store.data["revision"]])
        ) { load() }
        .navigationDestination(isPresented: $editingDates) {
            if view == "Forecast" {
                let start = selectedRange["start"]
                CustomReportDates(report: ["start": start, "end": start], singleDay: true) {
                    options.forecastStart = $0["start"].string
                }
            } else {
                CustomReportDates(report: report) { selection = $0 }
            }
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
    let singleDay: Bool

    init(report: JSON, singleDay: Bool = false, apply: @escaping (JSON) -> Void) {
        self.singleDay = singleDay
        _start = State(initialValue: dayDate(report["start"].string))
        _end = State(initialValue: dayDate(report["end"].string))
        self.apply = apply
    }

    var body: some View {
        Form {
            Section {
                DatePicker("From", selection: $start, displayedComponents: .date)
                if !singleDay { DatePicker("Through", selection: $end, displayedComponents: .date) }
            } footer: {
                if !singleDay && end < start { Text("Choose an end date on or after the start date.") }
            }
        }
        .navigationTitle(singleDay ? "Forecast Start" : "Custom Date Range")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Apply") {
                    apply(["start": .string(isoDay(start)), "end": .string(isoDay(singleDay ? start : end))])
                    dismiss()
                }.disabled(!singleDay && end < start)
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

private struct ReportAmount: View {
    let title: String
    let value: String
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
            Text(value).font(.system(.largeTitle, design: .rounded, weight: .bold))
                .monospacedDigit().foregroundStyle(Color.budgetInk).lineLimit(2).minimumScaleFactor(0.75)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct FlowReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    private var report: JSON { result["report"] }
    private var code: String { result["currency"].string }

    private func net(_ row: JSON) -> String {
        let amount = row["net"].int
        return (amount > 0 ? "+" : "") + store.money(amount, code)
    }

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                ReportAmount(title: "Net cash flow", value: net(report))
                if !report["savingsRate"].isNull {
                    let rate = (report["savingsRate"].double / 100).formatted(.percent.precision(.fractionLength(1)))
                    Text("Savings rate \(rate)").font(.subheadline)
                        .foregroundStyle(report["net"].int < 0 ? Color.budgetNegative : Color.budgetPositive)
                }
            }.padding(.vertical, 6)
            comparison(report, items: report["transactions"].array)
        }
        if result["trend"].array.count > 1 {
            Section("By period") {
                ForEach(result["trend"].array.reversed(), id: \.self) { row in
                    DisclosureGroup {
                        comparison(row, items: report["transactions"].array.filter {
                            row["start"].string <= $0["date"].string && $0["date"].string < row["end"].string
                        })
                    } label: {
                        let start = dayDate(row["start"].string)
                        let last = dayDate(shifted(row["end"].string, by: -1))
                        LabeledContent(start == last ? dayLabel(row["start"].string)
                            : (start..<last).formatted(.interval.year().month(.abbreviated).day()), value: net(row))
                            .monospacedDigit()
                    }
                }
            }
        }
    }

    private func comparison(_ row: JSON, items: [JSON]) -> some View {
        let scale = max(abs(row["income"].int), abs(row["expenses"].int), 1)
        return ForEach(["income", "expense"], id: \.self) { type in
            let income = type == "income"
            let amount = row[income ? "income" : "expenses"].int
            let title = income ? "Income" : (amount < 0 ? "Net refunds" : "Expenses")
            let entries = items.filter { $0["type"].string == type }
            let label = VStack(alignment: .leading, spacing: 9) {
                LabeledContent {
                    Text(store.money(income ? amount : abs(amount), code))
                        .font(.system(.body, design: .rounded, weight: .semibold)).monospacedDigit()
                        .foregroundStyle(Color.budgetInk)
                } label: { Text(title) }
                GeometryReader { proxy in
                    Capsule().fill(Color.budgetMuted.opacity(0.1))
                        .overlay(alignment: .leading) {
                            Capsule().fill(income ? Color.budgetPositive : Color.accentColor)
                                .frame(width: proxy.size.width * CGFloat(abs(amount)) / CGFloat(scale))
                        }
                }
                .frame(height: 9).accessibilityHidden(true)
            }.padding(.vertical, 8)
            if entries.isEmpty {
                label
            } else {
                NavigationLink {
                    ReportItems(items: entries, title: title)
                } label: { label }
                .accessibilityIdentifier("insights.\(type)")
            }
        }
    }
}

struct BalancePoint: Identifiable {
    let id: String
    let amount: Int

    // The first forecast day is the engine's observation date. Trend ends are exclusive.
    static func snapshots(_ result: JSON) -> [(day: String, row: JSON)] {
        let asOf = result["forecast"]["days"][0]["date"].string
        return result["trend"].array.compactMap { row in
            guard row["start"].string <= asOf else { return nil }
            return (min(asOf, shifted(row["end"].string, by: -1)), row)
        }
    }

    // Never draw a continuous line across missing balances.
    static func recent(_ snapshots: [(day: String, row: JSON)], metric: String) -> [BalancePoint] {
        snapshots.reversed().prefix { !$0.row[metric].isNull }.reversed().map {
            BalancePoint(id: $0.day, amount: $0.row[metric].int)
        }
    }
}

private struct BalanceTrend: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.accessibilityReduceTransparency) private var opaque
    let points: [BalancePoint]
    let code: String
    var forecast = false

    var body: some View {
        let amounts = points.map(\.amount)
        if let first = points.first, let last = points.last,
           let low = amounts.min(), let high = amounts.max(), low < high {
            let padding = max(1, Double(high - low) * 0.12)
            let base = Double(low) - padding
            let style: InterpolationMethod = forecast ? .stepEnd : .linear
            VStack(spacing: 4) {
                Chart {
                    if low < 0 && high > 0 {
                        RuleMark(y: .value("Zero", 0.0)).foregroundStyle(Color.budgetMuted.opacity(0.5))
                            .lineStyle(StrokeStyle(dash: [4, 4]))
                    }
                    ForEach(points) { point in
                        let x = dayDate(point.id)
                        let y = Double(point.amount)
                        if !opaque {
                            AreaMark(x: .value("Date", x), yStart: .value("Base", base), yEnd: .value("Balance", y))
                                .interpolationMethod(style)
                                .foregroundStyle(LinearGradient(colors: [.accentColor.opacity(0.2), .clear],
                                                               startPoint: .top, endPoint: .bottom))
                                .accessibilityHidden(true)
                        }
                        LineMark(x: .value("Date", x), y: .value("Balance", y))
                            .interpolationMethod(style)
                            .lineStyle(StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                            .foregroundStyle(Color.accentColor)
                            .accessibilityLabel(dayLabel(point.id))
                            .accessibilityValue(store.money(point.amount, code))
                    }
                    PointMark(x: .value("Date", dayDate(last.id)), y: .value("Balance", Double(last.amount)))
                        .symbolSize(65).foregroundStyle(Color.accentColor).accessibilityHidden(true)
                }
                .chartYScale(domain: base...(Double(high) + padding))
                .chartXAxis(.hidden).chartYAxis(.hidden)
                .frame(height: 112)
                let sameYear = first.id.prefix(4) == last.id.prefix(4)
                HStack {
                    Text(sameYear ? dayDate(first.id).formatted(.dateTime.month(.abbreviated).day()) : dayLabel(first.id))
                    Spacer()
                    Text(sameYear ? dayDate(last.id).formatted(.dateTime.month(.abbreviated).day()) : dayLabel(last.id))
                }.font(.caption).foregroundStyle(Color.budgetMuted)
            }
        }
    }
}

private var assetsLink: some View {
    NavigationLink {
        WealthScreen()
    } label: {
        Label("Assets & Debt", systemImage: "building.columns.fill")
    }
}

// The engine returns balances scoped to the selected currency and account.
// Its cash total includes known balances only, so a zero total alone is ambiguous.
enum ReportCash {
    case noAccounts, incomplete, estimated, known

    init(result: JSON, account: (String) -> JSON) {
        var status = ReportCash.noAccounts
        for row in result["balances"].array {
            let source = account(row["accountId"].string)
            guard source.cashAccount, !source["archived"].bool else { continue }
            if row["balance"].isNull {
                self = .incomplete
                return
            }
            if !row["reconstructedFrom"].isNull { status = .estimated }
            else if status == .noAccounts { status = .known }
        }
        self = status
    }

    var forecastIssue: String? {
        switch self {
        case .noAccounts: "Choose a cash account to see a forecast."
        case .incomplete: "Some cash balances are missing on the start date. Choose a later date or another account."
        case .estimated, .known: nil
        }
    }

    var title: String {
        switch self {
        case .incomplete: "Partial cash balance"
        case .estimated: "Estimated cash balance"
        case .known, .noAccounts: "Cash balance"
        }
    }
}

private struct WorthReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    let cashStatus: ReportCash
    @Binding var selection: JSON
    private var code: String { result["currency"].string }

    var body: some View {
        let snapshots = BalancePoint.snapshots(result)
        Section {
            if let latest = snapshots.last {
                let worth = BalancePoint.recent(snapshots, metric: "netWorth")
                VStack(alignment: .leading, spacing: 8) {
                    if let last = worth.last {
                        ReportAmount(title: "Net worth on \(dayLabel(latest.day))", value: store.money(last.amount, code))
                        if let first = worth.first, worth.count > 1 {
                            let delta = last.amount - first.amount
                            let change = (delta > 0 ? "+" : "") + store.money(delta, code)
                            Text("\(change) since \(dayLabel(first.id))").font(.subheadline.weight(.medium))
                                .foregroundStyle(delta == 0 ? Color.budgetMuted : delta > 0 ? .budgetPositive : .budgetNegative)
                            BalanceTrend(points: worth, code: code)
                        }
                    } else {
                        Text("Net worth on \(dayLabel(latest.day))").font(.headline)
                        Text("Some balances or asset prices are missing. Home may show an estimate.")
                            .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                }.padding(.vertical, 6)
                let cash = BalancePoint.recent(snapshots, metric: "cash")
                if let last = cash.last {
                    let label = LabeledContent(cashStatus.title, value: store.money(last.amount, code)).monospacedDigit()
                    if cash.contains(where: { $0.amount != last.amount }) {
                        DisclosureGroup {
                            BalanceTrend(points: cash, code: code)
                        } label: { label }
                    } else { label }
                }
                if snapshots.count > 1 {
                    DisclosureGroup("Period balances") {
                        ForEach(snapshots.reversed(), id: \.day) { snapshot in
                            VStack(alignment: .leading, spacing: 5) {
                                Text(dayLabel(snapshot.day)).font(.subheadline.weight(.medium))
                                LabeledContent("Net worth", value: store.wealthMoney(snapshot.row["netWorth"], code))
                                LabeledContent("Cash", value: store.wealthMoney(snapshot.row["cash"], code))
                            }.monospacedDigit().padding(.vertical, 4)
                        }
                        Text("Cash includes known or estimated balances. A dash means no balance was available.")
                            .font(.footnote).foregroundStyle(Color.budgetMuted)
                    }
                } else if selection != "last6" {
                    Button("Last 6 Months", systemImage: "chart.xyaxis.line") { selection = "last6" }
                        .accessibilityIdentifier("insights.sixMonths")
                }
            }
            assetsLink
        }
    }
}

enum ForecastProjection {
    static func available(_ forecast: JSON) -> [String] {
        forecast["dailyAverage"].isNull ? ["scheduled", "budget"] : ["scheduled", "budget", "historical"]
    }
}

private struct ForecastReport: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let result: JSON
    let estimated: Bool
    @State private var scenario = "scheduled"
    private var forecast: JSON { result["forecast"] }
    private var code: String { result["currency"].string }

    var body: some View {
        let available = ForecastProjection.available(forecast)
        let projection = available.contains(scenario) ? scenario : "scheduled"
        let days = forecast["days"].array
        let events = forecast["events"].array
        Section {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                : AnyLayout(HStackLayout(spacing: 8))
            layout {
                Text("Projected cash").font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
                if !typeSize.isAccessibilitySize { Spacer() }
                Menu {
                    Picker("Projection", selection: $scenario) {
                        ForEach(available, id: \.self) { Text($0.capitalized) }
                    }
                    if !available.contains("historical") {
                        Text("Historical requires cash balances for three prior periods.")
                    }
                } label: {
                    HStack(spacing: 5) {
                        Text(projection.capitalized)
                        Image(systemName: "chevron.down").font(.caption.bold())
                    }.frame(minHeight: 44)
                }
                .accessibilityLabel("Projection").accessibilityValue(projection.capitalized)
                .accessibilityIdentifier("insights.projection")
            }.buttonStyle(.borderless).font(.subheadline.weight(.semibold)).listRowSeparator(.hidden)
            .onChange(of: available) {
                if !available.contains(scenario) { scenario = "scheduled" }
            }

            if let last = days.last {
                let points = days.map { BalancePoint(id: $0["date"].string, amount: $0[projection].int) }
                VStack(alignment: .leading, spacing: 8) {
                    Text(store.money(last[projection].int, code))
                        .font(.system(.largeTitle, design: .rounded, weight: .bold)).monospacedDigit()
                        .foregroundStyle(Color.budgetInk).lineLimit(2).minimumScaleFactor(0.75)
                    let label = estimated ? "Estimated starting cash" : "Starting cash"
                    Text("\(label) \(store.money(result["cash"].int, code))")
                        .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    BalanceTrend(points: points, code: code, forecast: true)
                }.padding(.bottom, 6)
                NavigationLink {
                    List {
                        ForEach(days, id: \.self) { day in
                            LabeledContent(dayLabel(day["date"].string), value: store.wealthMoney(day[projection], code))
                                .monospacedDigit()
                        }
                    }.navigationTitle("Daily Balances")
                } label: { Text("Daily Balances") }
                .accessibilityIdentifier("insights.daily")
            }
        }
        Section {
            ForEach(events, id: \.self) { row in
                LabeledContent {
                    Text(store.money(row["amount"].int, code))
                } label: {
                    Text(row["name"].string)
                    Text(dayLabel(row["date"].string))
                }
            }
            NavigationLink("Manage Schedule") { PlannedBills() }
        } header: {
            if !events.isEmpty { Text("Scheduled payments") }
        }
    }
}
