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

struct TransactionSymbol: View {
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
            let tint = transfer ? Color.accentColor : Color.budgetMuted
            let icon = transfer ? "arrow.left.arrow.right" : split ? "arrow.triangle.branch" : "tag"
            Image(systemName: icon)
                .font(.system(size: size * 0.44, weight: .medium))
                .frame(width: size, height: size)
                .foregroundStyle(tint)
                .background(tint.opacity(0.1), in: RoundedRectangle(cornerRadius: size * 0.28))
                .accessibilityHidden(true)
        }
    }
}

struct SignedAmount: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.budgetPreferenceRevision) private var preferences
    let amount: Int
    let currency: String
    var neutral = false
    var unsigned = false
    var includeCode = false
    private var tint: Color {
        if neutral || amount == 0 { return .budgetInk }
        return amount > 0 ? .budgetPositive : .budgetNegative
    }

    var body: some View {
        let _ = preferences
        let value = store.money(amount, currency.isEmpty ? store.currency : currency)
        let code = includeCode && !value.contains(currency) ? " \(currency)" : ""
        let direction = unsigned || amount == 0 ? "" : amount > 0 ? "Inflow, " : "Outflow, "
        Text((!unsigned && amount > 0 ? "+" : "") + value + code)
            .accessibilityLabel(direction + value + code)
            .monospacedDigit()
            .foregroundStyle(tint)
            .minimumScaleFactor(0.75)
            .fixedSize(horizontal: false, vertical: true)
    }
}

extension String {
    var budgetTagColor: Color {
        let colors: [Color] = [.accentColor, .indigo, .brown, .teal, .purple, .budgetNegative]
        return colors[utf8.reduce(0) { ($0 + Int($1)) % colors.count }]
    }
}

