import SwiftUI

private struct Option: Identifiable, Decodable {
    let id, name: String
    let type: String?
}

private struct Payee: Identifiable, Decodable {
    var id = UUID().uuidString.lowercased()
    var revision = 0
    var name = ""
    var aliases: [String] = []
    var aliasModes: [String: String]?
    var ignored: Bool?
    var tags: [String] = []
    var category_id: String?
    var domain = ""

    var ref: [String: Any] { ["id": id, "revision": revision] }
    var rows: [PayeeAlias] { aliases.map { PayeeAlias(text: $0, mode: aliasModes?[$0]) } }
    var change: [String: Any] {
        let value: [String: Any] = [
            "name": name, "aliases": aliases, "aliasModes": aliasModes ?? [:],
            "category_id": category_id as Any? ?? NSNull(), "tags": tags, "domain": domain, "ignored": ignored == true,
        ]
        return ["id": id, "revision": revision, "value": value]
    }
}

private struct BankName: Decodable {
    let name: String, uses: Int, last: String, payeeId: String?
}

private struct Rule: Identifiable, Decodable {
    var id = ""
    var name = ""
    var priority = 100
    var enabled = 1
    var pattern = ""
    var match_field = "description"
    var account_id: String?
    var min_amount: Int?
    var max_amount: Int?
    var direction = "any"
    var category_id: String?
    var set_payee: String?
    var tags: [String]?

    var change: [String: Any] {
        var fields: [String: Any] = [
            "name": name, "priority": priority, "enabled": enabled != 0,
            "pattern": pattern, "match_field": match_field, "direction": direction,
            "tags": tags ?? [],
        ]
        fields["account_id"] = account_id
        fields["category_id"] = category_id
        fields["min_amount"] = min_amount
        fields["max_amount"] = max_amount
        fields["set_payee"] = set_payee
        return fields
    }

