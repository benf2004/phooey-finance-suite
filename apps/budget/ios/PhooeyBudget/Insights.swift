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

// Reports in the Insights tab share a selection. Spending card drill-downs
// use their own selection so inspecting a month never replaces the user's report.
@Observable final class ReportSelection {
    var filters: JSON = [:]
    var selection: JSON = "month"
    var view = "Spending"
    var payee = false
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
    @State private var editingDates = false
    private let presets = [
        ("month", "This Month"), ("lastMonth", "Last Month"),
        ("quarter", "This Quarter"), ("last6", "Last 6 Months"), ("last12", "Last 12 Months"), ("year", "This Year"),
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
    private var cash: ReportCash { ReportCash(result: result, account: store.account) }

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
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text(title).font(.subheadline.weight(.semibold))
                Image(systemName: "chevron.down").font(.caption.weight(.semibold))
            }
            .foregroundStyle(Color.budgetInk)
            .padding(.horizontal, 14).padding(.vertical, 9).budgetGlass(Capsule())
            if failure == nil {
                Text(subtitle).font(.footnote).foregroundStyle(Color.budgetMuted)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var reports: [String] { ["Spending", "Cash flow", "Net worth"] }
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
                                .font(.footnote.weight(.medium)).foregroundStyle(Color.budgetInk)
                                .padding(.horizontal, 12).padding(.vertical, 8)
                                .background(Color.budgetInk.opacity(0.05), in: Capsule())
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("insights.filter")
                    }
                    .listRowInsets(EdgeInsets(top: 3, leading: 0, bottom: 6, trailing: 0))
                    .listRowSeparator(.hidden).listRowBackground(Color.clear)
                    Group {
                        if typeSize >= .xxLarge {
                            picker.pickerStyle(.menu).labelsHidden()
                        } else {
                            picker.pickerStyle(.segmented)
                        }
                    }
                    .listRowInsets(EdgeInsets()).listRowBackground(Color.clear).listRowSeparator(.hidden)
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
                    default: EmptyView()
                    }
                }
            }
            .listSectionSpacing(12)
            .contentMargins(.top, 6, for: .scrollContent)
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
        .budgetScrollClearance(16)
        .navigationTitle(view)
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if failure == nil {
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
            id: JSON.array([selectedRange, filters, .bool(view == "Net worth"), .string(store.today), store.data["revision"]])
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
        do {
            filtered = try store.evaluate("calculateReport", [
                store.data, .string(store.today), selectedRange, filters, .bool(view == "Net worth"),
            ])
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
        .budgetPanel().navigationTitle("Custom Date Range")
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
            if typeSize >= .xxLarge { summary.frame(maxWidth: .infinity) }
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
                                LimitLine(item: child, nested: true, owner: row)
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
                TransactionLink(entry: store.data["transactions"].array.first { $0.id == entry.id } ?? entry) {
                    TransactionRow(entry: entry)
                }
            }
        }.budgetPanel().accessibilityIdentifier("report.items").navigationTitle(title)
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

