import SwiftUI

struct BatchEdit: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]
    let onSave: () -> Void
    @State private var category = ""
    @State private var payee = ""
    @State private var tags = [String]()
    @State private var group = ""
    @State private var clear = false
    @State private var visibility = ""
    private var canCategorize: Bool {
        rows.allSatisfy { $0["type"].string != "transfer" && $0["splits"].array.isEmpty && $0["refundOf"].isNull }
    }
    private var protectedRows: Bool { rows.contains { !$0["transferId"].isNull } }
    private var empty: Bool {
        !clear && tags.isEmpty && [category, payee, group, visibility].allSatisfy { $0.ledgerTrim.isEmpty }
    }
    var body: some View {
        LedgerForm(
            title: "Edit \(rows.count) Transactions", label: "Apply", disabled: empty || protectedRows || rows.isEmpty,
            modified: !empty, action: save
        ) {
            if protectedRows {
                Text("Deselect linked transfers to edit.")
            } else {
                Section {
                    LedgerChooser(
                        title: "Category", selection: $category,
                        choices: Ledger.categories(store.data["categories"].array, date: store.day), empty: "Unchanged"
                    )
                    .disabled(!canCategorize)
                    LedgerField("Payee", $payee, hint: "Unchanged")
                    TagField(title: "Tags to add", selection: $tags, source: store.tagSource)
                    LedgerField("Group", $group, hint: "Unchanged").disabled(clear)
                    Toggle("Remove from Groups", isOn: $clear)
                    Picker("Budget", selection: $visibility) {
                        Text("Unchanged").tag("")
                        Text("Include").tag("include")
                        Text("Exclude").tag("exclude")
                    }
                } footer: {
                    if !canCategorize {
                        Text("Edit splits, linked refunds and transfers separately.")
                    }
                }
                Section("Selection") { ForEach(rows) { TransactionRow(entry: $0) } }
            }
        }
    }
    private func save() async throws {
        let updates = rows.map { source in
            var row = source
            if !category.isEmpty { row["categoryId"] = .string(category) }
            if !payee.ledgerTrim.isEmpty { row.ledgerSet("payee", payee) }
            if clear { row.remove("groupId") } else if !group.ledgerTrim.isEmpty { row.ledgerSet("groupId", group) }
            if !tags.isEmpty {
                row["tags"] = .array(TagNames.unique(row["tags"].array.map(\.string) + tags).map(JSON.string))
            }
            if !visibility.isEmpty { row["excluded"] = .bool(visibility == "exclude") }
            return row
        }
        try await store.save(["kind": "editRows", "label": "Bulk edit", "rows": .array(updates)])
        onSave()
    }
}

struct TransactionTemplates: View {
    @Environment(BudgetStore.self) private var store
    @State private var editing: JSON?
    @State private var remove: JSON?
    @State private var adding = false
    @State private var error: String?
    var body: some View {
        List {
            ForEach(store.data["templates"].array) { template in
                Section(template["name"].string) {
                    TransactionRow(entry: template["entry"])
                    if store.canEdit {
                        Button("Use Template", systemImage: "doc.on.doc") { editing = template["entry"] }
                        Button("Remove", systemImage: "trash", role: .destructive) { remove = template }.disabled(!store.online)
                    }
                }
            }
        }
        .overlay {
            if store.data["templates"].array.isEmpty {
                ContentUnavailableView {
                    Label("No Templates", systemImage: "doc.on.doc")
                } description: {
                    Text("Templates fill in the details of a new transaction. You can review and change them before saving.")
                    if store.canEdit {
                        Text(store.online
                             ? "To create one, open More Details in a transaction and enter a template name."
                             : "Connect to save a template.")
                    }
                } actions: {
                    if store.canEdit && store.online
                        && store.data["accounts"].array.contains(where: { !$0.valuedAccount && !$0["archived"].bool })
                    {
                        Button {
                            adding = true
                        } label: {
                            BudgetActionLabel(title: "Add Transaction", systemImage: "plus")
                        }
                        .buttonStyle(.borderedProminent).controlSize(.large)
                    }
                }
            }
        }
        .budgetPanel().navigationTitle("Templates")
        .sheet(isPresented: $adding) { TransactionEditor() }
        .sheet(item: $editing) { TransactionEditor(prefill: $0) }
        .confirmationDialog(
            "Remove this template?", isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }),
            presenting: remove
        ) { t in
            Button("Remove", role: .destructive) {
                Task {
                    do { try await store.save(["kind": "removeTemplate", "id": .string(t.id)]) } catch {
                        self.error = error.localizedDescription
                    }
                }
            }
        }
        .ledgerError($error)
    }
}

