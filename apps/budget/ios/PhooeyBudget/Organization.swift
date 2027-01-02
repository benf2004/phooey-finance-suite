import SwiftUI
import PhotosUI

struct MoneySetupLinks: View {
    var body: some View {
        NavigationLink { CategoryLibrary() } label: { Label("Categories", systemImage: "square.grid.2x2.fill") }
        NavigationLink { TagLibrary() } label: { Label("Tags", systemImage: "tag.fill") }
        NavigationLink { PayeeLibrary() } label: { Label("Payees", systemImage: "storefront.fill") }
    }
}

struct OrganizeScreen: View {
    @Environment(BudgetStore.self) private var store

    var body: some View {
        List {
            Section("Money setup") { MoneySetupLinks() }
            Section("Transactions") {
                NavigationLink { RuleLibrary() } label: { Label("Rules", systemImage: "wand.and.stars") }
                    .badge(store.data["rules"].array.count)
                NavigationLink { TransactionTemplates() } label: {
                    Label("Transaction Templates", systemImage: "doc.on.doc.fill")
                }
            }
        }.budgetPanel().navigationTitle("Organize")
    }
}

struct CategoryTree {
    struct Row: Identifiable {
        let item: JSON
        let depth: Int
        let hasChildren: Bool
        var id: String { item.id }
    }

    let rows: [Row]
    let matches: Int

    static func ordered(_ categories: [JSON]) -> [JSON] {
        categories.sorted {
            ($0["position"].isNull ? Int.max : $0["position"].int)
                < ($1["position"].isNull ? Int.max : $1["position"].int)
        }
    }

    init(categories: [JSON], date: String, expanded: Set<String>, search: String) {
        let ordered = Self.ordered(categories)
        let byParent = Dictionary(grouping: ordered) { $0.parent(on: date) }
        let query = search.ledgerTrim
        let found = ordered.filter { query.isEmpty || $0.planName.localizedStandardContains(query) }
        matches = found.count
        // Include ancestors in search results without changing the user's disclosure state.
        var included = Set(found.map(\.id))
        if !query.isEmpty {
            let parent = Dictionary(uniqueKeysWithValues: ordered.map { ($0.id, $0.parent(on: date)) })
            for item in found {
                var id = item.id
                while let next = parent[id], !next.isEmpty, included.insert(next).inserted { id = next }
            }
        }
        var visible: [Row] = []
        let ids = Set(ordered.map(\.id))
        func append(_ item: JSON, depth: Int) {
            guard included.contains(item.id) else { return }
            let children = byParent[item.id] ?? []
            visible.append(Row(item: item, depth: depth, hasChildren: !children.isEmpty))
            if expanded.contains(item.id) || !query.isEmpty {
                for child in children { append(child, depth: depth + 1) }
            }
        }
        for root in ordered where !ids.contains(root.parent(on: date)) { append(root, depth: 0) }
        rows = visible
    }
}

struct CategoryLibrary: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selected: JSON?
    @State private var search = ""
    @State private var expanded = Set<String>()
    @State private var ordering = false
    private var date: String { store.result["currentPeriod"]["start"].string }
    private var editable: Bool { store.canEdit && store.online }
    private var searching: Bool { !search.ledgerTrim.isEmpty }

    var body: some View {
        let categories = store.data["categories"].array
        let tree = CategoryTree(categories: categories, date: date, expanded: expanded, search: search)
        List {
            HStack {
                Text(tree.matches == 1 ? "1 category" : "\(tree.matches) categories")
                    .font(.footnote).foregroundStyle(Color.budgetMuted)
                Spacer()
                if editable && categories.count > 1 && !searching {
                    Button { ordering = true } label: {
                        Label("Reorder", systemImage: "arrow.up.arrow.down")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(Color.budgetInk)
                            .padding(.horizontal, 13).padding(.vertical, 7).budgetGlass(Capsule())
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain).disabled(store.busy)
                }
            }
            .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            if tree.rows.isEmpty {
                if searching {
                    ContentUnavailableView.search(text: search).listRowBackground(Color.clear)
                } else {
                    ContentUnavailableView("No categories", systemImage: "square.grid.2x2")
                        .listRowBackground(Color.clear)
                }
            } else {
                Section {
                    ForEach(tree.rows) { row in
                        categoryRow(row)
                            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 4))
                            .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                    }
                }.listRowBackground(Color.budgetCard)
            }
        }
        .budgetPanel().listSectionSpacing(4)
        .environment(\.defaultMinListRowHeight, 44)
        .navigationTitle("Categories")
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Search categories")
        .toolbar {
            if editable {
                Button("Add Category", systemImage: "plus") { selected = ["id": .string(newID())] }
            }
        }
        .sheet(item: $selected) { CategoryEditor(initial: $0, start: date) }
        .sheet(isPresented: $ordering) { PlanOrder(store: store, date: date) }
    }

    private func categoryRow(_ row: CategoryTree.Row) -> some View {
        let item = row.item
        let disclose = row.hasChildren && !searching
        let open = expanded.contains(row.id)
        return HStack(spacing: 0) {
            Button {
                if disclose {
                    withAnimation(reduceMotion ? nil : .snappy) {
                        if open { expanded.remove(row.id) } else { expanded.insert(row.id) }
                    }
                } else { selected = item }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: open ? "chevron.down" : "chevron.forward")
                        .font(.footnote.weight(.semibold)).foregroundStyle(Color.budgetMuted)
                        .frame(width: 14).opacity(disclose ? 1 : 0).accessibilityHidden(true)
                    CategoryIcon(category: item, size: 28, date: date)
                    Text(item.planName).font(.body.weight(row.depth == 0 ? .semibold : .regular))
                        .multilineTextAlignment(.leading).foregroundStyle(Color.budgetInk)
                    if item["archived"].bool {
                        Text("Archived").font(.caption2.weight(.medium)).foregroundStyle(Color.budgetMuted)
                            .padding(.vertical, 3).padding(.horizontal, 6)
                            .background(Color.budgetMuted.opacity(0.11), in: Capsule())
                    }
                }
                .padding(.leading, 14 + CGFloat(row.depth * 18))
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(disclose ? (open ? "Expanded" : "Collapsed") : "")
            .accessibilityIdentifier("categories.row." + item.id)
            Menu {
                Button(editable ? "Edit category" : "View category", systemImage: editable ? "pencil" : "info.circle") {
                    selected = item
                }
                if editable && !item["archived"].bool && row.depth < 2 {
                    Button("Add subcategory", systemImage: "plus") {
                        expanded.insert(item.id)
                        selected = ["id": .string(newID()), "parentId": item["id"]]
                    }
                }
            } label: {
                Image(systemName: "ellipsis").font(.body.weight(.bold)).foregroundStyle(Color.budgetMuted)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Options for " + item.planName)
            .accessibilityIdentifier("categories.options." + item.id)
        }
    }
}

