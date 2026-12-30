import SwiftUI
import ImageIO

struct BudgetMerchantIcon: View {
    @Environment(BudgetStore.self) private var store
    let name: String
    let size: CGFloat

    var automaticOnly = false
    static func cacheScope(_ scope: String, domain: String) -> String {
        // Keep existing automatic icons offline, even across the upgrade.
        domain.isEmpty ? scope : scope + "\u{0}website:" + domain
    }

    private static let prefix = "data:image/png;base64,"
    static func decode(_ value: String) -> UIImage? {
        guard value.hasPrefix(prefix), value.utf8.count <= 24576,
              let bytes = Data(base64Encoded: String(value.dropFirst(prefix.count))) else { return nil }
        return UIImage(data: bytes)
    }
    static func thumbnail(_ bytes: Data) -> String? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 64]
        guard !bytes.isEmpty, let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        let png = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: format).pngData { _ in
            let w = CGFloat(cg.width), h = CGFloat(cg.height)
            UIImage(cgImage: cg).draw(in: CGRect(x: (64-w)/2, y: (64-h)/2, width: w, height: h))
        }
        let value = prefix + png.base64EncodedString()
        return value.utf8.count <= 24576 ? value : nil
    }
    var body: some View {
        let payee = store.data["payees"].array.first { $0["name"].string == name }
        let domain = payee?["domain"].string ?? ""
        if !automaticOnly, let image = Self.decode(payee?["customIcon"].string ?? "") {
            Image(uiImage: image).resizable().scaledToFit().frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: size * 0.24)).accessibilityHidden(true)
        } else {
            let scope = Self.cacheScope(store.scope, domain: domain)
            MerchantIcon(label: name, scope: scope, size: size) {
                guard store.online, store.session["merchantIcons"].bool else { throw URLError(.notConnectedToInternet) }
                let reply = try await store.request("/merchant-icons", method: "POST", body: ["names": [.string(name)]])
                return reply["icons"].array.first?.string
            } fetch: { id in
                let reply = try await store.request("/merchant-icons/" + id + "?json=1")
                guard let data = Data(base64Encoded: reply["data"].string) else { throw URLError(.cannotDecodeContentData) }
                return data
            }
            .id(store.refreshedMerchantIcons[MerchantCache.key(scope: scope, label: name)])
        }
    }
}

private struct TransactionSymbol: View {
    @Environment(BudgetStore.self) private var store
    let entry: JSON
    var size: CGFloat

    var body: some View {
        let transfer = entry.ledgerType == "transfer"
        let split = !entry["splits"].array.isEmpty
        let category = store.category(entry["categoryId"].string)
        let label = entry["payee"].string.ledgerTrim
        let saved = store.data["payees"].array.first {
            $0.id == entry["payeeId"].string || $0["name"].string.caseInsensitiveCompare(label) == .orderedSame
                || $0["aliases"].array.contains { $0.string.caseInsensitiveCompare(label) == .orderedSame }
        }
        if !transfer && !label.isEmpty && (store.session["merchantIcons"].bool || !store.online || saved?["customIcon"].string.isEmpty == false) {
            BudgetMerchantIcon(name: saved?["name"].string ?? label, size: size)
        } else if !transfer && !split && !category.isNull {
            CategoryIcon(category: category, size: size, date: entry["date"].string)
        } else {
            let tint = transfer ? Color.budgetInk : Color.budgetMuted
            let icon = transfer ? "arrow.left.arrow.right" : split ? "arrow.triangle.branch" : "tag"
            Image(systemName: icon)
                .font(.system(size: size * 0.44, weight: .medium))
                .frame(width: size, height: size)
                .foregroundStyle(tint)
                .background(tint.opacity(0.1), in: Circle())
                .accessibilityHidden(true)
        }
    }
}