    func effects(_ categories: [Option]) -> String {
        let category = categories.first { $0.id == category_id }?.name ?? ""
        return [set_payee ?? "", category]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

private struct HistoryMatch: Identifiable, Decodable {
    let id: String, revision: Int, description: String, amount: Int, currency: String
    let posted: String?, before: String?, after: String?, payee: String?
    var ref: [String: Any] { ["id": id, "revision": revision] }
    func item(effect: String, tags: [String] = []) -> PayeeHistoryItem {
        PayeeHistoryItem(
            id: id, before: before ?? payee ?? description, after: after ?? effect,
            detail: [posted, money(amount, currency)].compactMap { $0 }.joined(separator: " · "), tags: tags)
    }
}

private struct Preview: Decodable {
    let matches: [HistoryMatch]
    let conflicts: [String]?
    let limited: Bool?
}

private struct Outcome: Decodable { let undoId: String? }

private extension WorkspaceSession {
    func write(_ path: String, _ fields: [String: Any], method: String = "POST") async throws -> Data {
        try await data(path, method: method, body: JSONSerialization.data(withJSONObject: fields),
                       key: UUID().uuidString.lowercased())
    }
}

private struct Catalog {
    let payees: [Payee], names: [BankName], categories: [Option], accounts: [Option], rules: [Rule]
    let records: [PayeeRecord]

    func tagSource(_ session: WorkspaceSession) -> TagSource {
        TagSource(limit: 20, length: 50) {
            let transactions: [String] = (try? await session.get("api/tags")) ?? []
            return transactions + payees.flatMap(\.tags) + rules.flatMap { $0.tags ?? [] }
        }
    }

    @MainActor init(session: WorkspaceSession) async throws {
        let payees: [Payee] = try await session.get("api/payees")
        let names: [BankName] = try await session.get("api/payee-names")
        let categories: [Option] = try await session.get("api/categories")
        let accounts: [Option] = try await session.get("api/accounts")
        let rules: [Rule] = try await session.get("api/rules")
        self.payees = payees
        self.names = names
        self.categories = categories.filter { $0.type != "transfer" }
        self.accounts = accounts
        self.rules = rules
        let groups = Dictionary(grouping: names, by: \.payeeId)
        let saved = payees.map { payee in
            let rows = groups[payee.id] ?? []
            let defaults = categories.first { $0.id == payee.category_id }?.name ?? ""
            return PayeeRecord(id: payee.id, name: payee.name, aliases: payee.aliases, defaults: defaults, tags: payee.tags,
                               uses: rows.reduce(0) { $0 + $1.uses }, last: rows.map(\.last).max() ?? "",
                               saved: payee.ignored != true, ignored: payee.ignored == true)
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        records = saved + (groups[nil] ?? []).map {
            PayeeRecord(id: "observed:" + $0.name, name: $0.name, uses: $0.uses, last: $0.last)
        }
    }
}

private struct PayeeRequest: Identifiable {
    let id = UUID()
    let selected: [PayeeRecord]
}

struct PayeesScreen: View {
    @EnvironmentObject private var session: WorkspaceSession
    @ViewState private var catalog: Catalog?
    @ViewState private var error: String?
    @ViewState private var busy = false
    @ViewState private var request: PayeeRequest?

    var body: some View {
        Group {
            if let catalog {
                PayeeDirectory(records: catalog.records, editable: !busy) {
                    NavigationLink {
                        RulesScreen(initial: catalog)
                    } label: {
                        Label("Rules", systemImage: "arrow.triangle.branch").font(.headline).foregroundStyle(Color.financeAction)
                    }.badge(catalog.rules.count)
                    if let undoId = session.lastHistoryEdit {
                        Button("Undo Last Transaction Changes", systemImage: "arrow.uturn.backward") {
                            perform {
                                _ = try await session.write("api/payees/undo", ["undoId": undoId])
                                session.lastHistoryEdit = nil
                            }
                        }
                    }
                    if let error { RetryRow(message: error) { await load() } }
                } icon: { record in
                    Image(systemName: record.saved ? "bookmark.fill" : "building.columns")
                        .foregroundStyle(Color.financeAction)
                        .frame(width: 36, height: 36)
                        .background(Color.financeAction.opacity(0.1), in: Circle())
                        .accessibilityHidden(true)
                } open: { rows in
                    request = PayeeRequest(selected: rows)
                } ignore: { row in
                    var item = catalog.payees.first { $0.id == row.id } ?? Payee(name: row.name)
                    item.ignored = !row.ignored
                    var fields = item.change
                    if row.ignored { fields["value"] = NSNull() }
                    perform { _ = try await session.write("api/payees", fields) }
                }
                .sheet(item: $request) { target in
                    FinancePayeeEditor(catalog: catalog, rows: target.selected)
                }
                .refreshable { await load() }
            } else if let error {
                RetryRow(message: error) { await load() }
            } else {
                ProgressView("Loading payees")
            }
        }
        .navigationTitle("Payees")
        .task(id: session.organizationRevision) { await load() }
    }

    private func perform(_ action: @escaping () async throws -> Void) {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await action()
                session.organizationRevision += 1
            } catch { self.error = error.localizedDescription }
        }
    }

    private func load() async {
        error = nil
        do {
            let next = try await Catalog(session: session)
            if !Task.isCancelled { catalog = next }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

struct EntryPayeeEditor: View {
    @EnvironmentObject private var session: WorkspaceSession
    let entry: LedgerEntry
    @ViewState private var catalog: Catalog?
    @ViewState private var error: String?
    var body: some View {
        Group {
            if let catalog {
                FinancePayeeEditor(catalog: catalog, rows: [], entry: entry)
            } else if let error {
                RetryRow(message: error) { await load() }
            } else { ProgressView("Loading payees") }
        }.task { await load() }
    }
    private func load() async {
        do { catalog = try await Catalog(session: session) }
        catch { self.error = error.localizedDescription }
    }
}

private extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

private struct SavedPayeeChoices: View {
    @Environment(\.dismiss) private var dismiss
    var payees: [Payee]
    var allowNew = false
    var choose: (Payee?) -> Void
    @ViewState private var search = ""
    var body: some View {
        let filtered = payees.filter { item in
            item.ignored != true && (search.isEmpty || item.name.localizedStandardContains(search)
                || item.aliases.contains { $0.localizedStandardContains(search) })
        }
        List {
            if allowNew { Button("New Payee", systemImage: "plus") { choose(nil); dismiss() } }
            ForEach(filtered) { saved in
                Button(saved.name) { choose(saved); dismiss() }
            }
            if !search.isEmpty && filtered.isEmpty { ContentUnavailableView.search(text: search) }
        }
        .navigationTitle("Saved Payees").navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Payee or alias")
    }
}

private struct FinancePayeeEditor: View {
    @EnvironmentObject private var session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    let catalog: Catalog
    let entry: LedgerEntry?
    let observed: [String]
    let merging: [Payee]
    @ViewState private var target: String
    @ViewState private var item: Payee
    @ViewState private var rows: [PayeeAlias]
    @ViewState private var remember: Bool
    @ViewState private var selection = HistorySelection(limit: 500)
    @ViewState private var preview: Preview?
    @ViewState private var checkedQuery: Data?
    @ViewState private var error: String?
    @ViewState private var busy = false
    @ViewState private var confirming = false

    init(catalog: Catalog, rows: [PayeeRecord], entry: LedgerEntry? = nil) {
        self.catalog = catalog
        self.entry = entry
        let ids = Set(rows.filter(\.saved).map(\.id))
        let payees = catalog.payees.filter { ids.contains($0.id) }
        let names = entry.map { [$0.bankName] } ?? rows.filter { !$0.saved }.map(\.name)
        let saved = payees.first ?? Payee(name: entry?.label ?? "")
        var aliases = saved.rows
        aliases.addNames(names, excluding: "")
        observed = names
        merging = payees.count > 1 ? payees : []
        _target = ViewState(initialValue: saved.revision == 0 ? "" : saved.id)
        _item = ViewState(initialValue: saved)
        _rows = ViewState(initialValue: aliases)
        _remember = ViewState(initialValue: entry == nil)
    }

    private var fields: [String: Any] {
        var value = item
        value.name = value.name.trimmed
        let aliases = rows.filter { item.revision != 0 || $0.key != PayeeAlias(text: value.name).key }
        value.aliases = aliases.labels
        value.aliasModes = aliases.modes
        var result = value.change
        if !merging.isEmpty { result["merge"] = merging.filter { $0.id != value.id }.map(\.ref) }
        return result
    }
    private var query: Data? {
        guard remember, !item.name.trimmed.isEmpty, !rows.hasDuplicate else { return nil }
        var request = fields
        if var value = request["value"] as? [String: Any] {
            // Defaults do not affect matching. Editing them must preserve the user's selection.
            value["category_id"] = NSNull()
            value["tags"] = [String]()
            value["domain"] = ""
            request["value"] = value
        }
        return try? JSONSerialization.data(withJSONObject: request, options: .sortedKeys)
    }
    private var title: String {
        if entry != nil { return "Rename Payee" }
        if !merging.isEmpty { return "Merge Payees" }
        return item.revision > 0 ? "Payee" : "Set Up Payee"
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let entry { LabeledContent("Bank name", value: entry.bankName) }
                    if !observed.isEmpty || !merging.isEmpty {
                        NavigationLink {
                            SavedPayeeChoices(payees: merging.isEmpty ? catalog.payees : merging,
                                              allowNew: merging.isEmpty) { target = $0?.id ?? "" }
                        } label: {
                            if target.isEmpty {
                                Label("Link to a Saved Payee", systemImage: "magnifyingglass")
                            } else {
                                LabeledContent(merging.isEmpty ? "Linked to" : "Keep", value: item.name)
                            }
                        }
                        .onChange(of: target) {
                            item = catalog.payees.first { $0.id == target } ?? Payee()
                            rows = item.rows
                            rows.addNames(observed, excluding: item.name)
                        }
                    }
                    if observed.isEmpty || target.isEmpty { NamedField("Preferred name", text: $item.name, hint: "Required") }
                    if item.name.isEmpty, let first = observed.first { Button("Use \(first)") { item.name = first } }
                    if entry != nil { Toggle("Remember This Payee", isOn: $remember) }
                } footer: {
                    if !merging.isEmpty { Text("The other names become aliases. The selected payee keeps its defaults.") }
                    else if !remember { Text("Only this transaction will change.") }
                }
                if remember {
                    AliasEditor(name: item.name, aliases: $rows, legacy: "Bank match", limit: 100)
                    if let preview, checkedQuery == query {
                        if let conflicts = preview.conflicts, !conflicts.isEmpty {
                            Label("Skipped conflicting names · " + conflicts.joined(separator: ", "),
                                  systemImage: "exclamationmark.triangle")
                        }
                        let matches = preview.matches.filter { $0.id != entry?.id }.map { $0.item(effect: item.name) }
                        PayeeHistory(matches: matches, selection: $selection)
                    } else if query != nil && error == nil { ProgressView("Checking past transactions") }
                    Section("Defaults") {
                        Picker("Category", selection: $item.category_id) {
                            Text("None").tag(String?.none)
                            ForEach(catalog.categories) { Text($0.name).tag(Optional($0.id)) }
                        }.pickerStyle(.navigationLink)
                        TagField(selection: $item.tags, source: catalog.tagSource(session))
                        NamedField("Website", text: $item.domain)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.ledgerRust)
                }
            }
            .listSectionSpacing(12)
            .financeEditorKeyboard()
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(merging.isEmpty ? "Save" : "Merge") {
                        if merging.isEmpty { save() } else { confirming = true }
                    }.disabled(item.name.trimmed.isEmpty || (remember && (preview == nil || query != checkedQuery || rows.hasDuplicate)))
                }
            }
            .disabled(busy)
            .confirmationDialog("Merge into \(item.name)?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Merge Payees", role: .destructive) { save() }
            } message: { Text("Merging payees can’t be undone.") }
            .task(id: query) {
                if checkedQuery == query && preview != nil { return }
                preview = nil
                error = nil
                guard let body = query else { return }
                do {
                    try await Task.sleep(for: .milliseconds(350))
                    let result = try await session.data("api/payees/preview", method: "POST", body: body)
                    guard !Task.isCancelled, query == body else { return }
                    let next = try JSONDecoder().decode(Preview.self, from: result)
                    selection.refresh(next.matches.filter { $0.id != entry?.id }.map(\.id))
                    preview = next
                    checkedQuery = body
                } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
        }.interactiveDismissDisabled(busy)
    }

    private func save() {
        busy = true
        Task {
            defer { busy = false }
            do {
                var change = fields
                if remember {
                    guard let preview, query == checkedQuery else { return }
                    change["items"] = preview.matches.filter { selection.ids.contains($0.id) }.map(\.ref)
                }
                let response: Data
                if let entry {
                    var request: [String: Any] = ["revision": entry.revision,
                                                   "edit": ["field": "payee", "value": item.name.trimmed]]
                    if remember { request["rememberPayee"] = change }
                    response = try await session.write("api/transactions/" + entry.id, request, method: "PATCH")
                } else {
                    response = try await session.write("api/payees", change)
                }
                let result = try JSONDecoder().decode(Outcome.self, from: response)
                if let undo = result.undoId { session.lastHistoryEdit = undo }
                session.organizationRevision += 1
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

private struct RulesScreen: View {
    @EnvironmentObject private var session: WorkspaceSession
    let initial: Catalog
    @ViewState private var editing: Rule?
    @ViewState private var preview: Rule?
    @ViewState private var catalog: Catalog?
    @ViewState private var error: String?
    @ViewState private var busy = false

    var body: some View {
        let data = catalog ?? initial
        List {
            if let error { RetryRow(message: error) { await reload() } }
            Section {
                ForEach(data.rules) { rule in
                    HStack {
                        Button { editing = rule } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(rule.name).fontWeight(.medium)
                                Text("\(rule.enabled == 0 ? "Paused · " : "")Priority \(rule.priority) · \(rule.pattern)")
                                    .font(.subheadline).foregroundStyle(.secondary)
                                let effect = rule.effects(data.categories)
                                if !effect.isEmpty {
                                    Label(effect, systemImage: "arrow.turn.down.right").font(.subheadline)
                                }
                                TagChips(names: rule.tags ?? [])
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        Menu {
                            Button("Preview Matches", systemImage: "eye") { preview = rule }
                            Button(rule.enabled == 0 ? "Resume" : "Pause",
                                   systemImage: rule.enabled == 0 ? "play" : "pause") {
                                busy = true
                                var changed = rule
                                changed.enabled = rule.enabled == 0 ? 1 : 0
                                Task {
                                    defer { busy = false }
                                    do {
                                        _ = try await session.write("api/rules/" + rule.id, changed.change, method: "PUT")
                                        session.organizationRevision += 1
                                    } catch { self.error = error.localizedDescription }
                                }
                            }
                        } label: {
                            Label("Options for \(rule.name)", systemImage: "ellipsis.circle")
                                .labelStyle(.iconOnly).frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                    }
                }
                if data.rules.isEmpty {
                    ContentUnavailableView("No Rules", systemImage: "arrow.triangle.branch",
                                           description: Text("Add a rule to rename, categorize or tag transactions."))
                }
            } footer: {
                Text("Aliases identify the payee first. Then the first matching active rule runs. Lower priority numbers run first.")
            }
        }
        .disabled(busy)
        .navigationTitle("Rules")
        .toolbar { Button("Add Rule", systemImage: "plus") { editing = Rule() } }
        .sheet(item: $editing) { RuleEditor(catalog: data, initial: $0) }
        .sheet(item: $preview) { RulePreview(catalog: data, rule: $0) }
        .refreshable { await reload() }
        .onChange(of: session.organizationRevision) { Task { await reload() } }
    }
    private func reload() async {
        error = nil
        do { catalog = try await Catalog(session: session) } catch { self.error = error.localizedDescription }
    }
}

extension View {
    func financeEditorKeyboard() -> some View {
        scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        UIApplication.shared.sendAction(
                            #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    }
                }
            }
    }
}

struct NamedField: View {
    @Environment(\.dynamicTypeSize) private var size
    let title: String
    @Binding var text: String
    let hint: String
    init(_ title: String, text: Binding<String>, hint: String = "Optional") {
        self.hint = hint
        self.title = title
        _text = text
    }
    var body: some View {
        let stacked = size >= .xxLarge || text.count > 24 || text.contains("\n")
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                             : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
        layout {
            Text(title)
                .font(stacked ? .subheadline : .body)
                .foregroundStyle(stacked ? Color.secondary : .primary)
                .accessibilityHidden(true)
                .layoutPriority(1)
            TextField(title, text: $text, prompt: Text(hint), axis: .vertical)
                .multilineTextAlignment(stacked ? .leading : .trailing)
                .accessibilityLabel(title)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 16))
    }
}

private struct RuleEditor: View {
    @EnvironmentObject private var session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    let catalog: Catalog
    @ViewState private var moreConditions: Bool
    private let savedName: String
    @ViewState private var rule: Rule
    @ViewState private var minimum: String
    @ViewState private var maximum: String
    @ViewState private var payee: String
    @ViewState private var priority: String
    @ViewState private var createPayee = false
    private var canCreatePayee: Bool {
        !payee.trimmed.isEmpty && !catalog.payees.contains { $0.name.caseInsensitiveCompare(payee.trimmed) == .orderedSame }
    }
    @ViewState private var error: String?
    @ViewState private var busy = false
    @ViewState private var deleting = false

    init(catalog: Catalog, initial: Rule) {
        self.catalog = catalog
        _moreConditions = ViewState(initialValue: initial.min_amount != nil || initial.max_amount != nil ||
            initial.account_id != nil || initial.direction != "any")
        savedName = initial.name
        _rule = ViewState(initialValue: initial)
        _minimum = ViewState(initialValue: initial.min_amount.map { (Decimal($0) / 100).description } ?? "")
        _maximum = ViewState(initialValue: initial.max_amount.map { (Decimal($0) / 100).description } ?? "")
        _payee = ViewState(initialValue: initial.set_payee ?? "")
        _priority = ViewState(initialValue: String(initial.priority))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    NamedField("Rule name", text: $rule.name, hint: "Required")
                    Toggle("Active", isOn: Binding(get: { rule.enabled == 1 }, set: { rule.enabled = $0 ? 1 : 0 }))
                    LabeledContent("Priority") {
                        TextField("0–10000", text: $priority).accessibilityLabel("Priority")
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                } footer: { Text("Lower numbers run first.") }
                Section("Match all conditions") {
                    Picker("Field", selection: $rule.match_field) {
                        Text("Bank description").tag("description")
                        Text("Bank merchant").tag("merchant")
                        Text("Payee after aliases").tag("payee")
                    }
                    NamedField("Contains", text: $rule.pattern, hint: "Required")
                    DisclosureGroup("More conditions", isExpanded: $moreConditions) {
                        Picker("Account", selection: $rule.account_id) {
                            Text("Any").tag(String?.none)
                            ForEach(catalog.accounts) { Text($0.name).tag(Optional($0.id)) }
                        }.pickerStyle(.navigationLink)
                        Picker("Direction", selection: $rule.direction) {
                            Text("Any").tag("any")
                            Text("Money in").tag("in")
                            Text("Money out").tag("out")
                        }
                        NamedField("Minimum", text: $minimum).keyboardType(.numbersAndPunctuation)
                        NamedField("Maximum", text: $maximum).keyboardType(.numbersAndPunctuation)
                    }
                    .accessibilityIdentifier("finance.rule.conditions")
                }
                Section {
                    NamedField("Set payee", text: $payee).onChange(of: payee) { createPayee = false }
                    if canCreatePayee { Toggle("Save as New Payee", isOn: $createPayee) }
                    if !catalog.payees.isEmpty {
                        NavigationLink("Choose Saved Payee") {
                            SavedPayeeChoices(payees: catalog.payees) { payee = $0?.name ?? "" }
                        }
                    }
                    Picker("Category", selection: $rule.category_id) {
                        Text("Unchanged").tag(String?.none)
                        ForEach(catalog.categories) { Text($0.name).tag(Optional($0.id)) }
                    }.pickerStyle(.navigationLink)
                    TagField(selection: Binding(get: { rule.tags ?? [] }, set: { rule.tags = $0 }),
                             source: catalog.tagSource(session))
                } header: {
                    Text("Apply changes")
                } footer: {
                    if payee.trimmed.isEmpty && rule.category_id == nil && (rule.tags ?? []).isEmpty {
                        Text("Set a payee, category or tag.")
                    }
                }
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.ledgerRust)
                }
                if !rule.id.isEmpty { Button("Delete Rule", role: .destructive) { deleting = true } }
            }
            .listSectionSpacing(12)
            .financeEditorKeyboard()
            .navigationTitle(rule.id.isEmpty ? "Add Rule" : "Rule").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { save() }.disabled(rule.name.trimmed.isEmpty || rule.pattern.trimmed.isEmpty ||
                        (payee.trimmed.isEmpty && rule.category_id == nil && (rule.tags ?? []).isEmpty))
                }
            }.disabled(busy)
            .confirmationDialog("Delete “\(savedName)”?", isPresented: $deleting, titleVisibility: .visible) {
                Button("Delete Rule", role: .destructive) { save(delete: true) }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Existing transactions will keep their changes.") }
        }.interactiveDismissDisabled(busy)
    }

    private func amount(_ value: String) throws -> Int? {
        if value.trimmed.isEmpty { return nil }
        let raw = value.trimmed.replacingOccurrences(of: ",", with: ".")
        guard raw.wholeMatch(of: /-?[0-9]+(?:\.[0-9]{1,2})?/) != nil,
              let number = Decimal(string: raw, locale: Locale(identifier: "en_US_POSIX")),
              abs(number) < 90_000_000_000_000
        else { throw WorkspaceError("Enter amounts with up to two decimal places.") }
        return NSDecimalNumber(decimal: number * 100).intValue
    }

    private func save(delete: Bool = false) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let url = rule.id.isEmpty ? "api/rules" : "api/rules/" + rule.id
                if delete {
                    _ = try await session.write(url, [:], method: "DELETE")
                } else {
                    guard let number = Int(priority), (0...10000).contains(number) else {
                        throw WorkspaceError("Enter a priority from 0 to 10000.")
                    }
                    rule.priority = number
                    rule.min_amount = try amount(minimum)
                    rule.max_amount = try amount(maximum)
                    rule.set_payee = payee.trimmed
                    var fields = rule.change
                    if createPayee && canCreatePayee { fields["create_payee"] = true }
                    _ = try await session.write(url, fields, method: rule.id.isEmpty ? "POST" : "PUT")
                }
                session.organizationRevision += 1
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