private struct CategoryEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let initial: JSON
    @State private var item: JSON
    private let period: String
    @State private var replacement = ""
    @State private var confirming = false
    @State private var error: String?
    init(initial: JSON, start: String) {
        self.initial = initial
        var value = initial
        value.ledgerSet("parentId", initial.parent(on: start))
        _item = State(initialValue: value)
        period = start
    }
    private var existing: Bool { !initial["name"].string.isEmpty }
    private var choices: [LedgerOption] {
        Ledger.categories(store.data["categories"].array, date: period, except: item.id)
    }
    private var canEdit: Bool { store.canEdit && store.online }
    var body: some View {
        let appearance = store.categoryAppearance(item, on: period, draft: true)
        return LedgerForm(
            title: existing ? "Category" : "Add Category", disabled: item["name"].string.ledgerTrim.isEmpty,
            draft: [item, .strings(period, replacement)],
            action: {
                var value = item
                if value["defaultTags"].isNull { value["defaultTags"] = [] }
                try await store.save(["kind": "category", "value": value, "effective": .string(period)])
            }
        ) {
            Section {
                HStack {
                    CategoryBadge(appearance: appearance, size: 40)
                    TextField("Name", text: $item.ledgerString("name")).font(.headline)
                }.padding(.vertical, 5)
                LedgerChooser(
                    title: "Parent", selection: $item.ledgerString("parentId"), choices: choices, empty: "Top level")
                TagField(title: "Default tags", selection: $item.ledgerTags("defaultTags"), source: store.tagSource)
            } footer: {
                if existing && item["parentId"].string != initial.parent(on: period) {
                    Text("This move applies from the start of the current budget period. Earlier periods keep the previous parent.")
                }
            }.disabled(!canEdit)
            Section("Appearance") {
                CategoryIconPicker(selection: $item.ledgerString("icon"), appearance: appearance)
                ColorPicker(
                    "Color",
                    selection: Binding(
                        get: { appearance.tint() },
                        set: { item["color"] = .string(Ledger.hex($0)) }), supportsOpacity: false)
                Button("Reset Appearance") {
                    item.remove("icon")
                    item.remove("color")
                }
            }.disabled(!canEdit)
            if existing && canEdit {
                Section {
                    Toggle("Archive Category", isOn: $item.ledgerBool("archived"))
                    DisclosureGroup("Replace Category") {
                        LedgerChooser(title: "Move to", selection: $replacement, choices: choices, empty: "Choose")
                        Button("Replace and Archive", role: .destructive) { confirming = true }.disabled(
                            replacement.isEmpty)
                    }
                } footer: {
                    Text("Past purchases and rules move to the new category.")
                }
            }
        }
        .confirmationDialog(
            "Replace \(initial["name"].string) and archive it?", isPresented: $confirming, titleVisibility: .visible
        ) {
            Button("Replace and Archive", role: .destructive) {
                Task {
                    do {
                        try await store.save([
                            "kind": "removeCategory", "id": initial["id"], "replace": .string(replacement),
                        ])
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("This changes existing records and can’t be undone.")
        }
        .ledgerError($error)
    }
}

private struct PayeeSelection: Identifiable {
    let initial: JSON
    let rows: [PayeeRecord]
    var id: String { initial.id }
    var historyIDs: Set<String> { Set(rows.flatMap(\.transactionIDs)) }
}

struct PayeeLibrary: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected: PayeeSelection?
    @State private var toMerge = [JSON]()
    @State private var records = [PayeeRecord]()
    @State private var error: String?

    var body: some View {
        PayeeDirectory(records: records, editable: store.online && store.canEdit, showsTransactions: true) {
            EmptyView()
        } icon: { row in
            if row.transferOnly && !row.saved {
                LedgerSymbol(icon: "arrow.left.arrow.right", color: .budgetInk)
            } else if row.saved || store.session["merchantIcons"].bool || !store.online {
                BudgetMerchantIcon(name: row.name, size: 36)
            } else {
                LedgerSymbol(icon: "storefront", color: .indigo, initials: String(row.name.prefix(1)).uppercased())
            }
        } open: { rows in
            if let first = rows.first, first.saved {
                let ids = Set(rows.map(\.id))
                let payees = store.data["payees"].array.filter { ids.contains($0.id) }
                if rows.count > 1 { toMerge = payees }
                else if let item = payees.first { selected = PayeeSelection(initial: item, rows: rows) }
            } else {
                let initial: JSON = ["id": .string(newID()), "observed": .array(rows.map { .string($0.name) })]
                selected = PayeeSelection(initial: initial, rows: rows)
            }
        } ignore: { row in
            Task {
                do {
                    try await store.save([
                        "kind": "ignorePayees", "names": [.string(row.name)], "ignored": .bool(!row.ignored),
                    ])
                } catch { self.error = error.localizedDescription }
            }
        }
        .budgetPanel().navigationTitle("Payees")
        .sheet(item: $selected) { selection in
            if let row = selection.rows.first, row.ignored || (!row.saved && !(store.online && store.canEdit)) {
                NavigationStack {
                    PayeeActivity(title: row.name, ids: selection.historyIDs)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) { Button("Done") { selected = nil } }
                        }
                }
            } else {
                PayeeEditor(initial: selection.initial, historyIDs: selection.historyIDs)
            }
        }
        .confirmationDialog("Choose the payee to keep", isPresented: Binding(
            get: { !toMerge.isEmpty }, set: { if !$0 { toMerge = [] } }
        ), titleVisibility: .visible) {
            let payees = toMerge
            ForEach(payees) { item in
                Button(item["name"].string, role: .destructive) {
                    let actions: [JSON] = payees.filter { $0.id != item.id }.map {
                        ["kind": "mergePayees", "from": $0["id"], "to": item["id"]]
                    }
                    Task {
                        do { try await store.save(.array(actions)) } catch { self.error = error.localizedDescription }
                    }
                }
            }
        } message: {
            Text("Merge the selected payees, their aliases and linked transactions. This can’t be undone.")
        }
        .task(id: store.data["revision"]) {
            do {
                let directory = try store.evaluate("payeeDirectory", [store.data]).array
                records = directory.map { row in
                    let item = row["saved"]
                    let defaults = store.category(item["categoryId"].string)["name"].string
                    let last = row["last"].string
                    return PayeeRecord(
                        id: row["key"].string, name: row["name"].string, aliases: item["aliases"].array.map(\.string),
                        defaults: defaults, tags: item["tags"].array.map(\.string), uses: row["uses"].int,
                        lastUsedLabel: last.isEmpty ? "" : "Last used " + dayLabel(last),
                        saved: !item.isNull, ignored: row["ignored"].bool,
                        transactionNames: row["names"].array.map(\.string), transactionIDs: row["history"].array.map(\.string),
                        transferOnly: row["transferOnly"].bool)
                }.sorted {
                    if $0.saved != $1.saved { return $0.saved }
                    if !$0.saved && $0.uses != $1.uses { return $0.uses > $1.uses }
                    return $0.name.localizedStandardCompare($1.name) == .orderedAscending
                }
            } catch { self.error = error.localizedDescription }
        }
        .ledgerError($error)
    }
}