struct TransactionTrash: View {
    @Environment(BudgetStore.self) private var store
    @State private var purge: JSON?
    @State private var error: String?
    var body: some View {
        List {
            ForEach(store.data["trash"].array.reversed()) { group in
                Section(dayLabel(String(group["date"].string.prefix(10)))) {
                    ForEach(group["rows"].array) { TransactionRow(entry: $0) }
                    if store.canEdit && store.online {
                        Button("Restore", systemImage: "arrow.uturn.backward") { save("restoreRows", group) }
                        Button("Delete Permanently", role: .destructive) { purge = group }
                    }
                }
            }
        }
        .overlay {
            if store.data["trash"].array.isEmpty {
                ContentUnavailableView {
                    Label("Trash Is Empty", systemImage: "trash")
                } description: {
                    Text("Deleted transactions appear here until you restore or permanently delete them.")
                }
            }
        }
        .budgetPanel().navigationTitle("Trash")
        .confirmationDialog(
            "Delete permanently?", isPresented: Binding(get: { purge != nil }, set: { if !$0 { purge = nil } }),
            titleVisibility: .visible, presenting: purge
        ) { group in
            Button("Delete Permanently", role: .destructive) { save("purgeRows", group) }
        } message: { group in
            Text("This will permanently delete \(group["rows"].array.count) transactions. You can’t recover them.")
        }
        .ledgerError($error)
    }
    private func save(_ kind: String, _ group: JSON) {
        Task {
            do { try await store.save(["kind": .string(kind), "id": .string(group.id)]) } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct LedgerMatch: Identifiable {
    let first: JSON
    let second: JSON
    var id: String { first.id + ":" + second.id }
    var action: JSON {
        return ["kind": "mergeDuplicate", "keep": .string(first.id), "remove": .string(second.id)]
    }
    static func eligible(_ rows: [JSON]) -> [JSON] {
        let refunded = Set(rows.compactMap { $0["refundOf"].isNull ? nil : $0["refundOf"].string })
        return rows.filter {
            $0["paymentId"].isNull && $0["transferId"].isNull && $0["refundOf"].isNull && !refunded.contains($0.id)
        }
        .sorted { $0["date"].string > $1["date"].string }
    }
    // Transfers use the household engine. The seven-day window here applies only to duplicates.
    static func duplicates(_ rows: [JSON]) -> [LedgerMatch] {
        let eligible = eligible(rows)
        var groups = [Int: [JSON]]()
        var pairs = [LedgerMatch]()
        var limit = ""
        var day = ""
        for row in eligible {
            if day != row["date"].string {
                day = row["date"].string
                limit = shifted(day, by: 7)
            }
            let amount = row["amount"].int
            for other in (groups[amount] ?? []).reversed() {
                if other["date"].string > limit { break }
                guard !other["dismissed"].array.contains(row["id"]), !row["dismissed"].array.contains(other["id"]),
                    row["accountId"] == other["accountId"], row["type"] == other["type"],
                    row["providerId"].isNull || other["providerId"].isNull,
                    row["review"].bool || other["review"].bool
                        || row["payee"].string.lowercased() == other["payee"].string.lowercased()
                else { continue }
                let swap = !row["providerId"].isNull || !row["occurrence"].isNull
                pairs.append(LedgerMatch(first: swap ? row : other, second: swap ? other : row))
                if pairs.count == 100 { return pairs }
            }
            groups[amount, default: []].append(row)
        }
        return pairs
    }
}

struct MatchReview: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showingDuplicates: Bool?
    @State private var pending: JSON?
    @State private var review: LedgerMatch?
    @State private var error: String?
    @State private var candidates = [LedgerMatch]()
    private var rows: [JSON] { store.data["transactions"].array }
    private var pendingRows: [JSON] {
        rows.filter { $0["pending"].bool && $0["transferId"].isNull }
            .sorted { $0["date"].string > $1["date"].string }
    }
    private var editable: Bool { store.canEdit && store.online }

    var body: some View {
        let holds = pendingRows
        let duplicates = showingDuplicates ?? (holds.isEmpty && !candidates.isEmpty)
        List {
            Section {
                let picker = Picker("Review", selection: Binding(get: { duplicates }, set: { showingDuplicates = $0 })) {
                    Text("Pending (\(holds.count))").tag(false)
                    Text("Duplicates (\(candidates.count)\(candidates.count == 100 ? "+" : ""))").tag(true)
                }
                if typeSize >= .xxLarge {
                    picker.pickerStyle(.menu)
                } else {
                    picker.pickerStyle(.segmented)
                }
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
            if duplicates && !candidates.isEmpty {
                ForEach(candidates) { pair in
                    duplicateCard(pair)
                }
            } else if !duplicates && !holds.isEmpty {
                Section {
                    ForEach(holds) { row in
                        TransactionLink(entry: row) {
                            TransactionRow(entry: row, showPending: false)
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            if editable {
                                Button("Post", systemImage: "checkmark.circle") { pending = row }
                                    .tint(Color.budgetAction).disabled(store.busy)
                            }
                        }
                        if editable {
                            Button { pending = row } label: {
                                Label("Mark as Posted", systemImage: "checkmark.circle")
                                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                            }
                            .buttonStyle(.borderless).disabled(store.busy)
                            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                            .accessibilityIdentifier("pending.post." + row.id)
                        }
                    }
                } footer: {
                    Text("Pending transactions count toward your balance and spending once they post.")
                }
            } else {
                ContentUnavailableView {
                    Label(duplicates ? "No Possible Duplicates" : "Nothing Pending", systemImage: "checkmark.circle")
                } description: {
                    Text(duplicates ? "Transactions with matching amounts and nearby dates appear here."
                         : "Transactions waiting to post will appear here.")
                }
                .listRowBackground(Color.clear)
            }
        }
        .budgetPanel().navigationTitle("Pending & Duplicates")
        .toolbar {
            NavigationLink {
                TransferMatchesScreen()
            } label: {
                Label("Transfer Matches", systemImage: "arrow.left.arrow.right")
            }
        }
        .task(id: store.data["revision"]) {
            candidates = LedgerMatch.duplicates(rows)
        }
        .confirmationDialog(
            "Post this transaction?", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible, presenting: pending
        ) { row in
            Button("Mark as Posted") { save(["kind": "resolvePending", "id": row["id"]]) }
        } message: { row in
            if !row["paymentId"].isNull {
                Text("This posts all contributions to the shared payment.")
            } else {
                Text("Include \(row["payee"].string) in your balance and reports.")
            }
        }
        .sheet(item: $review) { pair in
            let date = dayLabel(pair.first["date"].string)
            LedgerForm(title: "Merge Duplicates", label: "Merge into \(date)", bottomConfirmation: true,
                       action: { try await store.save(pair.action) }) {
                Section {
                    DuplicateComparison(pair: pair, reviewing: true)
                } footer: {
                    Text("The entry you keep will include notes, tags and categories from the removed entry where possible.")
                }
            }
            .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .ledgerError($error)
    }
    private func duplicateCard(_ pair: LedgerMatch) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 12) {
                DuplicateComparison(pair: pair)
                if editable {
                    let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout(spacing: 12))
                    layout {
                        if typeSize < .xxLarge { Spacer() }
                        Button {
                            save(["kind": "dismissMatch", "left": pair.first["id"], "right": pair.second["id"]])
                        } label: {
                            Text("Keep Both")
                        }.buttonStyle(.bordered)
                        Button {
                            review = pair
                        } label: {
                            Text("Review")
                        }.buttonStyle(.borderedProminent).tint(Color.budgetAction)
                    }.font(.subheadline.weight(.medium)).controlSize(.regular).frame(minHeight: 44).disabled(store.busy)
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(Color.budgetCard)
        }
    }

    private func save(_ action: JSON) {
        Task {
            do { try await store.save(action) } catch { self.error = error.localizedDescription }
        }
    }
}

private struct DuplicateComparison: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let pair: LedgerMatch
    var reviewing = false

    private func payee(_ row: JSON) -> String {
        row["payee"].string.isEmpty ? row.ledgerType.capitalized : row["payee"].string
    }

    private func details(_ row: JSON) -> [(label: String, value: String)] {
        let source = row.bankEntry ? "Bank sync" : !row["occurrence"].isNull ? "Scheduled"
            : row["source"] == "csv" ? "Import" : "Manual"
        let unit = store.account(row["accountId"].string)["currency"].string
        let parts = row["splits"].array.map { part in
            let amount = store.money(part["amount"].int, unit)
            let category = store.planCategoryLabel(part["categoryId"].string)
            return (["\(category) \(amount)", part["note"].string] + part["tags"].array.map(\.string))
                .filter { !$0.isEmpty }.joined(separator: " · ")
        }
        let category = parts.isEmpty ? store.planCategoryLabel(row["categoryId"].string) : parts.joined(separator: ", ")
        let original = row["originalAmount"].isNull ? "" : store.money(row["originalAmount"].int, row["originalCurrency"].string)
        return [
            ("Payee", payee(row)), ("Source", source), ("Category", category),
            ("Status", row["pending"].bool ? "Pending" : "Posted"),
            ("Review", row["review"].bool ? "Needs review" : "Reviewed"),
            ("Reports", row["excluded"].bool ? "Excluded" : "Included"),
            ("Note", row["note"].string), ("Tags", row["tags"].array.map(\.string).joined(separator: ", ")),
            ("Time", row["time"].string), ("Method", row["method"].string), ("Location", row["location"].string),
            ("URL", row["url"].string), ("Reference", row["reference"].string),
            ("Original amount", original), ("Original payee", row["rawPayee"].string)
        ]
    }

    private func column(_ row: JSON, label: String, values: [String]) -> some View {
        let color: Color = row.id == pair.first.id ? .budgetPositive : .budgetNegative
        return VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.subheadline.weight(.medium)).foregroundStyle(reviewing ? color : Color.budgetMuted)
            Text(dayLabel(row["date"].string)).font(.headline)
            ForEach(values.indices, id: \.self) { index in
                Text(values[index]).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    var body: some View {
        let account = store.account(pair.first["accountId"].string)
        let samePayee = payee(pair.first) == payee(pair.second)
        let fields = zip(details(pair.first), details(pair.second))
        let differences = fields.filter { $0.value != $1.value }
        let shared = fields.compactMap { a, b -> String? in
            guard a.value == b.value, !a.value.isEmpty else { return nil }
            switch (a.label, a.value) {
            case ("Payee", _), ("Status", "Posted"), ("Review", "Reviewed"), ("Reports", "Included"): return nil
            default: return a.value
            }
        }
        let reverse = !reviewing && pair.first["date"].string > pair.second["date"].string
        let same = pair.first["date"] == pair.second["date"]
        VStack(alignment: .leading, spacing: 8) {
            LabeledContent {
                SignedAmount(amount: pair.first["amount"].int, currency: account["currency"].string)
            } label: {
                Text(samePayee ? payee(pair.first) : account["name"].string)
            }.font(.headline)
            let labels = (samePayee ? [account["name"].string] : []) + shared
            if !labels.isEmpty {
                Text(labels.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.budgetMuted)
            }
            let layout = size >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 14))
                : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
            layout {
                ForEach(0..<2, id: \.self) { index in
                    let first = (index == 0) != reverse
                    let label = reviewing ? (first ? "Keep" : "Remove") :
                        same ? "Entry \(index + 1)" : (index == 0 ? "Earlier" : "Later")
                    column(first ? pair.first : pair.second, label: label, values: differences.map { a, b in
                        let field = first ? a : b
                        return "\(field.label) · \(field.value.isEmpty ? "None" : field.value)"
                    })
                }
            }
            .padding(12)
            .background(Color.budgetMuted.opacity(0.07), in: RoundedRectangle(cornerRadius: 14))
        }
    }
}