private struct RulePreview: View {
    @EnvironmentObject private var session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    let catalog: Catalog
    let rule: Rule
    @ViewState private var result: Preview?
    @ViewState private var selection = HistorySelection(limit: 500)
    @ViewState private var error: String?
    @ViewState private var busy = false

    var body: some View {
        let effect = rule.effects(catalog.categories)
        NavigationStack {
            Form {
                VStack(alignment: .leading, spacing: 6) {
                    LabeledContent(rule.name, value: effect)
                    TagChips(names: rule.tags ?? [])
                }
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.ledgerRust)
                }
                if let result {
                    if result.limited == true { Text("Only the latest 5,000 eligible transactions were checked.") }
                    PayeeHistory(matches: result.matches.map { $0.item(effect: effect, tags: rule.tags ?? []) },
                                 selection: $selection, applyingRule: true)
                } else if error == nil { ProgressView("Checking past transactions") }
            }
            .navigationTitle("Preview Matches").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Apply") { apply() }.disabled(result == nil || selection.ids.isEmpty) }
            }.disabled(busy)
            .task {
                do {
                    guard result == nil else { return }
                    let response = try await session.write("api/rules/preview", rule.change)
                    guard !Task.isCancelled else { return }
                    let next = try JSONDecoder().decode(Preview.self, from: response)
                    selection.refresh(next.matches.map(\.id))
                    result = next
                } catch { self.error = error.localizedDescription }
            }
        }.interactiveDismissDisabled(busy)
    }

    private func apply() {
        guard let result else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let items = result.matches.filter { selection.ids.contains($0.id) }.map(\.ref)
                let response = try await session.write("api/rules/" + rule.id + "/apply", ["items": items])
                let saved = try JSONDecoder().decode(Outcome.self, from: response)
                session.lastHistoryEdit = saved.undoId
                session.organizationRevision += 1
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}