private struct PayeeActivity: View {
    @Environment(BudgetStore.self) private var store
    let title: String
    let ids: Set<String>
    @State private var search = ""

    var body: some View {
        let query = search.ledgerTrim
        let entries = store.data["transactions"].array.filter { entry in
            ids.contains(entry.id) && (query.isEmpty || entry["payee"].string.localizedStandardContains(query)
                || entry["rawPayee"].string.localizedStandardContains(query))
        }.sorted { $0["date"].string > $1["date"].string }
        List(entries) { entry in
            TransactionLink(entry: entry) {
                TransactionRow(entry: entry, showOriginal: true)
            }.accessibilityIdentifier("payee.transaction." + entry.id)
        }
        .overlay {
            if entries.isEmpty {
                if query.isEmpty { ContentUnavailableView("No Transactions", systemImage: "list.bullet") }
                else { ContentUnavailableView.search(text: query) }
            }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Payee or bank name")
        .budgetPanel().navigationTitle(title)
    }
}

extension JSON {
    var payeeAliases: [PayeeAlias] {
        let modes = self["aliasModes"].object
        return self["aliases"].array.map { PayeeAlias(text: $0.string, mode: modes[$0.string]?.string) }
    }
    mutating func setAliases(_ rows: [PayeeAlias]) {
        self["aliases"] = .array(rows.labels.map(JSON.string))
        if rows.modes.isEmpty { remove("aliasModes") }
        else { self["aliasModes"] = .object(rows.modes.mapValues(JSON.string)) }
    }
}

// Drive the preview from the editor, since a Form can defer offscreen rows.
// Saving always waits for results that correspond to the current draft.
struct BudgetPayeePreview {
    var selection = HistorySelection(limit: 5000)
    var matches = [PayeeHistoryItem]()
    var error: String?
    var loaded: JSON = .null

    static func query(_ value: JSON, _ revision: JSON) -> JSON {
        [value["id"], value["name"], value["aliases"], value["aliasModes"], revision]
    }

    func ready(_ request: JSON) -> Bool { loaded == request && error == nil }