private struct FlowChart: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let rows: [JSON]
    let code: String
    private var rowSpacing: Int {
        guard rows.count >= 2 else { return 0 }
        return Calendar(identifier: .gregorian).dateComponents(
            [.day], from: dayDate(rows[0]["start"].string), to: dayDate(rows[1]["start"].string)
        ).day ?? 0
    }

    var body: some View {
        let monthly = rowSpacing >= 25
        let labels = min(rows.count, size.isAccessibilitySize ? 3 : 6)
        let ticks = Set((0..<labels).map { i in
            let index = Int((Double(i * (rows.count - 1)) / Double(max(1, labels - 1))).rounded())
            return rows[index]["start"].string
        })
        VStack(alignment: .leading, spacing: 10) {
            CardHeading(title: "Income vs expenses", icon: "chart.bar.fill")
            Chart {
                ForEach(rows.indices, id: \.self) { i in
                    let row = rows[i]
                    let date = dayLabel(row["start"].string)
                    BarMark(x: .value("Period", row["start"].string), y: .value("Income", row["income"].double), width: .ratio(0.58))
                        .foregroundStyle(Color.budgetPositive).cornerRadius(3)
                        .accessibilityLabel("Income, " + date).accessibilityValue(store.money(row["income"].int, code))
                    BarMark(x: .value("Period", row["start"].string), y: .value("Expenses", -row["expenses"].double), width: .ratio(0.58))
                        .foregroundStyle(Color.budgetNegative).cornerRadius(3)
                        .accessibilityLabel("Expenses, " + date).accessibilityValue(store.money(row["expenses"].int, code))
                    LineMark(x: .value("Period", row["start"].string), y: .value("Net", row["net"].double))
                        .interpolationMethod(.monotone).foregroundStyle(Color.accentColor)
                        .accessibilityLabel("Net, " + date).accessibilityValue(store.money(row["net"].int, code))
                }
                RuleMark(y: .value("Zero", 0)).foregroundStyle(Color.budgetMuted.opacity(0.42)).accessibilityHidden(true)
            }
            .chartYAxis {
                AxisMarks(values: .automatic(desiredCount: 5)) { tick in
                    AxisGridLine().foregroundStyle(Color.budgetMuted.opacity(0.2))
                    if let value = tick.as(Double.self) {
                        AxisValueLabel {
                            Text(units(Int(value.rounded()), code), format: .currency(code: code)
                                .notation(.compactName).precision(.fractionLength(0...2)))
                        }
                    }
                }
            }
            .chartXAxis {
                AxisMarks { tick in
                    if let key = tick.as(String.self), ticks.contains(key) {
                        let day = dayDate(key)
                        AxisValueLabel {
                            Text(monthly ? day.formatted(.dateTime.month(.abbreviated)) :
                                    day.formatted(.dateTime.month(.defaultDigits).day()))
                        }
                    }
                }
            }
            .frame(height: 146).accessibilityIdentifier("insights.flowChart")
            let legend = size >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 14))
            legend {
                Label("Income", systemImage: "square.fill").foregroundStyle(Color.budgetPositive)
                Label("Expenses", systemImage: "square.fill").foregroundStyle(Color.budgetNegative)
                Label("Net", systemImage: "minus").foregroundStyle(Color.accentColor)
            }.font(.caption.weight(.medium)).frame(maxWidth: .infinity)
        }.padding(.vertical, 5)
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

    private func metric(_ label: String, _ value: String, _ tint: Color) -> some View {
        LabeledContent {
            Text(value).font(.headline.bold()).monospacedDigit().foregroundStyle(Color.budgetInk)
                .minimumScaleFactor(0.8)
        } label: {
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 2).fill(tint).frame(width: 8, height: 8)
                Text(label.uppercased()).font(.caption.weight(.semibold)).tracking(0.6)
                    .foregroundStyle(Color.budgetMuted)
            }
        }
    }

    var body: some View {
        Section {
            comparison(report, items: report["transactions"].array)
            metric("Net cash flow", net(report), .accentColor)
            if !report["savingsRate"].isNull {
                let rate = (report["savingsRate"].double / 100).formatted(.percent.precision(.fractionLength(0...1)))
                metric("Savings rate", rate, .accentColor)
            }
        }.listRowBackground(Color.budgetCard)
        let daily = result["dailyFlow"].array
        let series = daily.isEmpty ? result["trend"].array : daily
        if series.count > 1 {
            Section {
                FlowChart(rows: series, code: code)
            }.listRowBackground(Color.budgetCard)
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
        return ForEach(["income", "expense"], id: \.self) { type in
            let income = type == "income"
            let amount = row[income ? "income" : "expenses"].int
            let title = income ? "Income" : (amount < 0 ? "Net refunds" : "Expenses")
            let entries = items.filter { $0["type"].string == type }
            let label = metric(title, store.money(income ? amount : abs(amount), code),
                               income ? .budgetPositive : .budgetNegative)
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

struct BalancePoint: Identifiable, Equatable {
    let id: String
    let amount: Int

    // Trend ends are exclusive.
    static func snapshots(_ result: JSON) -> [(day: String, row: JSON)] {
        let asOf = result["asOf"].string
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
                let history = result["worthHistory"].array.map { (day: $0["day"].string, row: $0) }
                let worth = BalancePoint.recent(history, metric: "netWorth")
                if !worth.isEmpty {
                    let parts = history.suffix(worth.count).filter { !$0.row["assets"].isNull && !$0.row["debts"].isNull }
                    let breakdown = Dictionary(parts.map { ($0.day, $0.row) }, uniquingKeysWith: { _, last in last })
                    BalanceChart(title: "Net worth", points: worth, currency: code, identifier: "worth",
                                 breakdown: worth.count >= 4 && breakdown.count == worth.count ? breakdown : [:])
                        .padding(.vertical, 6)
                } else if latest.row["netWorth"].isNull {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Net worth on \(dayLabel(latest.day))").font(.headline)
                        Text("Some balances or asset prices are missing. Home may show an estimate.")
                            .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }.padding(.vertical, 6)
                }
                let cash = BalancePoint.recent(snapshots, metric: "cash")
                if let last = cash.last {
                    let label = LabeledContent(cashStatus.title, value: store.money(last.amount, code)).monospacedDigit()
                    if cash.count > 1 {
                        DisclosureGroup {
                            BalanceChart(title: cashStatus.title, points: cash, currency: code, identifier: "insights.cash")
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

struct InsightsMenu: View {
    @Environment(BudgetStore.self) private var store
    let show: (String) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                group("Reports")
                VStack(spacing: 0) {
                    report("Spending", detail: "Compare categories, payees and limits", icon: "chart.bar.fill")
                    report("Cash flow", detail: "See income, expenses and savings over time", icon: "arrow.up.arrow.down.circle.fill")
                    report("Net worth", detail: "Track changes in assets and debt", icon: "chart.line.uptrend.xyaxis")
                    MenuDestination(title: "Pivot", detail: "Compare spending by account, category or month", icon: "tablecells.fill") {
                        PivotReport()
                    }
                }.padding(.vertical, 6).budgetSurface(padding: 0)
                group("Assets and investments").padding(.top, 12)
                VStack(spacing: 0) {
                    MenuDestination(title: "Assets & Debt", detail: "Review holdings, accounts and loans", icon: "chart.pie.fill") {
                        WealthScreen()
                    }
                    MenuDestination(title: "Prices & Rates", detail: "Update valuations and exchange rates", icon: "dollarsign.circle.fill") {
                        PriceBook(day: store.today)
                    }
                }.padding(.vertical, 6).budgetSurface(padding: 0)
            }
            .frame(maxWidth: 680).padding(.horizontal, 20).padding(.vertical, 16)
            .frame(maxWidth: .infinity)
        }
        .background(Color.budgetCanvas)
        .budgetScrollClearance()
        .navigationTitle("Insights").toolbarTitleDisplayMode(.inlineLarge)
    }

    private func group(_ title: String) -> some View {
        Text(title.uppercased()).font(.footnote.weight(.semibold)).tracking(0.6)
            .foregroundStyle(Color.budgetMuted).padding(.leading, 4).accessibilityAddTraits(.isHeader)
    }

    private func report(_ name: String, detail: String, icon: String) -> some View {
        Button { show(name) } label: {
            DestinationRow(title: name, detail: detail, icon: icon)
        }.buttonStyle(.plain)
    }
}

private struct PivotReport: View {
    @Environment(BudgetStore.self) private var store
    @State private var filters: JSON = [:]
    @State private var period = "last6"
    @State private var result: JSON = .null
    @State private var failure: String?

    var body: some View {
        Group {
            if let failure {
                ContentUnavailableView {
                    Label("Couldn’t load spending", systemImage: "tablecells")
                } description: { Text(failure) } actions: {
                    Button("Reset Filters") { filters = [:] }
                }
            } else if result.isNull {
                ProgressView()
            } else {
                SpendingPivot(result: result, filters: $filters)
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Picker("Period", selection: $period) {
                    Text("This month").tag("month")
                    Text("Last month").tag("lastMonth")
                    Text("This quarter").tag("quarter")
                    Text("Last 6 months").tag("last6")
                    Text("This year").tag("year")
                }.pickerStyle(.menu)
            }
        }
        .task(id: JSON.array([store.data["revision"], .string(store.today), .string(period), filters])) {
            do {
                result = try store.evaluate("calculateReport", [store.data, .string(store.today), .string(period), filters])
                failure = nil
            } catch { failure = error.localizedDescription }
        }
    }
}