private struct SignedAmount: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.budgetPreferenceRevision) private var preferences
    let amount: Int
    let currency: String
    var neutral = false
    var includeCode = false
    var isDailyNet = false
    private var tint: Color {
        if isDailyNet { return .budgetMuted }
        if neutral || amount == 0 { return .budgetInk }
        return amount > 0 ? .budgetPositive : .budgetNegative
    }

    var body: some View {
        let _ = preferences
        let value = store.money(amount, currency.isEmpty ? store.currency : currency)
        let code = includeCode && !value.contains(currency) ? " \(currency)" : ""
        let direction = amount == 0 ? "" : amount > 0 ? "Inflow, " : "Outflow, "
        let prefix = isDailyNet ? "Net " : ""
        Text(prefix + (amount > 0 ? "+" : "") + value + code)
            .accessibilityLabel(direction + value + code)
            .monospacedDigit()
            .foregroundStyle(tint)
            .minimumScaleFactor(0.75)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct TransactionRow: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.budgetPreferenceRevision) private var preferences
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 40
    let entry: JSON
    var visibleAmount: Int? = nil
    var showDate = true
    var showOriginal = false
    private var status: String {
        [
            entry["transferOrigin"]["automatic"].bool ? "Linked automatically" : "",
            entry["pending"].bool ? "Pending" : "", entry["review"].bool ? "Needs review" : "",
            entry["excluded"].bool ? "Excluded" : "", entry.ledgerType == "refund" ? "Refund" : "",
        ]
        .filter { !$0.isEmpty }.joined(separator: " · ")
    }
    private var date: String {
        let key = entry["date"].string
        guard !key.isEmpty else { return "" }
        if key.prefix(4) != store.today.prefix(4) { return dayLabel(key) }
        return dayDate(key).formatted(.dateTime.month(.abbreviated).day())
    }
    private var category: String {
        if entry.ledgerType == "transfer" { return "Transfer" }
        if !entry["splits"].array.isEmpty { return "Split" }
        if entry.isUncategorizedExpense { return "Uncategorized" }
        return store.category(entry["categoryId"].string)["name"].string
    }
    private var title: String {
        let name = entry["payee"].string.ledgerTrim
        return name.isEmpty ? entry.ledgerType.capitalized : name
    }
    private func description(_ account: String) -> some View {
        let metadata = [category, account].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(.body.weight(.semibold))
                .foregroundStyle(Color.budgetInk)
                .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
            if showOriginal, !entry["rawPayee"].string.isEmpty, entry["rawPayee"] != entry["payee"] {
                Text("Original · \(entry["rawPayee"].string)")
                    .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    .accessibilityLabel("Original payee \(entry["rawPayee"].string)")
            }
            if !metadata.isEmpty {
                Group {
                    if textSize.isAccessibilitySize || account.isEmpty || entry.ledgerType == "transfer"
                        || !entry["splits"].array.isEmpty {
                        Text(metadata)
                    } else {
                        ViewThatFits(in: .horizontal) {
                            Text(metadata).fixedSize()
                            Text(metadata).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .font(.subheadline)
                .foregroundStyle(Color.budgetMuted)
                .accessibilityLabel(metadata)
            }
            if !status.isEmpty {
                Text(status).font(.footnote.weight(.medium)).foregroundStyle(Color.budgetMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    var body: some View {
        let account = store.account(entry["accountId"].string)
        let amount = visibleAmount ?? entry["amount"].int
        let _ = preferences
        let compact = preferenceValue(store, "density") == "compact"
        let stacked = textSize >= .xxLarge || amount.magnitude >= 100_000_000
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 5))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 10))
        HStack(spacing: 12) {
            if !textSize.isAccessibilitySize {
                TransactionSymbol(entry: entry, size: compact ? 32 : iconSize)
            }
            layout {
                description(account["name"].string)
                VStack(alignment: stacked ? .leading : .trailing, spacing: 3) {
                    SignedAmount(
                        amount: amount, currency: account["currency"].string,
                        neutral: entry.ledgerType == "transfer")
                        .font(.body.weight(.semibold))
                    if showDate && !date.isEmpty {
                        Text(date)
                            .font(.subheadline)
                            .foregroundStyle(Color.budgetMuted)
                            .accessibilityLabel(dayLabel(entry["date"].string))
                    }
                }
                .layoutPriority(1)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, compact ? 1 : 6)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct TransactionDetail: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let entry: JSON
    @State private var editing = false
    @State private var finding: TransferRequest?
    @State private var renaming: TransferPair?
    @State private var duplicate = false
    @State private var trash = false
    @State private var posting = false
    @State private var error: String?
    @State private var base: JSON = .null
    private var rows: [JSON] { store.data["transactions"].array }
    private var row: JSON { rows.first(where: { $0.id == entry.id }) ?? entry }
    private var unit: String { store.account(row["accountId"].string)["currency"].string }
    private var related: [JSON] {
        let row = self.row
        return rows.filter { t in
            guard t.id != row.id else { return false }
            return (!row["paymentId"].isNull && t["paymentId"] == row["paymentId"])
                || t["refundOf"].string == row.id || row["refundOf"].string == t.id
        }
    }
    private var canChange: Bool {
        store.canEdit && store.online && rows.contains(where: { $0.id == entry.id })
    }
    private var summary: some View {
        let amount = row["amount"].int
        let status = [
            row["pending"].bool ? "Pending" : "", row["review"].bool ? "Needs review" : "",
            row["excluded"].bool ? "Excluded" : "",
        ].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(spacing: 8) {
            TransactionSymbol(entry: row, size: 54)
            if !row["payee"].string.ledgerTrim.isEmpty {
                Text(row["payee"].string).font(.title3.weight(.semibold)).foregroundStyle(Color.budgetInk)
            }
            SignedAmount(amount: amount, currency: unit, neutral: row.ledgerType == "transfer")
                .font(.system(.largeTitle, design: .rounded, weight: .bold))
            Text("\(row.ledgerType.capitalized) · \(dayLabel(row["date"].string))")
                .font(.subheadline).foregroundStyle(Color.budgetMuted)
            if !status.isEmpty {
                Text(status).font(.subheadline.weight(.medium))
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
    private func detailField(_ title: String, value: String) -> some View {
        LabeledContent(title) {
            Text(value).foregroundStyle(Color.budgetInk).multilineTextAlignment(.trailing)
        }
    }
    var body: some View {
        List {
            Section {
                summary
            }
            .listRowBackground(Color.clear)
            Section {
                detailField("Account", value: store.account(row["accountId"].string)["name"].string)
                if row["splits"].array.isEmpty && row["type"].string != "transfer" {
                    let name = store.category(row["categoryId"].string)["name"].string
                    detailField("Category", value: name.isEmpty ? "Uncategorized" : name)
                }
                if unit != store.currency {
                    detailField("Base amount", value: base.isNull ? "Rate unavailable" : store.money(base.int))
                }
                if !row["originalAmount"].isNull {
                    detailField(
                        "Original amount", value: store.money(row["originalAmount"].int, row["originalCurrency"].string)
                    )
                }
                if !row["tags"].array.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Tags")
                        TagChips(names: row["tags"].array.map(\.string))
                    }
                }
                if !row["note"].string.isEmpty { Text(row["note"].string).textSelection(.enabled) }
            }
            if !row["splits"].array.isEmpty {
                Section("Splits") {
                    ForEach(Array(row["splits"].array.enumerated()), id: \.offset) { _, part in
                        VStack(alignment: .leading, spacing: 4) {
                            detailField(
                                store.category(part["categoryId"].string)["name"].string,
                                value: store.money(part["amount"].int, unit))
                            if !part["note"].string.isEmpty { Text(part["note"].string).font(.subheadline) }
                            TagChips(names: part["tags"].array.map(\.string))
                        }
                    }
                }
            }
            if rows.contains(where: { $0.id == entry.id }) {
                TransferSections(finding: $finding, entry: row, rename: { renaming = $0 })
            }
            let keys = ["rawPayee", "groupId", "source", "method", "time", "location", "reference", "occurrence"]
                .filter { !row[$0].string.isEmpty && ($0 != "rawPayee" || row[$0] != row["payee"]) }
            let link = URL(string: row["url"].string).flatMap { url in
                ["http", "https"].contains(url.scheme?.lowercased() ?? "") ? url : nil
            }
            if !keys.isEmpty || link != nil {
                Section {
                    ForEach(keys, id: \.self) { key in
                        let labels = [
                            "rawPayee": "Original payee", "groupId": "Group", "occurrence": "Scheduled payment",
                        ]
                        let billID = row[key].string.components(separatedBy: ":").first
                        let bill = store.data["bills"].array.first { $0.id == billID }
                        let value = key == "occurrence" ? bill?["name"].string ?? "Matched" : row[key].string
                        detailField(labels[key] ?? key.capitalized, value: value).textSelection(.enabled)
                    }
                    if let link { Link(link.absoluteString, destination: link) }
                }
            }
            if !related.isEmpty {
                Section("Linked transactions") {
                    ForEach(related) { other in
                        NavigationLink {
                            TransactionDetail(entry: other)
                        } label: {
                            TransactionRow(entry: other)
                        }
                    }
                }
            }
            if canChange {
                Section {
                    if row["transferId"].isNull && row["pending"].bool {
                        Button("Mark as Posted", systemImage: "checkmark.circle") { posting = true }
                    }
                    if row["type"].string != "transfer" {
                        Button("Duplicate", systemImage: "doc.on.doc") { duplicate = true }
                    }
                    Button("Move to Trash", systemImage: "trash", role: .destructive) { trash = true }
                }
                .disabled(store.busy)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .listSectionSpacing(16)
        .contentMargins(.bottom, 60, for: .scrollContent)
        .navigationTitle("Transaction")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canChange && row["transferId"].isNull {
                ToolbarItem(placement: .primaryAction) {
                    Button("Edit") { editing = true }
                        .accessibilityLabel("Edit Transaction")
                        .accessibilityIdentifier("transaction.edit").disabled(store.busy)
                }
            }
        }
        .task(id: row) {
            if unit != store.currency { base = (try? store.evaluate("baseValue", [store.data, row])) ?? .null }
        }
        .sheet(item: $finding) { TransferPicker(request: $0) }
        .sheet(item: $renaming) { TransferPayeeEditor(pair: $0, entry: row) }
        .sheet(isPresented: $editing) { TransactionEditor(entry: row) }
        .sheet(isPresented: $duplicate) { TransactionEditor(prefill: row) }
        .confirmationDialog("Move to Trash?", isPresented: $trash, titleVisibility: .visible) {
            Button("Move to Trash", role: .destructive) {
                save(["kind": "trashRows", "ids": [.string(row.id)]], close: true)
            }
        } message: {
            if !row["transferId"].isNull {
                Text("This includes both sides of the transfer.")
            } else if !row["paymentId"].isNull {
                Text("All contributions move to the trash.")
            }
        }
        .confirmationDialog(
            "Include this pending transaction in your balance?", isPresented: $posting, titleVisibility: .visible
        ) {
            Button("Mark as Posted") { save(["kind": "resolvePending", "id": .string(row.id)]) }
        }
        .ledgerError($error)
    }
    private func save(_ action: JSON, close: Bool = false) {
        Task {
            do {
                try await store.save(action)
                if close { dismiss() }
            } catch { self.error = error.localizedDescription }
        }
    }
}

private extension JSON {
    var isUncategorizedExpense: Bool {
        self["type"].string == "expense" && self["categoryId"].string.isEmpty && self["splits"].array.isEmpty
    }
}

struct RegisterFilter: Equatable {
    var account = "", category = "", status = "", currency = "", type = "", start = "", end = ""
    var hasFilters: Bool { self != RegisterFilter() }

    mutating func setDates(_ dates: JSON) {
        start = dates["start"].string
        end = dates["end"].string
    }

    func matchesDates(_ dates: JSON) -> Bool {
        start == dates["start"].string && end == dates["end"].string
    }

    static func period(_ period: JSON) -> RegisterFilter {
        RegisterFilter(start: period["start"].string, end: shifted(period["end"].string, by: -1))
    }

    var validDates: Bool { start.isEmpty || end.isEmpty || start <= end }
    var dateLabel: String {
        if start.isEmpty { return end.isEmpty ? "All Dates" : "Through \(dayLabel(end))" }
        if end.isEmpty { return "From \(dayLabel(start))" }
        return "\(dayLabel(start)) – \(dayLabel(end))"
    }

    func amount(_ row: JSON) -> Int? {
        if category.isEmpty { return row["amount"].int }
        if category == "uncategorized" {
            return row.isUncategorizedExpense ? row["amount"].int : nil
        }
        if row["splits"].array.isEmpty { return row["categoryId"].string == category ? row["amount"].int : nil }
        let selected = row["splits"].array.filter { $0["categoryId"].string == category }
        return selected.isEmpty ? nil : selected.reduce(0) { $0 + $1["amount"].int }
    }
    func accepts(_ row: JSON) -> Bool {
        if !account.isEmpty && row["accountId"].string != account { return false }
        if !type.isEmpty && row.ledgerType != type { return false }
        if !start.isEmpty && row["date"].string < start { return false }
        if !end.isEmpty && row["date"].string > end { return false }
        if status == "Pending" && !row["pending"].bool { return false }
        if status == "Posted" && row["pending"].bool { return false }
        if status == "Needs review" && !row["review"].bool { return false }
        if status == "Excluded" && !row["excluded"].bool { return false }
        return amount(row) != nil
    }
}

// The rows are already sorted. Keep that order, and total only the amounts
// shown (a category filter can select a subset of a split purchase).
struct RegisterDay: Identifiable {
    let id: String
    private(set) var rows = [JSON]()
    private(set) var net = [String: Int]()

    static func sections(rows: [JSON], currency: (JSON) -> String, amount: (JSON) -> Int) -> [RegisterDay] {
        var days = [RegisterDay]()
        var indices = [String: Int]()
        for row in rows {
            let date = row["date"].string
            let index = indices[date] ?? days.count
            if index == days.count {
                indices[date] = index
                days.append(RegisterDay(id: date))
            }
            days[index].rows.append(row)
            days[index].net[currency(row), default: 0] += amount(row)
        }
        return days
    }
}

private struct RegisterDayHeader: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @ScaledMetric(relativeTo: .body) private var disclosureInset: CGFloat = 22
    let day: RegisterDay
    let selecting: Bool
    private var date: String {
        if day.id == store.today { return "Today" }
        if day.id == shifted(store.today, by: -1) { return "Yesterday" }
        if day.id.prefix(4) != store.today.prefix(4) { return dayLabel(day.id) }
        return dayDate(day.id).formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    var body: some View {
        let layout = size >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
        layout {
            Text(date)
                .font(.headline)
                .foregroundStyle(Color.budgetInk)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(dayLabel(day.id))
            VStack(alignment: size >= .xxLarge ? .leading : .trailing, spacing: 2) {
                ForEach(day.net.keys.sorted(), id: \.self) { unit in
                    SignedAmount(
                        amount: day.net[unit] ?? 0, currency: unit, includeCode: day.net.count > 1, isDailyNet: true
                    )
                    .font(.subheadline.weight(.semibold))
                }
            }
            .padding(.trailing, selecting || size >= .xxLarge ? 0 : disclosureInset)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Net of displayed transactions")
            .accessibilityValue(
                day.net.keys.sorted().map { store.money(day.net[$0] ?? 0, $0) + " " + $0 }.joined(separator: ", ")
            )
        }
        .textCase(nil)
        .padding(.bottom, 2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("transactions.day." + day.id)
    }
}

private enum RegisterTool: Hashable {
    case templates, review, history, trash, files, transfers
}

struct TransactionRegister: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @State private var filter: RegisterFilter
    @State private var search = ""
    @State private var readingInset: CGFloat?
    @State private var tool: RegisterTool?
    @State private var filtering = false
    @State private var sort = "Newest"
    @State private var adding = false
    @State private var selecting = false
    @State private var selected = Set<String>()
    @State private var batch = false
    @State private var categorize: JSON?
    private var refunded: Set<String> {
        Set(store.data["transactions"].array.compactMap { $0["refundOf"].isNull ? nil : $0["refundOf"].string })
    }
    @State private var deleting = false
    @State private var error: String?
    init(accountID: String = "") { _filter = State(initialValue: RegisterFilter(account: accountID)) }
    init(period: JSON) { _filter = State(initialValue: .period(period)) }

    private var activeFilters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack {
                if !filter.category.isEmpty {
                    removeFilter(store.planCategoryLabel(filter.category), $filter.category)
                }
                if !filter.start.isEmpty || !filter.end.isEmpty {
                    Button {
                        filter.start = ""
                        filter.end = ""
                    } label: {
                        Label(filter.dateLabel, systemImage: "xmark.circle.fill")
                    }
                    .accessibilityLabel("All Dates")
                    .accessibilityValue(filter.dateLabel)
                    .accessibilityIdentifier("register.allDates")
                }
                if !filter.account.isEmpty {
                    removeFilter(store.account(filter.account)["name"].string, $filter.account)
                }
                if !filter.status.isEmpty { removeFilter(filter.status, $filter.status) }
                if !filter.type.isEmpty { removeFilter(filter.type.capitalized, $filter.type) }
                if !filter.currency.isEmpty { removeFilter(filter.currency, $filter.currency) }
            }.buttonStyle(.bordered).controlSize(.large).font(.subheadline)
        }.listRowBackground(Color.clear).listRowInsets(EdgeInsets())
    }

    private func removeFilter(_ name: String, _ value: Binding<String>) -> some View {
        Button(name, systemImage: "xmark.circle.fill") { value.wrappedValue = "" }
            .accessibilityLabel("Remove \(name) filter")
    }

    private func matches(_ filter: RegisterFilter) -> [JSON] {
        let text = search.ledgerTrim
        return store.data["transactions"].array.filter { row in
            guard filter.accepts(row) else { return false }
            if !filter.currency.isEmpty && currency(for: row) != filter.currency {
                return false
            }
            if text.isEmpty { return true }
            let categories = (row["splits"].array + [row]).map {
                store.category($0["categoryId"].string)["name"].string
            }
            let fields = ["payee", "rawPayee", "note", "groupId", "reference", "location"].map { row[$0].string }
            return (categories + fields + [row["tags"].ledgerText]).contains {
                $0.localizedCaseInsensitiveContains(text)
            }
        }
    }
    private var rows: [JSON] {
        let filtered = matches(filter)
        switch sort {
        case "Oldest": return filtered.sorted { $0["date"].string < $1["date"].string }
        case "Payee":
            return filtered.sorted {
                $0["payee"].string.localizedStandardCompare($1["payee"].string) == .orderedAscending
            }
        case "Amount": return filtered.sorted { (filter.amount($0) ?? 0) > (filter.amount($1) ?? 0) }
        default: return filtered.sorted { $0["date"].string > $1["date"].string }
        }
    }
    private func currency(for row: JSON) -> String {
        let code = store.account(row["accountId"].string)["currency"].string
        return code.isEmpty ? store.currency : code
    }

    @ViewBuilder private func registerRows(_ rows: [JSON], linked: Set<String>, showDate: Bool) -> some View {
        ForEach(rows) { row in
            let transaction = TransactionRow(entry: row, visibleAmount: filter.amount(row), showDate: showDate)
            if selecting {
                Button {
                    if !selected.insert(row.id).inserted { selected.remove(row.id) }
                } label: {
                    HStack {
                        Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(Color.accentColor)
                            .accessibilityHidden(true)
                        transaction
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected.contains(row.id) ? .isSelected : [])
            } else {
                let editable = canCategorize(row, refunded: linked)
                HStack(spacing: 4) {
                    NavigationLink {
                        TransactionDetail(entry: row)
                    } label: {
                        transaction
                    }
                    .accessibilityIdentifier("transactions.row." + row.id)
                    if editable {
                        Button { categorize = row } label: {
                            Image(systemName: row.isUncategorizedExpense ? "tag.fill" : "tag")
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Change category for \(row["payee"].string)")
                        .accessibilityValue(store.planCategoryLabel(row["categoryId"].string))
                        .accessibilityIdentifier("transactions.category." + row.id)
                    }
                }
                .swipeActions(edge: .leading, allowsFullSwipe: false) {
                    if editable {
                        Button("Category", systemImage: "tag.fill") { categorize = row }.tint(Color.accentColor)
                    }
                }
            }
        }
        .listRowBackground(Color.budgetCard)
    }

    private var filtered: Bool { filter.hasFilters || !search.isEmpty }

    private func countLabel(_ count: Int) -> some View {
        let matches = count == 1 ? "1 transaction" : "\(count) transactions"
        return Text(selecting ? "\(selected.count) selected" : matches)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Color.budgetMuted)
            .frame(maxWidth: .infinity, alignment: selecting || filtered ? .leading : .center)
            .listRowBackground(Color.clear)
    }

    private var noTransactions: some View {
        ContentUnavailableView {
            if filter.category == "uncategorized" {
                Label("No Uncategorized Expenses", systemImage: "checkmark.circle")
            } else {
                Label(filtered ? "No Results" : "No Transactions", systemImage: filtered ? "magnifyingglass" : "receipt")
            }
        } description: {
            if filtered && filter.category != "uncategorized" {
                Text("Try another search or clear your filters.")
            }
        } actions: {
            if filtered {
                if !search.isEmpty {
                    Button("Clear Search") { search = "" }
                        .controlSize(.large).buttonStyle(.bordered)
                        .accessibilityIdentifier("register.clear")
                }
                if filter.hasFilters {
                    Button("Clear Filters") { filter = RegisterFilter() }
                        .controlSize(.large).buttonStyle(.bordered)
                }
            } else if store.canEdit {
                Button("Add Transaction") { adding = true }
                    .controlSize(.large).buttonStyle(.borderedProminent)
            }
        }
        .listRowBackground(Color.clear)
    }

    var body: some View {
        let list = rows
        let linked = refunded
        List {
            if inlineControls && !selecting {
                HStack(spacing: 12) {
                    filterAndSort
                    Spacer()
                }
                .labelStyle(.titleAndIcon)
                .buttonStyle(.bordered)
                .controlSize(.large)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            if filter.category.isEmpty && !selecting {
                let count = list.count(where: { $0.isUncategorizedExpense })
                if count > 0 {
                    Button {
                        filter.category = "uncategorized"
                    } label: {
                        HStack {
                            Label("Uncategorized", systemImage: "tag")
                            Spacer()
                            Text(count, format: .number).monospacedDigit()
                        }
                        .frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("transactions.uncategorized")
                    .listRowBackground(Color.budgetCard)
                }
            }
            if filter.hasFilters { activeFilters }
            if list.isEmpty {
                noTransactions
            } else {
                if selecting || filtered { countLabel(list.count) }
                if sort == "Newest" || sort == "Oldest" {
                    let days = RegisterDay.sections(rows: list, currency: currency(for:)) {
                        filter.amount($0) ?? 0
                    }
                    ForEach(days) { day in
                        Section {
                            registerRows(day.rows, linked: linked, showDate: false)
                        } header: {
                            RegisterDayHeader(day: day, selecting: selecting)
                        }
                    }
                } else {
                    Section { registerRows(list, linked: linked, showDate: true) }
                }
                if !selecting && !filtered { countLabel(list.count) }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.bottom, 40, for: .scrollContent)
        .contentMargins(.horizontal, readingInset, for: .scrollContent)
        .onGeometryChange(for: CGFloat?.self) { proxy in
            let width = proxy.size.width
            return width > 920 ? (width - 860) / 2 : nil
        } action: { readingInset = $0 }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Transactions")
        .navigationBarTitleDisplayMode(size.isAccessibilitySize ? .inline : .large)
        .searchable(
            text: $search, placement: .navigationBarDrawer(displayMode: .always),
            prompt: size.isAccessibilitySize ? "Search" : "Payee, category, note or tag")
        .toolbar { commands(list) }
        .navigationDestination(item: $tool) { item in
            switch item {
            case .transfers: TransferMatchesScreen()
            case .templates: TransactionTemplates()
            case .review: MatchReview()
            case .history: EditHistory()
            case .trash: TransactionTrash()
            case .files: FileCenter(rows: list)
            }
        }
        .onChange(of: search) { selected.removeAll() }
        .onChange(of: filter) { selected.removeAll() }
        .onChange(of: store.data["revision"]) { selected.removeAll() }
        .sheet(isPresented: $filtering) {
            RegisterFilters(filter: filter, count: { matches($0).count }) { filter = $0 }
        }
        .sheet(isPresented: $adding) { TransactionEditor(accountID: filter.account) }
        .sheet(item: $categorize) { QuickCategory(row: $0) }
        .sheet(isPresented: $batch) {
            BatchEdit(rows: list.filter { selected.contains($0.id) }) {
                selecting = false
                selected = []
            }
        }
        .confirmationDialog(
            "Move \(selected.count) transactions to trash?", isPresented: $deleting, titleVisibility: .visible
        ) {
            Button("Move to Trash", role: .destructive) {
                Task {
                    do {
                        try await store.save(["kind": "trashRows", "ids": .array(selected.map(JSON.string))])
                        selecting = false
                        selected = []
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("Includes both transfer sides and all payment contributions.")
        }
        .ledgerError($error)
    }
    private func canCategorize(_ row: JSON, refunded: Set<String>) -> Bool {
        store.canEdit && store.online && row.ledgerType == "expense" && row["amount"].int < 0
            && row["splits"].array.isEmpty && row["paymentId"].isNull && row["transferId"].isNull
            && row["occurrence"].isNull && !row["review"].bool && !refunded.contains(row.id)
    }
    @Environment(\.horizontalSizeClass) private var width
    private var inlineControls: Bool { width == .regular && UIDevice.current.userInterfaceIdiom == .pad }

    @ViewBuilder private var filterAndSort: some View {
        Button {
            filtering = true
        } label: {
            Label(
                "Filter",
                systemImage: !filter.hasFilters
                    ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
        .accessibilityIdentifier("transactions.filter")
        .accessibilityValue(filter.hasFilters ? "Active" : "All transactions")
        Menu {
            Picker("Sort by", selection: $sort) {
                ForEach(["Newest", "Oldest", "Payee", "Amount"], id: \.self) { Text($0) }
            }
        } label: {
            Label(inlineControls ? sort : "Sort by \(sort)", systemImage: "arrow.up.arrow.down")
        }
        .accessibilityLabel("Sort by \(sort)")
        .accessibilityIdentifier("transactions.sort")
    }

    @ToolbarContentBuilder private func commands(_ list: [JSON]) -> some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if selecting {
                Menu {
                    Button("Select All") { selected = Set(list.map(\.id)) }.disabled(list.count > 5000)
                    Button("Deselect All") { selected.removeAll() }
                    Button("Edit Selected") { batch = true }.disabled(selected.isEmpty)
                    Button("Move to Trash", role: .destructive) { deleting = true }.disabled(selected.isEmpty)
                } label: {
                    Label("Selection Actions", systemImage: "ellipsis.circle")
                }
                Button("Done") {
                    selecting = false
                    selected = []
                }
            } else {
                if !inlineControls { filterAndSort }
                Menu {
                    if store.online && store.canEdit {
                        Button("Select", systemImage: "checkmark.circle") { selecting = true }
                    }
                    Button("Transfer Matches", systemImage: "arrow.left.arrow.right") { tool = .transfers }
                        .accessibilityIdentifier("transactions.transferMatches")
                    Button("Export Transactions", systemImage: "square.and.arrow.up") { tool = .files }
                    Button("Templates", systemImage: "doc.on.doc") { tool = .templates }
                    Button("Pending & Duplicates", systemImage: "rectangle.on.rectangle") { tool = .review }
                    Button("Edit History", systemImage: "arrow.uturn.backward") { tool = .history }
                    Button("Trash", systemImage: "trash") { tool = .trash }
                    Divider()
                    Link(destination: store.webPage("spreadsheet")) {
                        Label("Spreadsheet on the Web", systemImage: "arrow.up.right.square")
                    }
                } label: {
                    Label("Transaction Tools", systemImage: "ellipsis.circle")
                }
            }
        }
        if !selecting && store.canEdit {
            if #available(iOS 26, *) {
                ToolbarItem(placement: .primaryAction) {
                    addAction.buttonStyle(.glassProminent).buttonBorderShape(.circle).tint(Color.budgetAction)
                }
            } else {
                ToolbarItem(placement: .primaryAction) {
                    addAction.buttonStyle(.borderedProminent).buttonBorderShape(.circle).tint(Color.budgetAction)
                }
            }
        }
    }
    private var addAction: some View {
        Button { adding = true } label: {
            Label("Add Transaction", systemImage: "plus")
                .labelStyle(.iconOnly).font(.title3.weight(.semibold))
        }
        .keyboardShortcut("n")
        .disabled(store.busy)
    }
}

private struct RegisterFilters: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var size
    @State var filter: RegisterFilter
    let count: (RegisterFilter) -> Int
    let apply: (RegisterFilter) -> Void
    @State private var custom = false
    @State private var detent = PresentationDetent.height(500)

    private var presets: [(String, JSON)] {
        var values: [(String, JSON)] = [
            ("All Dates", .null), ("This Month", store.result["thisMonth"]), ("Last Month", store.result["lastMonth"])
        ]
        let period = store.result["period"]
        let bounds = RegisterFilter.period(period)
        if !values.contains(where: { bounds.matchesDates($0.1) }) {
            values.append(("Budget Period", ["start": .string(bounds.start), "end": .string(bounds.end)]))
        }
        return values
    }
    private var dateTitle: String {
        if custom { return "Custom" }
        return presets.first { filter.matchesDates($0.1) }?.0 ?? "Custom"
    }
    private var dates: some View {
        Section {
            Menu {
                ForEach(presets, id: \.0) { name, range in
                    Button {
                        custom = false
                        filter.setDates(range)
                    } label: {
                        if name == dateTitle { Label(name, systemImage: "checkmark") }
                        else { Text(name) }
                    }
                }
                Button("Custom…") {
                    custom = true
                    detent = .large
                }
            } label: {
                LabeledContent {
                    HStack {
                        Text(dateTitle)
                        Image(systemName: "chevron.up.chevron.down").font(.caption.weight(.semibold))
                    }
                } label: {
                    LedgerFieldLabel(title: "Date", symbol: "calendar")
                }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("transactions.dates")
            .accessibilityValue(dateTitle)
            if dateTitle == "Custom" {
                OptionalDay(title: "From", value: $filter.start, fallback: store.today)
                OptionalDay(title: "Through", value: $filter.end, fallback: store.today)
            } else if dateTitle == "Budget Period" {
                Text(filter.dateLabel).font(.subheadline).foregroundStyle(Color.budgetMuted)
            }
        } footer: {
            if !filter.validDates { Text("Choose an end date on or after the start date.") }
        }
    }

    private var currencies: [String] {
        Set(store.data["accounts"].array.map {
            $0["currency"].string.isEmpty ? store.currency : $0["currency"].string
        }).sorted()
    }

    private var choices: some View {
        Section {
            LedgerChooser(
                title: "Account", selection: $filter.account,
                choices: store.data["accounts"].array.map(\.ledgerOption), empty: "All", symbol: "wallet.bifold")
            LedgerChooser(
                title: "Category", selection: $filter.category,
                choices: [LedgerOption("uncategorized", "Uncategorized")]
                    + Ledger.categories(store.data["categories"].array, date: store.day), empty: "All", symbol: "tag")
            Picker(selection: $filter.type) {
                Text("All").tag("")
                ForEach(["expense", "income", "refund", "transfer"], id: \.self) {
                    Text($0.capitalized).tag($0)
                }
            } label: {
                LedgerFieldLabel(title: "Type", symbol: "arrow.left.arrow.right").frame(minHeight: 44)
            }
            let codes = currencies
            if codes.count > 1 || !filter.currency.isEmpty {
                Picker(selection: $filter.currency) {
                    Text("All").tag("")
                    ForEach(codes, id: \.self) { Text($0) }
                } label: {
                    LedgerFieldLabel(title: "Currency", symbol: "banknote").frame(minHeight: 44)
                }
                .accessibilityIdentifier("transactions.currency")
            }
        }
    }

    private func quickFilter(_ name: String, symbol: String) -> some View {
        let active = filter.status == name
        return Button {
            filter.status = active ? "" : name
        } label: {
            HStack(spacing: 5) {
                Image(systemName: active ? "checkmark" : symbol)
                Text(name).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(active ? Color.white : Color.budgetInk)
            .background(active ? Color.budgetAction : Color.budgetCard, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private var statuses: some View {
        let layout = size >= .xxLarge ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
        return layout {
            quickFilter("Pending", symbol: "clock")
            quickFilter("Needs review", symbol: "flag")
            Menu {
                Picker("Status", selection: $filter.status) {
                    Text("All").tag("")
                    ForEach(["Pending", "Needs review", "Posted", "Excluded"], id: \.self) { Text($0) }
                }
            } label: {
                if ["Posted", "Excluded"].contains(filter.status) {
                    Text(filter.status).frame(minHeight: 44)
                } else {
                    Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
                }
            }.accessibilityLabel("All statuses").accessibilityValue(filter.status)
        }
        .font(.subheadline.weight(.medium))
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
    }

    var body: some View {
        NavigationStack {
            Form {
                dates
                    .listRowBackground(Color.budgetCard)
                    .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 16))
                choices
                    .listRowBackground(Color.budgetCard)
                    .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 16))
                statuses
            }
            .contentMargins(.top, 12, for: .scrollContent)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                HStack {
                    Button("Reset Filters") {
                        filter = RegisterFilter()
                        custom = false
                    }.disabled(!filter.hasFilters && !custom)
                    Spacer()
                    if filter.validDates {
                        let matches = count(filter)
                        Text(matches == 1 ? "1 match" : "\(matches) matches").foregroundStyle(Color.budgetMuted)
                    }
                }
                .font(.subheadline.weight(.medium)).frame(minHeight: 44).padding(.horizontal, 24)
                .background(Color.budgetCanvas)
            }
            .listSectionSpacing(12)
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .navigationTitle("Filters")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        apply(filter)
                        dismiss()
                    }.disabled(!filter.validDates)
                }
            }
        }
        .presentationDetents(size >= .xxLarge ? [.large] : [.height(500), .large], selection: $detent)
        .onAppear {
            if dateTitle == "Custom" { custom = true }
            if custom || size >= .xxLarge || dateTitle == "Budget Period" || currencies.count > 1 {
                detent = .large
            }
        }
    }
}

private struct QuickCategory: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON
    @State private var search = ""
    @State private var selected = ""
    private var options: [LedgerOption] {
        Ledger.categories(store.data["categories"].array, date: row["date"].string).filter {
            search.isEmpty || ($0.title + " " + $0.subtitle).localizedCaseInsensitiveContains(search)
        }
    }
    var body: some View {
        LedgerForm(
            title: "Change Category", disabled: selected.isEmpty || selected == row["categoryId"].string,
            action: {
                try await store.save(["kind": "categorize", "ids": [row["id"]], "categoryId": .string(selected)])
            }
        ) {
            Section { TransactionRow(entry: row) }
            Section {
                TextField("Search categories", text: $search)
                ForEach(options) { option in
                    Button {
                        selected = option.id
                    } label: {
                        HStack {
                            CategoryIcon(category: store.category(option.id), size: 30)
                            VStack(alignment: .leading) {
                                Text(option.title).foregroundStyle(.primary)
                                if !option.subtitle.isEmpty {
                                    Text(option.subtitle).font(.caption).foregroundStyle(Color.budgetMuted)
                                }
                            }
                            Spacer()
                            if selected == option.id { Image(systemName: "checkmark") }
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.accessibilityAddTraits(selected == option.id ? .isSelected : [])
                }
            }
        }
        .onAppear { selected = row["categoryId"].string }
    }
}