    @MainActor static func load(_ store: BudgetStore, payee: JSON, except: String = "",
                                into state: Binding<BudgetPayeePreview>) async {
        let request = query(payee, store.data["revision"])
        if state.wrappedValue.ready(request) || payee["name"].string.ledgerTrim.isEmpty { return }
        do {
            try await Task.sleep(for: .milliseconds(250))
            let changes = try store.evaluate("previewPayee", [store.data, payee]).array
            let matches = changes.compactMap { change -> PayeeHistoryItem? in
                let before = change["before"]
                if before.id == except { return nil }
                let amount = store.money(before["amount"].int, store.account(before["accountId"].string)["currency"].string)
                let detail = [before["date"].string, before.ledgerType == "transfer" ? "Transfer" : "", amount]
                    .filter { !$0.isEmpty }.joined(separator: " · ")
                return PayeeHistoryItem(id: before.id, before: before["payee"].string, after: change["after"]["payee"].string,
                                        detail: detail)
            }
            state.wrappedValue.matches = matches
            state.wrappedValue.selection.refresh(matches.map(\.id))
            state.wrappedValue.error = nil
        } catch is CancellationError { return }
        catch { state.wrappedValue.error = error.localizedDescription }
        state.wrappedValue.loaded = request
    }
}

struct BudgetPayeeHistory: View {
    let query: JSON
    @Binding var preview: BudgetPayeePreview
    var body: some View {
        if preview.loaded != query {
            ProgressView("Checking past transactions")
        } else if let error = preview.error {
            Text(error)
        } else {
            PayeeHistory(matches: preview.matches, selection: $preview.selection)
        }
    }
}

private struct PayeeEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let initial: JSON
    @State private var item: JSON
    @State private var preparingIcon = false
    @State private var aliases: [PayeeAlias]
    @State private var destination = ""
    @State private var target = ""
    @State private var confirming = false
    @State private var error: String?
    @State private var preview = BudgetPayeePreview()
    private var previewQuery: JSON { BudgetPayeePreview.query(value, store.data["revision"]) }
    let historyIDs: Set<String>
    init(initial: JSON, historyIDs: Set<String>) {
        self.initial = initial
        self.historyIDs = historyIDs
        var value = initial
        value.remove("observed")
        _item = State(initialValue: value)
        var rows = initial.payeeAliases
        rows.addNames(initial["observed"].array.map(\.string), excluding: "")
        _aliases = State(initialValue: rows)
    }
    private var existing: Bool { !initial["name"].string.isEmpty }
    private var value: JSON {
        var value = item
        value.setAliases(aliases.filter { existing || $0.key != PayeeAlias(text: item["name"].string).key })
        value["domain"] = .string(item["domain"].string)
        return value
    }
    private var conflict: String? {
        let keys = Set(aliases.map(\.key) + [PayeeAlias(text: item["name"].string).key])
        return store.data["payees"].array.first { row in
            row.id != item.id && ([row["name"].string] + row["aliases"].array.map(\.string))
                .contains { keys.contains(PayeeAlias(text: $0).key) }
        }?["name"].string
    }
    private var setup: some View {
        Section {
            if !initial["observed"].array.isEmpty {
                LedgerChooser(title: target.isEmpty ? "Link to a Saved Payee" : "Linked to",
                              selection: $target, choices: store.data["payees"].array.map {
                    LedgerOption($0.id, $0["name"].string, $0["aliases"].ledgerText)
                }, empty: "New payee", symbol: "magnifyingglass", alwaysSearch: true)
                .onChange(of: target) {
                    item = store.data["payees"].array.first(where: { $0.id == target }) ?? ["id": initial["id"]]
                    aliases = item.payeeAliases
                    aliases.addNames(initial["observed"].array.map(\.string), excluding: item["name"].string)
                }
            }
            if target.isEmpty { TextField("Preferred name", text: $item.ledgerString("name"), axis: .vertical) }
            if item["name"].string.isEmpty, let first = initial["observed"].array.first {
                Button("Use \(first.string)") { item["name"] = first }
            }
            if let conflict { Label("\(conflict) already uses this name or alias.", systemImage: "exclamationmark.triangle") }
        }
    }
    var body: some View {
        LedgerForm(
            title: existing ? "Payee" : "Set Up Payee",
            disabled: preparingIcon || item["name"].string.ledgerTrim.isEmpty || aliases.hasDuplicate || conflict != nil || !preview.ready(previewQuery),
            draft: value,
            action: {
                guard preview.ready(previewQuery) else { throw BudgetFailure("Wait for the preview to finish.") }
                try await store.save(["kind": "payee", "value": value, "ids": .array(preview.selection.ids.map(JSON.string))])
            }
        ) {
            if !historyIDs.isEmpty {
                Section {
                    NavigationLink {
                        PayeeActivity(title: existing ? initial["name"].string : "Transactions", ids: historyIDs)
                    } label: {
                        LabeledContent("Transactions", value: "\(historyIDs.count)")
                    }.accessibilityIdentifier("payee.transactions")
                }
            }
            Group {
                setup
                AliasEditor(name: item["name"].string, aliases: $aliases, legacy: "Bank prefix", limit: 100)
                if !item["name"].string.ledgerTrim.isEmpty {
                    BudgetPayeeHistory(query: previewQuery, preview: $preview)
                }
                Section("Defaults") {
                    LedgerChooser(
                        title: "Category", selection: $item.ledgerString("categoryId"),
                        choices: Ledger.categories(store.data["categories"].array, date: store.today))
                    TagField(selection: $item.ledgerTags(), source: store.tagSource)
                    LedgerField("Location", $item.ledgerString("location"))
                    LedgerField("Website", $item.ledgerString("domain"), hint: "example.com or paste a URL", keyboard: .URL)
                    BudgetIconEditor(name: store.data["payees"].array.first(where: { $0.id == item.id })?["name"].string ?? "",
                        website: item["domain"].string,
                        saved: store.data["payees"].array.first(where: { $0.id == item.id })?["domain"].string ?? "",
                        custom: Binding(get: { item["customIcon"].string }, set: { item["customIcon"] = .string($0) }),
                        loading: $preparingIcon).id(item.id)
                }
            }.disabled(!store.online || !store.canEdit)

            if existing && store.online && store.canEdit && store.data["payees"].array.count > 1 {
                Section {
                    DisclosureGroup("Merge Payees") {
                        LedgerChooser(
                            title: "Merge into", selection: $destination,
                            choices: store.data["payees"].array.filter { $0.id != item.id }.map {
                                LedgerOption($0.id, $0["name"].string)
                            }, empty: "Choose")
                        Button("Merge Payees", role: .destructive) { confirming = true }.disabled(destination.isEmpty)
                    }
                }
            }
        }
        .task(id: previewQuery) {
            await BudgetPayeePreview.load(store, payee: value, into: $preview)
        }
        .confirmationDialog(
            "Merge \(initial["name"].string) into the selected payee?", isPresented: $confirming,
            titleVisibility: .visible
        ) {
            Button("Merge", role: .destructive) {
                Task {
                    do {
                        try await store.save(["kind": "mergePayees", "from": initial["id"], "to": .string(destination)])
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("This updates existing transactions and can’t be undone.")
        }
        .ledgerError($error)
    }
}

extension BudgetStore {
    var tagSource: TagSource {
        TagSource(limit: 100, length: 70) { self.tagLibrary.map { $0["name"].string } }
    }

    fileprivate var tagLibrary: [JSON] {
        let saved = data["tags"].array
        var keys = Set(saved.map { $0["name"].string.lowercased() })
        let rows = data["transactions"].array
        let observed =
            (rows + rows.flatMap { $0["splits"].array } + data["rules"].array + data["payees"].array)
            .flatMap { $0["tags"].array }
        let defaults = data["categories"].array.flatMap { $0["defaultTags"].array }
        let extra: [JSON] = (observed + defaults).compactMap { tag in
            guard keys.insert(tag.string.lowercased()).inserted else { return nil }
            return ["id": tag, "name": tag, "observed": true]
        }
        return saved + extra
    }
}

struct TagLibrary: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected: JSON?
    @State private var search = ""
    private var list: [JSON] {
        store.tagLibrary.filter { search.isEmpty || $0["name"].string.localizedCaseInsensitiveContains(search) }
            .sorted { $0["name"].string.localizedStandardCompare($1["name"].string) == .orderedAscending }
    }
    var body: some View {
        let visible = list
        let editable = store.online && store.canEdit
        List(visible) { row in
            Button {
                selected = row["observed"].bool ? ["id": .string(newID()), "name": row["name"]] : row
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "tag.fill").font(.footnote.weight(.semibold)).foregroundStyle(.white)
                        .frame(width: 30, height: 30).background(row.planName.budgetTagColor, in: Circle())
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(row.planName).fontWeight(.medium).foregroundStyle(Color.budgetInk)
                        if !row["reminder"].isNull {
                            Label(dayLabel(row["reminder"].string), systemImage: "bell")
                                .font(.footnote).foregroundStyle(Color.budgetMuted)
                        }
                    }
                    Spacer()
                    if editable {
                        Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(Color.budgetMuted)
                    }
                }.frame(minHeight: 36).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(!editable)
        }
        .budgetPanel().navigationTitle("Tags")
        .overlay {
            if visible.isEmpty {
                if !search.isEmpty { ContentUnavailableView.search(text: search) }
                else { ContentUnavailableView("No tags", systemImage: "tag") }
            }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .automatic))
        .toolbar {
            if store.canEdit && store.online {
                Button("Add Tag", systemImage: "plus") { selected = ["id": .string(newID())] }
            }
        }
        .sheet(item: $selected) { TagEditor(initial: $0) }
    }
}