struct TransactionRow: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.budgetCompactRows) private var compact
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 40
    let entry: JSON
    var visibleAmount: Int? = nil
    var showDate = true
    var showOriginal = false
    var showPending = true
    var preview = false
    var summarizeTransfer = false

    private var endpoints: (from: String, to: String)? {
        guard preview, entry.ledgerType == "transfer", let peer = store.transferPeer(entry) else { return nil }
        let outgoing = entry["amount"].int < 0
        let from = store.account((outgoing ? entry : peer)["accountId"].string)["name"].string
        let to = store.account((outgoing ? peer : entry)["accountId"].string)["name"].string
        return from.isEmpty || to.isEmpty ? nil : (from, to)
    }

    private var route: String? { endpoints.map { $0.from + " → " + $0.to } }

    private var statuses: [(label: String, icon: String)] {
        var items: [(String, String)] = []
        if !summarizeTransfer && entry["transferOrigin"]["automatic"].bool { items.append(("Linked automatically", "link")) }
        if showPending && entry["pending"].bool { items.append(("Pending", "clock")) }
        if entry["review"].bool { items.append(("Needs review", "exclamationmark.circle")) }
        if entry["excluded"].bool { items.append(("Excluded", "eye.slash")) }
        if entry.ledgerType == "refund" { items.append(("Refund", "arrow.uturn.backward")) }
        return items
    }
    private var status: String { statuses.map(\.label).joined(separator: " · ") }
    private var date: String {
        let key = entry["date"].string
        guard !key.isEmpty else { return "" }
        if key == store.today { return "Today" }
        if key == shifted(store.today, by: -1) { return "Yesterday" }
        if key.prefix(4) != store.today.prefix(4) { return dayLabel(key) }
        return dayDate(key).formatted(.dateTime.month(.abbreviated).day())
    }
    private var category: String {
        if !entry["transferOrigin"]["allocated"].isNull { return "Split transfer" }
        if entry.ledgerType == "transfer" { return "Transfer" }
        if !entry["splits"].array.isEmpty { return "Split" }
        if entry.isUncategorizedExpense { return "Uncategorized" }
        return store.category(entry["categoryId"].string)["name"].string
    }
    private var title: String {
        if let route { return summarizeTransfer ? category : route }
        let name = entry["payee"].string.ledgerTrim
        if !name.isEmpty { return name }
        return category.isEmpty ? entry.ledgerType.capitalized : category
    }
    @ViewBuilder private func description(_ account: String) -> some View {
        if summarizeTransfer, let endpoints {
            ViewThatFits(in: .horizontal) {
                details(category, metadata: endpoints.from + " → " + endpoints.to).fixedSize()
                details("To " + endpoints.to, metadata: "From " + endpoints.from, wrap: true)
            }
        } else {
            let metadata = [category == title ? "" : category, account].filter { !$0.isEmpty }.joined(separator: " · ")
            details(title, metadata: metadata, hasAccount: !account.isEmpty)
        }
    }

    private func details(_ title: String, metadata: String, hasAccount: Bool = true, wrap: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text(title)
                    .font(.body.weight(preview ? .medium : .semibold)).layoutPriority(1)
                if preview && textSize < .xxLarge {
                    if let tag = entry["tags"].array.first {
                        Text(tag.string).lineLimit(1).font(.caption2.bold())
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(tag.string.budgetTagColor, in: Capsule()).foregroundStyle(.white)
                    }
                    if let first = statuses.first {
                        Image(systemName: first.icon).font(.caption).foregroundStyle(Color.budgetMuted)
                            .accessibilityLabel(status)
                    }
                }
            }
                .foregroundStyle(Color.budgetInk)
                .lineLimit(wrap || textSize >= .xxLarge ? nil : preview ? 1 : 2)
                .fixedSize(horizontal: false, vertical: true)
            if showOriginal, !entry["rawPayee"].string.isEmpty, entry["rawPayee"] != entry["payee"] {
                Text("Original · \(entry["rawPayee"].string)")
                    .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    .accessibilityLabel("Original payee \(entry["rawPayee"].string)")
            }
            if !metadata.isEmpty {
                Group {
                    if wrap {
                        Text(metadata).fixedSize(horizontal: false, vertical: true)
                    } else if preview && textSize < .xxLarge {
                        Text(metadata).lineLimit(1)
                    } else if textSize.isAccessibilitySize || !hasAccount || entry.ledgerType == "transfer"
                        || !entry["splits"].array.isEmpty {
                        Text(metadata)
                    } else {
                        ViewThatFits(in: .horizontal) {
                            Text(metadata).fixedSize()
                            Text(metadata).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .font(preview ? .footnote : .subheadline)
                .foregroundStyle(Color.budgetMuted)
                .accessibilityLabel(metadata)
            }
            if !status.isEmpty && (!preview || textSize >= .xxLarge) {
                Text(status).font(.footnote.weight(.medium)).foregroundStyle(Color.budgetMuted)
            }
        }
    }

    var body: some View {
        let account = store.account(entry["accountId"].string)
        let amount = summarizeTransfer && route != nil ? abs(entry["amount"].int) : visibleAmount ?? entry["amount"].int
        if compact && !showOriginal && !(summarizeTransfer && route != nil) {
            compactRow(account: account, amount: amount)
        } else {
            regularRow(account: account, amount: amount)
        }
    }

    private func symbol(_ account: JSON, size: CGFloat) -> some View {
        let option = account.ledgerOption
        return TransactionSymbol(entry: entry, size: size)
            .overlay(alignment: .bottomTrailing) {
                if entry.ledgerType != "transfer" && !account.id.isEmpty {
                    Image(systemName: option.icon)
                        .font(.system(size: size * 0.24, weight: .medium))
                        .foregroundStyle(option.tint)
                        .frame(width: size * 0.45, height: size * 0.45)
                        .background(option.tint.opacity(0.13), in: RoundedRectangle(cornerRadius: 4))
                        .padding(1.5).background(Color.budgetCard, in: RoundedRectangle(cornerRadius: 5))
                        .offset(x: 3, y: 3).accessibilityHidden(true)
                }
            }
    }

    private func compactRow(account: JSON, amount: Int) -> some View {
        let metadata = [category, account["name"].string, status].filter { !$0.isEmpty }
        return HStack(spacing: 7) {
            symbol(account, size: 24)
                .accessibilityHidden(true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    Text(title)
                    Text(category).font(.caption).foregroundStyle(Color.budgetMuted)
                }.fixedSize()
                Text(title)
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Color.budgetInk)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(([title] + metadata).joined(separator: ", "))
            if !status.isEmpty {
                HStack(spacing: 3) {
                    ForEach(statuses, id: \.icon) { Image(systemName: $0.icon) }
                }
                .font(.caption).foregroundStyle(Color.budgetMuted)
                .accessibilityHidden(true)
            }
            if showDate && !date.isEmpty {
                Text(date).font(.caption).foregroundStyle(Color.budgetMuted)
                    .accessibilityLabel(dayLabel(entry["date"].string))
            }
            SignedAmount(amount: amount, currency: account["currency"].string,
                         neutral: entry.ledgerType == "transfer", unsigned: summarizeTransfer && route != nil)
                .font(.subheadline.weight(.semibold))
                .layoutPriority(1)
        }
        .lineLimit(1)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func regularRow(account: JSON, amount: Int) -> some View {
        let stacked = textSize >= .xxLarge || amount.magnitude >= 100_000_000
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 5))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 10))
        return HStack(spacing: 12) {
            if !textSize.isAccessibilitySize {
                symbol(account, size: preview ? iconSize * 0.91 : iconSize)
            }
            layout {
                description(account["name"].string).frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: stacked ? .leading : .trailing, spacing: 3) {
                    SignedAmount(
                        amount: amount, currency: account["currency"].string,
                        neutral: entry.ledgerType == "transfer", unsigned: summarizeTransfer && route != nil)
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
        .padding(.vertical, preview ? 4 : 6)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// Look up the complete ledger row at tap time. A report may display only a split or a partial amount.
struct TransactionLink<Label: View>: View {
    @Environment(BudgetStore.self) private var store
    let entry: JSON
    @ViewBuilder let label: () -> Label
    @State private var selected: JSON?

    var body: some View {
        if store.canEdit && store.online && entry["transferId"].isNull {
            Button {
                selected = store.data["transactions"].array.first { $0.id == entry.id } ?? entry
            } label: {
                label().contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .sheet(item: $selected) { row in
                if row["transferId"].isNull && store.data["transactions"].array.contains(where: { $0.id == row.id }) {
                    TransactionEditor(entry: row)
                } else {
                    NavigationStack { TransactionDetail(entry: row) }
                }
            }
        } else {
            NavigationLink { TransactionDetail(entry: entry) } label: { label() }
        }
    }
}

struct TransactionDetail: View {
    var insideEditor = false
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let entry: JSON
    @State private var editing = false
    @State private var finding: TransferRequest?
    @State private var allocation: SplitTransferRequest?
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
                if !row["transferOrigin"]["allocated"].isNull {
                    SplitTransferDetails(entry: row)
                } else {
                    TransferSections(finding: $finding, entry: row, rename: { renaming = $0 }, split: { source in
                        allocation = SplitTransferRequest(revision: store.data["revision"], source: source)
                    })
                }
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
                        let value = key == "occurrence" ? bill?.billTitle ?? "Matched" : row[key].string
                        detailField(labels[key] ?? key.capitalized, value: value).textSelection(.enabled)
                    }
                    if let link { Link(link.absoluteString, destination: link) }
                }
            }
            if !related.isEmpty {
                Section("Linked transactions") {
                    ForEach(related) { other in
                        TransactionLink(entry: other) {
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
                    if row["transferOrigin"]["allocated"].isNull {
                        Button("Move to Trash", systemImage: "trash", role: .destructive) { trash = true }
                    }
                }
                .disabled(store.busy)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .listSectionSpacing(16)
        .budgetScrollClearance(24)
        .navigationTitle("Transaction")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !insideEditor && canChange && row["transferId"].isNull {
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
        .sheet(item: $allocation) { SplitTransferSheet(request: $0) }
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

enum RegisterInclusion: String, CaseIterable, Codable {
    case all = "All", exclude = "Exclude", only = "Only"
    func accepts(_ value: Bool) -> Bool { self == .all || (self == .only) == value }
}

struct RegisterFilter: Equatable {
    var accounts = Set<String>(), categories = Set<String>(), tags = Set<String>(), payees = Set<String>()
    var groups = Set<String>()
    var refunds = RegisterInclusion.all, transfers = RegisterInclusion.all
    var scheduled = RegisterInclusion.all, links = RegisterInclusion.all
    var transferDirection = ""
    var minimum = "", maximum = ""
    var useBase = false
    var account: String {
        get { accounts.count == 1 ? accounts.first! : "" }
        set { accounts = newValue.isEmpty ? [] : [newValue] }
    }
    var category: String {
        get { categories.count == 1 ? categories.first! : "" }
        set { categories = newValue.isEmpty ? [] : [newValue] }
    }
    init(account: String = "", category: String = "", start: String = "", end: String = "") {
        self.start = start
        self.end = end
        self.account = account
        self.category = category
    }
    var status = "", currency = "", type = "", start = "", end = ""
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
        if categories.isEmpty { return row["amount"].int }
        if row.isUncategorizedExpense && categories.contains("uncategorized") { return row["amount"].int }
        if row["splits"].array.isEmpty {
            return categories.contains(row["categoryId"].string) ? row["amount"].int : nil
        }
        let selected = row["splits"].array.filter { categories.contains($0["categoryId"].string) }
        return selected.isEmpty ? nil : selected.reduce(0) { $0 + $1["amount"].int }
    }

    var filtersAmount: Bool { !minimum.isEmpty || !maximum.isEmpty }
    func validBounds(in unit: String) -> Bool {
        let low = minimum.isEmpty ? 0 : minorUnits(minimum, unit)
        let high = maximum.isEmpty ? Int.max : minorUnits(maximum, unit)
        guard let low, let high else { return false }
        return low >= 0 && high >= low
    }

    func accepts(_ row: JSON) -> Bool { accepts(row, unit: "USD", base: .null) }
    func accepts(_ row: JSON, unit: String, base: JSON) -> Bool {
        if !accounts.isEmpty && !accounts.contains(row["accountId"].string) { return false }
        let kind = row.ledgerType
        if !type.isEmpty && kind != type && !(kind == "refund" && type == "income") { return false }
        if !refunds.accepts(kind == "refund") || !transfers.accepts(kind == "transfer")
            || !scheduled.accepts(!row["occurrence"].string.isEmpty)
            || !links.accepts(!row["url"].string.isEmpty) { return false }
        if !transferDirection.isEmpty && kind == "transfer"
            && ((row["amount"].int < 0) != (transferDirection == "Outgoing")) { return false }
        if !tags.isEmpty {
            let values = (row["splits"].array + [row]).flatMap { $0["tags"].array.map(\.string) }
            if values.isEmpty ? !tags.contains("") : tags.isDisjoint(with: values) { return false }
        }
        if !payees.isEmpty && !payees.contains(row["payee"].string) { return false }
        if !groups.isEmpty && !groups.contains(row["groupId"].string) { return false }
        if filtersAmount {
            if useBase && base.isNull { return false }
            let value = (useBase ? base.int : row["amount"].int).magnitude
            if !minimum.isEmpty && value < (minorUnits(minimum, unit) ?? Int.max).magnitude { return false }
            if !maximum.isEmpty && value > (minorUnits(maximum, unit) ?? 0).magnitude { return false }
        }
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
    @Environment(\.budgetCompactRows) private var compact
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let day: RegisterDay
    private var date: String {
        let short = dayDate(day.id).formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
        if day.id == store.today { return "Today · " + short }
        if day.id == shifted(store.today, by: -1) { return "Yesterday · " + short }
        if day.id.prefix(4) != store.today.prefix(4) { return dayLabel(day.id) }
        return dayDate(day.id).formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    var body: some View {
        let layout = size >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
        layout {
            Text(date.uppercased())
                .font(.caption.weight(.semibold)).tracking(0.4)
                .foregroundStyle(Color.budgetMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(dayLabel(day.id))
            VStack(alignment: size >= .xxLarge ? .leading : .trailing, spacing: 2) {
                ForEach(day.net.keys.sorted(), id: \.self) { unit in
                    SignedAmount(
                        amount: day.net[unit] ?? 0, currency: unit, includeCode: day.net.count > 1
                    )
                    .font(compact ? .caption.weight(.semibold) : .footnote.weight(.semibold))
                }
            }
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
    case templates, review, trash, files, transfers
}

private struct RegisterSearch: UIViewRepresentable {
    @Binding var text: String
    var placeholder = "Search notes, payees and tags"

    func makeUIView(context: Context) -> UISearchBar {
        let bar = UISearchBar()
        bar.delegate = context.coordinator
        bar.searchBarStyle = .minimal
        bar.searchTextField.backgroundColor = UIColor(Color.budgetCard)
        bar.placeholder = placeholder
        bar.searchTextField.accessibilityLabel = placeholder
        bar.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return bar
    }

    func updateUIView(_ bar: UISearchBar, context: Context) {
        context.coordinator.text = $text
        if bar.text != text { bar.text = text }
    }

    func makeCoordinator() -> Coordinator { Coordinator(text: $text) }

    final class Coordinator: NSObject, UISearchBarDelegate {
        var text: Binding<String>
        init(text: Binding<String>) { self.text = text }
        func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) { text.wrappedValue = searchText }
        func searchBarSearchButtonClicked(_ searchBar: UISearchBar) { searchBar.resignFirstResponder() }
    }
}

private struct FilterRows: Layout {
    private let spacing: CGFloat = 6

    private func frames(_ views: Subviews, width: CGFloat) -> [CGRect] {
        var x: CGFloat = 0, y: CGFloat = 0, bottom: CGFloat = 0
        return views.map { view in
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0 && x + size.width > width {
                x = 0
                y = bottom + spacing
            }
            let frame = CGRect(origin: CGPoint(x: x, y: y), size: size)
            x = frame.maxX + spacing
            bottom = max(bottom, frame.maxY)
            return frame
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? subviews.reduce(0) { $0 + $1.sizeThatFits(.unspecified).width + spacing }
        return CGSize(width: width, height: frames(subviews, width: width).map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(subviews, width: bounds.width)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                       proposal: ProposedViewSize(frame.size))
        }
    }
}

struct TransactionRegister: View {
    @Environment(\.budgetTabBarHeight) private var tabBarHeight
    @Environment(\.budgetCompactRows) private var compact
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @State private var filter: RegisterFilter
    @State private var search = ""
    @State private var showingNet = false
    @State private var readingInset: CGFloat?
    @State private var tool: RegisterTool?
    @State private var filtering = false
    private var savedFilter: RegisterFilter? { store.savedRegisterFilter }
    private func saveBookmark(_ value: RegisterFilter?) { store.savedRegisterFilter = value }
    @State private var sort = "Newest"
    @State private var adding = false
    @State private var selecting = false
    @State private var selected = Set<String>()
    @State private var batch = false
    @State private var allocation: SplitTransferRequest?
    @State private var categorize: JSON?
    private var refunded: Set<String> {
        Set(store.data["transactions"].array.compactMap { $0["refundOf"].isNull ? nil : $0["refundOf"].string })
    }
    @State private var deleting = false
    @State private var error: String?
    init(accountID: String = "") { _filter = State(initialValue: RegisterFilter(account: accountID)) }
    init(initialFilter: RegisterFilter) { _filter = State(initialValue: initialFilter) }

    private var activeFilters: some View {
        FilterRows {
            if filter.categories.count > 1 { clearGroup("categories", $filter.categories) }
            if filter.accounts.count > 1 { accountChip }
            clearGroup("tags", $filter.tags)
            clearGroup("payees", $filter.payees)
            clearGroup("groups", $filter.groups)
            inclusionChip("Refunds", $filter.refunds)
            inclusionChip("Transfers", $filter.transfers)
            inclusionChip("Scheduled", $filter.scheduled)
            inclusionChip("Links", $filter.links)
            if !filter.transferDirection.isEmpty { removeFilter(filter.transferDirection, $filter.transferDirection) }
            if filter.filtersAmount || filter.useBase {
                Button("Amount · \(filter.minimum.isEmpty ? "0" : filter.minimum) – \(filter.maximum.isEmpty ? "Any" : filter.maximum) ×") {
                    filter.minimum = ""; filter.maximum = ""; filter.useBase = false
                }
            }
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
        }.buttonStyle(.bordered).controlSize(.regular).font(.subheadline.weight(.medium))
            .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
    }

    private var accountChip: some View {
        let names = store.data["accounts"].array.filter { filter.accounts.contains($0.id) }
            .map { $0["name"].string }.filter { !$0.isEmpty }
        let count = "\(filter.accounts.count) accounts"
        return Button { filter.accounts = [] } label: {
            ViewThatFits(in: .horizontal) {
                if filter.accounts.count == 2 && names.count == 2 {
                    Text(names.joined(separator: " + ") + " ×").fixedSize()
                }
                Text(count + " ×")
            }
        }
        .accessibilityLabel("Clear " + (names.count == filter.accounts.count ? names.joined(separator: ", ") : count))
        .accessibilityIdentifier("register.accounts")
    }

    @ViewBuilder private func clearGroup(_ label: String, _ selection: Binding<Set<String>>) -> some View {
        if !selection.wrappedValue.isEmpty {
            Button("\(selection.wrappedValue.count) \(label) ×") { selection.wrappedValue = [] }
        }
    }

    @ViewBuilder private func inclusionChip(_ label: String, _ choice: Binding<RegisterInclusion>) -> some View {
        if choice.wrappedValue != .all {
            Button("\(choice.wrappedValue.rawValue) \(label) ×") { choice.wrappedValue = .all }
        }
    }

    private func removeFilter(_ name: String, _ value: Binding<String>) -> some View {
        Button(name, systemImage: "xmark.circle.fill") { value.wrappedValue = "" }
            .accessibilityLabel("Remove \(name) filter")
    }

    private func matches(_ filter: RegisterFilter) -> [JSON] {
        let text = search.ledgerTrim
        return store.data["transactions"].array.filter { row in
            let unit = currency(for: row)
            let base = unit == store.currency ? row["amount"] : store.result["registerBase"][row.id]
            guard filter.accepts(row, unit: filter.useBase ? store.currency : unit, base: base) else { return false }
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
            let transaction = TransactionRow(entry: row, visibleAmount: filter.amount(row), showDate: showDate, preview: true)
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
                TransactionLink(entry: row) {
                    transaction
                }
                .navigationLinkIndicatorVisibility(.hidden)
                .accessibilityIdentifier("transactions.row." + row.id)
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                    if canCategorize(row, refunded: linked) {
                        Button("Category", systemImage: "tag.fill") { categorize = row }.tint(Color.accentColor)
                    }
                }
            }
        }
        .listRowInsets(compact ? .compactRow : EdgeInsets(top: 2, leading: 14, bottom: 2, trailing: 14))
        .listRowBackground(Color.budgetCard)
    }

    private var filtered: Bool { filter.hasFilters || !search.isEmpty }

    private func registerSummary(_ rows: [JSON]) -> some View {
        let count = rows.count
        let matches = count == 1 ? "1 transaction" : "\(count) transactions"
        let totals = rows.reduce(into: [String: (inflow: Int, outflow: Int)]()) { totals, row in
            let amount = filter.amount(row) ?? 0
            let code = currency(for: row)
            if amount < 0 { totals[code, default: (0, 0)].outflow += amount }
            else { totals[code, default: (0, 0)].inflow += amount }
        }
        let layout = size >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
        return VStack(alignment: .leading, spacing: 6) {
            layout {
                Text(selecting ? "\(selected.count) selected" : matches).foregroundStyle(Color.budgetMuted)
                if size < .xxLarge { Spacer(minLength: 4) }
                if !selecting {
                    Button {
                        withAnimation(.snappy) { showingNet.toggle() }
                    } label: {
                        HStack(spacing: 5) {
                            Text("Net").foregroundStyle(Color.budgetMuted)
                            VStack(alignment: .trailing) {
                                ForEach(totals.keys.sorted(), id: \.self) { code in
                                    if let sum = totals[code] {
                                        SignedAmount(amount: sum.inflow + sum.outflow, currency: code, includeCode: totals.count > 1)
                                            .fontWeight(.semibold)
                                    }
                                }
                            }
                            Image(systemName: showingNet ? "chevron.up" : "chevron.down").font(.caption.bold())
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityIdentifier("transactions.net")
                    .accessibilityHint(showingNet ? "Hide breakdown" : "Show inflows and outflows")
                }
            }
            if showingNet && !selecting {
                ForEach(totals.keys.sorted(), id: \.self) { code in
                    if let sum = totals[code] {
                        LabeledContent("Inflows") { SignedAmount(amount: sum.inflow, currency: code, includeCode: totals.count > 1) }
                        LabeledContent("Outflows") { SignedAmount(amount: sum.outflow, currency: code, includeCode: totals.count > 1) }
                    }
                }.padding(.bottom, 4)
            }
        }
        .font(.footnote.weight(.medium)).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
    }

    private var noTransactions: some View {
        ContentUnavailableView {
            if filter.category == "uncategorized" {
                Label("No Uncategorized Expenses", systemImage: "checkmark.circle")
            } else {
                Label(filtered ? "No Results" : "No Transactions", systemImage: filtered ? "magnifyingglass" : "receipt")
            }
        } description: {
            if !search.isEmpty && !filter.hasFilters {
                Text("No matches for “\(search)”. Try fewer words.")
            } else if filtered && filter.category != "uncategorized" {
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
            if filter.hasFilters { activeFilters }
            if list.isEmpty {
                noTransactions
            } else {
                registerSummary(list)
                if sort == "Newest" || sort == "Oldest" {
                    let days = RegisterDay.sections(rows: list, currency: currency(for:)) {
                        filter.amount($0) ?? 0
                    }
                    Section {
                        ForEach(days) { day in
                            RegisterDayHeader(day: day)
                                .listRowInsets(EdgeInsets(top: 10, leading: 14, bottom: 0, trailing: 14))
                                .listRowSeparator(.hidden, edges: .bottom)
                            registerRows(day.rows, linked: linked, showDate: false)
                        }
                    }.environment(\.defaultMinListRowHeight, 0)
                } else {
                    Section { registerRows(list, linked: linked, showDate: true) }
                }
            }
            if filter.categories.isEmpty && !selecting {
                let count = list.count(where: { $0.isUncategorizedExpense })
                if count > 0 {
                    Button {
                        filter.category = "uncategorized"
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "tag").accessibilityHidden(true)
                            Text("Uncategorized")
                            Text(count, format: .number).monospacedDigit().bold()
                        }
                        .font((compact ? Font.footnote : .subheadline).weight(.medium))
                        .padding(.horizontal, compact ? 12 : 14)
                        .padding(.vertical, compact ? 7 : 9)
                        .background(Color.accentColor.opacity(0.1), in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("transactions.uncategorized")
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(compact ? 4 : 8)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.top, 2, for: .scrollContent)
        .contentMargins(.bottom, selecting ? tabBarHeight + 16 : 40, for: .scrollContent)
        .contentMargins(.horizontal, readingInset, for: .scrollContent)
        .onGeometryChange(for: CGFloat?.self) { proxy in
            let width = proxy.size.width
            return width > 920 ? (width - 860) / 2 : nil
        } action: { readingInset = $0 }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !selecting {
                RegisterSearch(text: $search)
                    .frame(maxWidth: 860).frame(height: 52)
                    .compositingGroup().shadow(color: Color.black.opacity(0.10), radius: 8, y: 3)
                    .padding(.horizontal, 12)
                    .padding(.bottom, tabBarHeight + 8)
            }
        }
        .navigationTitle("Transactions")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { commands(list) }
        .navigationDestination(item: $tool) { item in
            switch item {
            case .transfers: TransferMatchesScreen()
            case .templates: TransactionTemplates()
            case .review: MatchReview()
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
        .sheet(item: $allocation) { request in
            SplitTransferSheet(request: request) {
                selecting = false
                selected = []
            }
        }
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
    @ViewBuilder private var filterAndSort: some View {
        Menu {
            if let savedFilter {
                Button("Apply saved filters", systemImage: "bookmark") { filter = savedFilter }
                Button("Remove saved filters", systemImage: "trash", role: .destructive) { saveBookmark(nil) }
            }
            Button(savedFilter == nil ? "Save filters" : "Replace saved filters", systemImage: "bookmark.fill") {
                saveBookmark(filter)
            }.disabled(!filter.hasFilters || savedFilter == filter)
            Divider()
            Picker("Sort by", selection: $sort) {
                ForEach(["Newest", "Oldest", "Payee", "Amount"], id: \.self) { Text($0) }
            }
            Divider()
            CompactRowsToggle()
        } label: {
            Label("Saved filters and sort", systemImage: savedFilter == nil ? "bookmark" : "bookmark.fill")
                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Sort and display")
        .accessibilityValue(sort)
        .accessibilityIdentifier("transactions.sort")
        Button {
            filtering = true
        } label: {
            Label(
                "Filter",
                systemImage: !filter.hasFilters
                    ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityIdentifier("transactions.filter")
        .accessibilityValue(filter.hasFilters ? "Active" : "All transactions")
    }

    @ToolbarContentBuilder private func commands(_ list: [JSON]) -> some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Text("Transactions").font(.title2.bold()).lineLimit(1).minimumScaleFactor(0.7)
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            if selecting {
                Menu {
                    Button("Select All") { selected = Set(list.map(\.id)) }.disabled(list.count > 5000)
                    Button("Deselect All") { selected.removeAll() }
                    let chosen = list.filter { selected.contains($0.id) }
                    if let request = SplitTransferRequest.fromSelection(chosen, revision: store.data["revision"]) {
                        Button("Split & Link", systemImage: "arrow.triangle.branch") { allocation = request }
                            .disabled(!store.online || store.busy || chosen.contains { !$0["transferId"].isNull })
                    }
                    Button("Edit Selected") { batch = true }.disabled(selected.isEmpty)
                    Button("Move to Trash", role: .destructive) { deleting = true }
                        .disabled(selected.isEmpty || chosen.contains { !$0["transferOrigin"]["allocated"].isNull })
                } label: {
                    Label("Selection Actions", systemImage: "ellipsis.circle")
                }
                Button("Done") {
                    selecting = false
                    selected = []
                }
            } else {
                Menu {
                    if store.online && store.canEdit {
                        Button("Select", systemImage: "checkmark.circle") { selecting = true }
                    }
                    Button("Transfer Matches", systemImage: "arrow.left.arrow.right") { tool = .transfers }
                        .accessibilityIdentifier("transactions.transferMatches")
                    Button("Export Transactions", systemImage: "square.and.arrow.up") { tool = .files }
                    Button("Templates", systemImage: "doc.on.doc") { tool = .templates }
                    Button("Pending & Duplicates", systemImage: "rectangle.on.rectangle") { tool = .review }
                    Button("Trash", systemImage: "trash") { tool = .trash }
                } label: {
                    Label("Transaction Tools", systemImage: "checklist")
                }
                .accessibilityIdentifier("transactions.tools")
                filterAndSort.labelStyle(.iconOnly)
            }
        }
        if !selecting && store.canEdit && (UIDevice.current.userInterfaceIdiom == .pad || !filter.account.isEmpty) {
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
        } header: { Text("Date").font(.caption.bold()).textCase(.uppercase) } footer: {
            if !filter.validDates { Text("Choose an end date on or after the start date.") }
        }
    }

    private var currencies: [String] {
        Set(store.data["accounts"].array.map {
            $0["currency"].string.isEmpty ? store.currency : $0["currency"].string
        }).sorted()
    }

    private var unit: String { filter.useBase || filter.currency.isEmpty ? store.currency : filter.currency }
    private var valid: Bool { filter.validDates && filter.validBounds(in: unit) }

    private func bound(_ label: String, _ value: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption.weight(.medium)).foregroundStyle(Color.budgetMuted)
            TextField("Any", text: value).keyboardType(.decimalPad).accessibilityLabel(label)
        }
    }

    private var amount: some View {
        Section {
            HStack(spacing: 16) {
                bound("From (≥)", $filter.minimum)
                Divider()
                bound("To (≤)", $filter.maximum)
            }
            Toggle("Base currency", isOn: $filter.useBase)
            if currencies.count > 1 || !filter.currency.isEmpty {
                Picker("Currency", selection: $filter.currency) {
                    Text("All").tag("")
                    ForEach(currencies, id: \.self) { Text($0).tag($0) }
                }.accessibilityIdentifier("transactions.currency")
            }
        } header: { Text("Amount").font(.caption.bold()).textCase(.uppercase) } footer: {
            if !filter.validBounds(in: unit) {
                Text("Use positive amounts with From no greater than To.").foregroundStyle(Color.budgetNegative)
            } else {
                Text("When enabled, filter by the \(store.currency) equivalent. Missing rates are skipped.")
            }
        }
    }

    private func include(_ title: String, _ icon: String, _ color: Color, _ selection: Binding<RegisterInclusion>) -> some View {
        let layout = size >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
        return layout {
            HStack(spacing: 9) {
                Image(systemName: icon).font(.callout.weight(.medium)).foregroundStyle(color)
                    .frame(width: 32, height: 32).background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
                Text(title)
            }
            if size < .xxLarge { Spacer(minLength: 2) }
            Picker(title, selection: selection) {
                ForEach(RegisterInclusion.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented).labelsHidden().frame(maxWidth: size >= .xxLarge ? .infinity : 190)
                .accessibilityIdentifier("include." + title)
        }.frame(minHeight: 38)
    }

    @ViewBuilder private var inclusions: some View {
        Section {
            include("Refunds", "arrow.uturn.backward", .budgetPositive, $filter.refunds)
            include("Transfers", "arrow.left.arrow.right", .accentColor, $filter.transfers)
            include("Scheduled", "calendar.badge.clock", .orange, $filter.scheduled)
            include("Links", "link", .budgetMuted, $filter.links)
        } header: { Text("Include").font(.caption.bold()).textCase(.uppercase) }
        Section {
            Picker(selection: $filter.transferDirection) {
                Text("All kinds").tag("")
                Text("Incoming").tag("Incoming")
                Text("Outgoing").tag("Outgoing")
            } label: { LedgerFieldLabel(title: "Transfer kinds", symbol: "arrow.triangle.branch") }
            .disabled(filter.transfers == .exclude)
            .onChange(of: filter.transfers) { if filter.transfers == .exclude { filter.transferDirection = "" } }
        } footer: {
            Text(filter.transfers == .exclude ? "Transfers are excluded above, so transfer kinds have no effect." : "Filter the incoming or outgoing side of linked transfers.")
        }
    }

    private func names(_ field: String, empty: String, icon: String) -> [LedgerOption] {
        var values = Set<String>()
        for row in store.data["transactions"].array {
            if field == "tags" {
                for part in [row] + row["splits"].array { values.formUnion(part[field].array.map(\.string)) }
            } else { values.insert(row[field].string) }
        }
        values.remove("")
        return [LedgerOption("", empty, icon: icon)] + values.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            .map { LedgerOption($0, $0, icon: icon) }
    }

    private func narrow(_ title: String, _ icon: String, _ values: Binding<Set<String>>, options: @escaping () -> [LedgerOption]) -> some View {
        NavigationLink {
            RegisterChoices(title: title, options: options(), selection: values)
        } label: {
            LabeledContent {
                Text(values.wrappedValue.isEmpty ? "All" : "\(values.wrappedValue.count) selected")
            } label: { LedgerFieldLabel(title: title, symbol: icon) }
        }.accessibilityLabel(title)
    }

    private var choices: some View {
        Section {
            narrow("Accounts", "wallet.bifold", $filter.accounts) { store.data["accounts"].array.map(\.ledgerOption) }
            narrow("Categories", "square.grid.2x2", $filter.categories) {
                [LedgerOption("uncategorized", "Uncategorized", icon: "questionmark")]
                    + Ledger.categories(store.data["categories"].array, date: store.day)
            }
            narrow("Tags", "tag", $filter.tags) { names("tags", empty: "No tags", icon: "tag") }
            narrow("Payees", "storefront", $filter.payees) { names("payee", empty: "No payee", icon: "storefront") }
            narrow("Groups", "square.stack", $filter.groups) { names("groupId", empty: "No group", icon: "square.stack") }
        } header: { Text("Narrow down").font(.caption.bold()).textCase(.uppercase) } footer: {
            Text("Select several items or find transactions without tags, a payee or a group.")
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
                dates.listRowInsets(EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 14))
                Section {
                    Picker("Type", selection: $filter.type) {
                        Text("All").tag("")
                        Text("↙ Income").tag("income")
                        Text("↗ Expense").tag("expense")
                    }.pickerStyle(.segmented).labelsHidden().controlSize(.large)
                        .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                } header: { Text("Type").font(.caption.bold()).textCase(.uppercase) }
                amount.listRowInsets(EdgeInsets(top: 5, leading: 16, bottom: 5, trailing: 16))
                inclusions.listRowInsets(EdgeInsets(top: 1, leading: 14, bottom: 1, trailing: 14))
                choices.listRowInsets(EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 14))
                Section { statuses } header: { Text("Status").font(.caption.bold()).textCase(.uppercase) }
            }
            .environment(\.defaultMinListRowHeight, 44)
            .contentMargins(.top, 2, for: .scrollContent)
            .scrollDismissesKeyboard(.interactively)
            .tint(Color.budgetAction)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                let matches = valid ? count(filter) : 0
                Button {
                    apply(filter)
                    dismiss()
                } label: {
                    Text(valid ? (matches == 1 ? "Show 1 transaction" : "Show \(matches) transactions") : "Apply")
                        .font(.headline).frame(maxWidth: .infinity, minHeight: 28)
                }
                .accessibilityLabel("Apply")
                .accessibilityValue("\(matches) matches")
                .buttonStyle(.borderedProminent).tint(Color.budgetAction).controlSize(.large)
                .disabled(!valid).padding(.horizontal, 20).padding(.vertical, 8)
                .background(Color.budgetCanvas)
            }
            .listSectionSpacing(6)
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .navigationTitle("Filters")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Reset") {
                        filter = RegisterFilter()
                        custom = false
                    }.disabled(!filter.hasFilters && !custom).accessibilityLabel("Reset Filters")
                }
            }
        }
        .presentationDragIndicator(.visible)
        .onAppear { if dateTitle == "Custom" { custom = true } }
    }
}

private struct RegisterChoices: View {
    let title: String
    let options: [LedgerOption]
    @Binding var selection: Set<String>
    @State private var search = ""

    var body: some View {
        List {
            Section {
                ForEach(options.filter { search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) }) { option in
                    Button {
                        if !selection.insert(option.id).inserted { selection.remove(option.id) }
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: option.icon.isEmpty ? "tag" : option.icon)
                                .foregroundStyle(option.tint).font(.subheadline)
                                .frame(width: 30, height: 30)
                                .background(option.tint.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                            Text(option.title).foregroundStyle(.primary).lineLimit(2)
                            Spacer()
                            if !option.subtitle.isEmpty {
                                Text(option.subtitle).font(.caption.weight(.medium)).foregroundStyle(Color.budgetMuted)
                                    .padding(4).overlay(RoundedRectangle(cornerRadius: 6).stroke(.quaternary))
                            }
                            Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint)
                                .opacity(selection.contains(option.id) ? 1 : 0)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel(option.title)
                        .accessibilityAddTraits(selection.contains(option.id) ? .isSelected : [])
                }
            } footer: {
                Text(selection.isEmpty ? "Nothing picked · all \(title.lowercased())." : "\(selection.count) selected · matches any selection.")
            }
        }
        .scrollContentBackground(.hidden).background(Color.budgetCanvas)
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            RegisterSearch(text: $search, placeholder: "Search \(title.lowercased())")
                .frame(height: 48).padding(.horizontal, 12)
        }
        .toolbar {
            if !selection.isEmpty { ToolbarItem(placement: .topBarTrailing) { Button("Clear") { selection = [] } } }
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