private struct TagEditor: View {
    @Environment(BudgetStore.self) private var store
    @State private var item: JSON
    init(initial: JSON) { _item = State(initialValue: initial) }
    var body: some View {
        LedgerForm(
            title: "Tag", disabled: item["name"].string.ledgerTrim.isEmpty, draft: item,
            action: {
                try await store.save(["kind": "tag", "value": item])
            }
        ) {
            HStack(spacing: 12) {
                LedgerSymbol(icon: "tag.fill", color: item.planName.isEmpty ? .accentColor : item.planName.budgetTagColor)
                TextField("Name", text: $item.ledgerString("name")).font(.headline)
            }.padding(.vertical, 4)
            Section {
                Toggle(
                    "Remind Household",
                    isOn: Binding(
                        get: { !item["reminder"].isNull },
                        set: {
                            if $0 { item["reminder"] = .string(store.today) } else { item.remove("reminder") }
                        }))
                if !item["reminder"].isNull {
                    DatePicker(
                        "Date", selection: $item.ledgerDate("reminder", fallback: store.today), displayedComponents: .date)
                }
            } footer: {
                Text("Everyone in this household shares the reminder. Turn it off to clear it for everyone.")
            }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct RuleLibrary: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected: JSON?
    @State private var preview: JSON?
    @State private var search = ""
    @State private var error: String?
    private var editable: Bool { store.online && store.canEdit && !store.busy }
    private var ordered: [JSON] {
        store.data["rules"].array.sorted {
            ($0["priority"].isNull ? Int.max : $0["priority"].int)
                < ($1["priority"].isNull ? Int.max : $1["priority"].int)
        }
    }
    private func summary(_ rule: JSON) -> String {
        let options = ["match", "merchant", "noteMatch", "type", "source", "groupId"]
        var parts = options.map { rule[$0].string }.filter { !$0.isEmpty }
        if !rule["accountId"].isNull { parts.append(store.account(rule["accountId"].string)["name"].string) }
        if !rule["day"].isNull { parts.append("Day \(rule["day"].int)") }
        if !rule["minAmount"].isNull { parts.append("From " + store.money(rule["minAmount"].int)) }
        if !rule["maxAmount"].isNull { parts.append("Up to " + store.money(rule["maxAmount"].int)) }
        return parts.joined(separator: " · ")
    }
    private func effects(_ rule: JSON) -> String {
        var parts = [
            store.category(rule["categoryId"].string)["name"].string, rule["setPayee"].string, rule["setNote"].string,
        ]
        if !rule["exclude"].isNull { parts.append(rule["exclude"].bool ? "Exclude" : "Include") }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var body: some View {
        let rules = ordered
        let visible = rules.filter {
            search.isEmpty || (summary($0) + " " + effects($0) + " " + $0["tags"].ledgerText).localizedCaseInsensitiveContains(search)
        }
        List {
            Section {
                ForEach(visible) { rule in
                    HStack {
                        Button {
                            selected = rule
                        } label: {
                            HStack(spacing: 12) {
                                LedgerSymbol(icon: rule["paused"].bool ? "pause.fill" : "wand.and.stars",
                                             color: rule["paused"].bool ? .budgetMuted : .accentColor)
                                VStack(alignment: .leading, spacing: 5) {
                                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                                        Text(summary(rule)).fontWeight(.medium)
                                        if rule["paused"].bool {
                                            Text("Paused").font(.caption.weight(.semibold)).foregroundStyle(Color.budgetMuted)
                                                .padding(.horizontal, 7).padding(.vertical, 3)
                                                .background(Color.budgetMuted.opacity(0.1), in: Capsule())
                                                .fixedSize()
                                        }
                                    }
                                    let effect = effects(rule)
                                    if !effect.isEmpty {
                                        Label(effect, systemImage: "arrow.turn.down.right").font(.subheadline)
                                            .foregroundStyle(.secondary)
                                    }
                                    TagChips(names: rule["tags"].array.map(\.string))
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        Menu {
                            Button("Preview Matches", systemImage: "eye") { preview = rule }
                            if editable {
                                Button(
                                    rule["paused"].bool ? "Resume" : "Pause",
                                    systemImage: rule["paused"].bool ? "play" : "pause"
                                ) {
                                    var value = rule
                                    value["paused"] = .bool(!rule["paused"].bool)
                                    save(["kind": "rule", "value": value])
                                }
                                Button("Move Up", systemImage: "arrow.up") {
                                    save(["kind": "moveRule", "id": rule["id"], "direction": -1])
                                }
                                .disabled(rule.id == rules.first?.id)
                                Button("Move Down", systemImage: "arrow.down") {
                                    save(["kind": "moveRule", "id": rule["id"], "direction": 1])
                                }
                                .disabled(rule.id == rules.last?.id)
                            }
                        } label: {
                            Label("Rule Options", systemImage: "ellipsis").labelStyle(.iconOnly).frame(
                                width: 44, height: 44)
                        }
                    }
                }
            } footer: {
                if !visible.isEmpty {
                    Text("Aliases apply first. Only payee renames apply to transfers. Preview a rule to update past transactions.")
                }
            }
        }
        .budgetPanel().navigationTitle("Rules")
        .overlay {
            if visible.isEmpty {
                if search.isEmpty {
                    ContentUnavailableView("No rules", systemImage: "wand.and.stars",
                        description: Text("Rules can rename payees, assign categories and tag matching transactions."))
                } else { ContentUnavailableView.search(text: search) }
            }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .automatic))
        .toolbar {
            if editable { Button("Add Rule", systemImage: "plus") { selected = ["id": .string(newID())] } }
        }
        .sheet(item: $selected) { RuleEditor(initial: $0) }
        .sheet(item: $preview) { RulePreview(rule: $0) }
        .ledgerError($error)
    }
    private func save(_ action: JSON) {
        Task {
            do { try await store.save(action) } catch { self.error = error.localizedDescription }
        }
    }
}

private struct RuleEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var item: JSON
    @State private var createPayee = false
    @State private var choosingPayee = false
    @State private var payeeSearch = ""
    private var canCreatePayee: Bool {
        let name = item["setPayee"].string.ledgerTrim
        return !name.isEmpty && !store.data["payees"].array.contains {
            $0["name"].string.caseInsensitiveCompare(name) == .orderedSame
        }
    }
    @State private var minimum = ""
    @State private var maximum = ""
    @State private var day: String
    @State private var showConditions = false
    @State private var showActions = false
    @State private var initialized = false
    @State private var deleting = false
    @State private var error: String?
    init(initial: JSON) {
        _item = State(initialValue: initial)
        _day = State(initialValue: initial["day"].isNull ? "" : String(initial["day"].int))
    }
    private var existing: Bool { store.data["rules"].array.contains { $0.id == item.id } }
    private var unit: String {
        let account = store.account(item["accountId"].string)
        return account.id.isEmpty ? store.currency : account["currency"].string
    }
    private var extraConditions: Int {
        let fields = ["merchant", "noteMatch", "accountId", "groupId", "type", "source"]
        return (fields.map { item[$0].string } + [day, minimum, maximum]).filter { !$0.ledgerTrim.isEmpty }.count
    }
    private var extraActions: Int {
        [!item["setPayee"].string.ledgerTrim.isEmpty, !item["setNote"].string.ledgerTrim.isEmpty,
         !item["tags"].array.isEmpty, !item["exclude"].isNull].filter { $0 }.count
    }
    private var incomplete: Bool {
        (item["match"].string.ledgerTrim.isEmpty && extraConditions == 0)
            || (item["categoryId"].string.isEmpty && extraActions == 0)
    }
    var body: some View {
        LedgerForm(title: existing ? "Rule" : "Add Rule", disabled: incomplete, keyboardDone: true,
                   draft: [item, .strings(minimum, maximum, day)], action: save) {
            Group {
                Section {
                    LedgerField("Payee contains", $item.ledgerString("match"), hint: "e.g. Coffee")
                    DisclosureGroup(
                        extraConditions == 0 ? "More Conditions" : "More Conditions (\(extraConditions))",
                        isExpanded: $showConditions
                    ) { conditions }
                } header: {
                    Text("When")
                } footer: {
                    if showConditions { Text("A transaction must match all conditions.") }
                }
                Section {
                    LedgerChooser(
                        title: "Category", selection: $item.ledgerString("categoryId"),
                        choices: Ledger.categories(store.data["categories"].array, date: store.today),
                        empty: extraActions == 0 ? "Choose" : "Unchanged", allowEmpty: extraActions > 0)
                    DisclosureGroup(
                        extraActions == 0 ? "More Actions" : "More Actions (\(extraActions))",
                        isExpanded: $showActions
                    ) { effects }
                } header: {
                    Text("Then")
                } footer: {
                    Text("To update past transactions, save the rule and choose Preview Matches.")
                }
                if existing || showActions || item["paused"].bool {
                    Toggle("Paused", isOn: $item.ledgerBool("paused"))
                }
                if existing { Button("Delete Rule", role: .destructive) { deleting = true } }
            }.disabled(!store.canEdit || !store.online)
        }
        .onAppear {
            guard !initialized else { return }
            initialized = true
            if !item["minAmount"].isNull { minimum = moneyText(item["minAmount"].int, unit) }
            if !item["maxAmount"].isNull { maximum = moneyText(item["maxAmount"].int, unit) }
            showConditions = extraConditions > 0
            showActions = extraActions > 0
        }
        .sheet(isPresented: $choosingPayee) {
            NavigationStack {
                List(store.data["payees"].array.filter {
                    payeeSearch.isEmpty || $0["name"].string.localizedStandardContains(payeeSearch)
                }) { saved in
                    Button(saved["name"].string) {
                        item["setPayee"] = saved["name"]
                        choosingPayee = false
                    }
                }
                .budgetPanel().navigationTitle("Saved Payees")
                .searchable(text: $payeeSearch)
                .toolbar { Button("Cancel") { choosingPayee = false } }
            }
        }
        .confirmationDialog("Delete this rule?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete Rule", role: .destructive) {
                Task {
                    do {
                        try await store.save(["kind": "delete", "entity": "rule", "id": item["id"]])
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("Existing transactions will keep their changes.")
        }
        .ledgerError($error)
    }
    private var conditions: some View {
        Group {
            LedgerField("Bank name contains", $item.ledgerString("merchant"))
            LedgerField("Note contains", $item.ledgerString("noteMatch"))
            LedgerChooser(
                title: "Account", selection: $item.ledgerString("accountId"),
                choices: store.data["accounts"].array.filter { !$0.valuedAccount && !$0["archived"].bool }.map(\.ledgerOption), empty: "Any")
            LedgerField("Account group", $item.ledgerString("groupId"))
            Picker("Type", selection: $item.ledgerString("type")) {
                Text("Any").tag("")
                Text("Expense").tag("expense")
                Text("Income").tag("income")
            }
            Picker("Source", selection: $item.ledgerString("source")) {
                Text("Any").tag("")
                Text("Manual").tag("manual")
                Text("CSV").tag("csv")
                Text("SimpleFIN").tag("simplefin")
            }
            LedgerField("Day of month", $day, hint: "1–31", keyboard: .numberPad)
            LedgerField("Minimum", $minimum, hint: unit, keyboard: .decimalPad)
            LedgerField("Maximum", $maximum, hint: unit, keyboard: .decimalPad)
        }
    }
    private var effects: some View {
        Group {
            LedgerField("Set payee", $item.ledgerString("setPayee"), hint: "Unchanged")
                .onChange(of: item["setPayee"]) { createPayee = false }
            if !store.data["payees"].array.isEmpty {
                Button("Choose Saved Payee") { choosingPayee = true }
            }
            if canCreatePayee { Toggle("Save as New Payee", isOn: $createPayee) }
            TagField(title: "Tags to add", selection: $item.ledgerTags(), source: store.tagSource)
            TextField("Set note", text: $item.ledgerString("setNote"), axis: .vertical)
            Picker(
                "Budget",
                selection: Binding(
                    get: { item["exclude"].isNull ? "" : item["exclude"].bool ? "exclude" : "include" },
                    set: {
                        if $0.isEmpty { item.remove("exclude") } else { item["exclude"] = .bool($0 == "exclude") }
                    })
            ) {
                Text("Unchanged").tag("")
                Text("Include").tag("include")
                Text("Exclude").tag("exclude")
            }
        }
    }
    private func save() async throws {
        var value = item
        value["match"] = .string(item["match"].string)
        value["categoryId"] = .string(item["categoryId"].string)
        value.remove("day")
        if !day.isEmpty {
            guard let number = Int(day), (1...31).contains(number) else {
                throw BudgetFailure("Choose a day from 1 to 31.")
            }
            value["day"] = .int(number)
        }
        for (key, text) in [("minAmount", minimum), ("maxAmount", maximum)] {
            value.remove(key)
            if !text.isEmpty { value[key] = .int(try Ledger.amount(text, currency: unit, signed: true)) }
        }
        let action: JSON = ["kind": "rule", "value": value]
        if createPayee && canCreatePayee {
            let payee: JSON = ["id": .string(newID()), "name": item["setPayee"], "aliases": []]
            try await store.save([["kind": "payee", "value": payee, "ids": []], action])
        } else { try await store.save(action) }
    }
}

private struct RulePreview: View {
    @Environment(BudgetStore.self) private var store
    let rule: JSON
    @State private var changes = [JSON]()
    @State private var selection = HistorySelection(limit: 5000)
    @State private var loading = true
    private var checked: Set<String> { selection.ids }
    @State private var error: String?
    var body: some View {
        LedgerForm(
            title: "Preview Matches", label: "Apply", disabled: loading || error != nil || checked.isEmpty,
            action: {
                try await store.save([
                    "kind": "applyRule", "ruleId": rule["id"], "ids": .array(checked.map(JSON.string)),
                ])
            }
        ) {
            if loading {
                ProgressView("Checking past transactions")
            } else if let error {
                Text(error)
            } else if changes.isEmpty {
                ContentUnavailableView(
                    "No Changes", systemImage: "checkmark.circle",
                    description: Text("No transactions would change."))
            } else {
                if store.canEdit {
                    LabeledContent("Selected", value: "\(checked.count) of \(changes.count)")
                    if changes.count > selection.limit {
                        Text("Up to \(selection.limit) transactions can change at once.")
                    }
                    Button(checked.isEmpty ? "Select \(min(changes.count, selection.limit))" : "Deselect All") {
                        if checked.isEmpty { selection.selectAll(changes.map { $0["before"].id }) }
                        else { selection.clear() }
                    }
                }
                ForEach(Array(changes.enumerated()), id: \.offset) { _, change in
                    Section {
                        let id = change["before"].id
                        Toggle(
                            "Apply change",
                            isOn: Binding(
                                get: { checked.contains(id) },
                                set: { if $0 != checked.contains(id) { selection.toggle(id) } })
                        ).disabled(!store.canEdit || (!checked.contains(id) && checked.count >= selection.limit))
                        ForEach(["before", "after"], id: \.self) { field in
                            VStack(alignment: .leading) {
                                Text(field.capitalized).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                                TransactionRow(entry: change[field])
                                TagChips(names: change[field]["tags"].array.map(\.string))
                                let extras = [
                                    change[field]["note"].string,
                                    change[field]["location"].string,
                                ]
                                .filter { !$0.isEmpty }.joined(separator: " · ")
                                if !extras.isEmpty { Text(extras).font(.caption) }
                            }
                        }
                    }
                }
            }
        }
        .task(id: store.data["revision"]) {
            loading = true
            defer { loading = false }
            do {
                changes = try store.evaluate("previewRun", [store.data, rule]).array
                selection.refresh(changes.map { $0["before"].id })
                error = nil
            } catch { self.error = error.localizedDescription }
        }
    }
}

private struct BudgetIconEditor: View {
    @Environment(BudgetStore.self) private var store
    let name: String
    let website: String
    let saved: String
    @Binding var custom: String
    @Binding var loading: Bool
    @State private var photo: PhotosPickerItem?
    @State private var error: String?
    @State private var state = ""
    @State private var image: UIImage?
    @State private var retry = 0
    @State private var handled = 0

    private var site: String {
        guard store.session["merchantIcons"].bool, !saved.isEmpty,
              website.ledgerTrim.lowercased() == saved.lowercased(), custom.isEmpty else { return "" }
        return saved
    }
    private var message: String {
        if loading { return "Preparing image…" }
        if !custom.isEmpty { return "Custom icon" }
        if website.ledgerTrim.isEmpty || !store.session["merchantIcons"].bool { return "Payee icon" }
        if site.isEmpty { return "Save to look up this website" }
        switch state {
        case "ready": return "Website icon"
        case "pending": return "Looking for an icon…"
        case "missing": return image == nil ? "No icon found" : "Kept previous icon"
        case "": return "Checking icon…"
        default: return "Couldn’t find an icon"
        }
    }

    var body: some View {
        HStack {
            if let icon = BudgetMerchantIcon.decode(custom) ?? (site.isEmpty ? nil : image) {
                Image(uiImage: icon).resizable().scaledToFit().frame(width: 36, height: 36)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            } else if website.ledgerTrim.isEmpty && saved.isEmpty && !name.isEmpty {
                BudgetMerchantIcon(name: name, size: 36, automaticOnly: true)
            } else {
                Image(systemName: "storefront").foregroundStyle(.secondary)
            }
            Text(message).font(.subheadline).foregroundStyle(.secondary)
            Spacer()
            if !site.isEmpty {
                Button("Retry") { retry += 1 }.buttonStyle(.borderless)
                    .disabled(state == "pending" || state.isEmpty)
            }
        }
        .task(id: [site, store.scope, String(store.online), String(retry)]) {
            let scope = BudgetMerchantIcon.cacheScope(store.scope, domain: site)
            let cacheKey = MerchantCache.key(scope: scope, label: name)
            let force = retry != handled
            handled = retry
            guard !site.isEmpty, store.online else { image = nil; state = ""; return }
            do {
                for pass in 0...25 {
                    let reply = try await store.request("/merchant-icons/status", method: "POST",
                        body: ["domain": .string(site), "retry": .bool(force && pass == 0)])
                    try Task.checkCancellation()
                    state = reply["state"].string
                    let id = reply["asset"].string
                    if UUID(uuidString: id) != nil && (image == nil || state != "pending") {
                        let file = try await store.request("/merchant-icons/" + id + "?json=1")
                        try Task.checkCancellation()
                        guard let bytes = Data(base64Encoded: file["data"].string),
                              bytes.count < 65536, let icon = UIImage(data: bytes) else {
                            throw URLError(.cannotDecodeContentData)
                        }
                        image = icon
                        await MerchantCache.shared.save(.init(asset: id, bytes: bytes, checked: .now), key: cacheKey)
                        try Task.checkCancellation()
                        if store.refreshedMerchantIcons[cacheKey] != id {
                            store.refreshedMerchantIcons[cacheKey] = id
                        }
                    }
                    if state != "pending" { return }
                    try await Task.sleep(for: .seconds(5))
                }
                state = "timeout"
            } catch { if !Task.isCancelled { state = "failed" } }
        }
        PhotosPicker(selection: $photo, matching: .images) {
            Label(custom.isEmpty ? "Upload Icon" : "Replace Icon", systemImage: "photo")
        }.disabled(loading)
        .task(id: photo) {
            guard let photo else { return }
            loading = true
            defer { loading = false; self.photo = nil }
            do {
                guard let data = try await photo.loadTransferable(type: Data.self),
                      let thumbnail = BudgetMerchantIcon.thumbnail(data) else { throw URLError(.cannotDecodeContentData) }
                try Task.checkCancellation()
                custom = thumbnail
                error = nil
            } catch { if !Task.isCancelled { self.error = "Couldn’t read that photo. Choose another image." } }
        }
        if !custom.isEmpty {
            Button("Remove Custom Icon", role: .destructive) { custom = ""; error = nil }
                .disabled(loading)
        }
        if let error { Text(error).font(.footnote).foregroundStyle(.red) }
    }
}
