import SwiftUI

// Keep the engine’s matching decisions intact. A pair refers to records in the same
// ledger revision, so an old confirmation can never apply to newly edited amounts.
struct TransferPair: Identifiable {
    let outgoing: JSON
    let incoming: JSON
    let kind: String
    let canUnlink: Bool
    let revision: JSON
    var id: [String] { [outgoing.id, incoming.id] }
    var suggestion: Bool { kind == "suggestion" }
    var title: String {
        if suggestion { return "Suggested" }
        if kind == "automatic" { return "Linked automatically" }
        return canUnlink ? "Linked manually" : "Transfer"
    }

    init?(item: JSON, rows: [String: JSON], revision: JSON) {
        guard let outgoing = rows[item["outgoing"].string], let incoming = rows[item["incoming"].string],
            outgoing.id != incoming.id
        else { return nil }
        self.outgoing = outgoing
        self.incoming = incoming
        self.kind = item["kind"].string
        self.canUnlink = item["canUnlink"].bool
        self.revision = revision
    }

    init(first: JSON, second: JSON, revision: JSON) {
        outgoing = first["amount"].int < 0 ? first : second
        incoming = first["amount"].int < 0 ? second : first
        self.kind = "suggestion"
        self.canUnlink = false
        self.revision = revision
    }

    func rename(_ id: String, to name: String, revision latest: JSON) throws -> JSON {
        guard latest == revision, canUnlink, !suggestion, self.id.contains(id), !name.ledgerTrim.isEmpty else {
            throw BudgetFailure("Transactions changed. Review this pair again.")
        }
        let details: [JSON] = [outgoing, incoming].map { row in
            ["id": row["id"], "payee": row.id == id ? .string(name.ledgerTrim) : row["payee"],
             "note": .string(row["note"].string), "tags": .array(row["tags"].array)]
        }
        return ["kind": "editTransfer", "transferId": outgoing["transferId"], "rows": .array(details)]
    }

    enum Change: String {
        case link = "linkTransfer"
        case dismiss = "dismissMatch"
        case unlink = "unlinkTransfer"
        var label: String {
            switch self {
            case .link: "Link"
            case .dismiss: "Dismiss"
            case .unlink: "Unlink"
            }
        }
    }
    func command(_ change: Change, revision latest: JSON) throws -> JSON {
        guard revision == latest else { throw BudgetFailure("Transactions changed. Review this pair again.") }
        guard change == .unlink ? (!suggestion && canUnlink) : suggestion else {
            throw BudgetFailure("This action is no longer available.")
        }
        return ["kind": .string(change.rawValue), "left": outgoing["id"], "right": incoming["id"]]
    }
}

struct TransferMatchesScreen: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var wide = false
    @State private var selected: JSON?
    @State private var editing: JSON?
    @State private var explaining = false
    @State private var finding: TransferRequest?

    var body: some View {
        List {
            TransferSections(finding: $finding, wide: wide, select: { leg in
                if store.canEdit, store.online,
                   let row = store.data["transactions"].array.first(where: { $0.id == leg.id }),
                   row["transferId"].isNull {
                    editing = row
                } else {
                    selected = leg
                }
            })
        }
        .listSectionSpacing(14)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .budgetScrollClearance(24)
        .sheet(item: $finding) { TransferPicker(request: $0) }
        .navigationTitle("Transfer Matches")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await store.refresh() }
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .sheet(item: $editing) { TransactionEditor(entry: $0) }
        .navigationDestination(item: $selected) { TransactionDetail(entry: $0) }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("How Matching Works", systemImage: "info.circle") { explaining = true }
                    .popover(isPresented: $explaining) {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 16) {
                                Text("Automatic matches").font(.headline)
                                Text("One withdrawal and one deposit, within three days, for the same amount and currency.")
                                Text("Manual links").font(.headline)
                                Text("Choose from all dates, including dismissed matches and other currencies. Transfers don’t count toward income or spending.")
                            }.padding(24)
                        }
                        .frame(idealWidth: 360, idealHeight: 310)
                        .presentationDetents([.medium, .large])
                        .presentationDragIndicator(.visible)
                    }
            }
        }
    }
}

private enum TransferFilter: String, CaseIterable {
    case all, suggestion, automatic, manual
    var label: String {
        switch self {
        case .all: "All"
        case .suggestion: "Suggested"
        case .automatic: "Automatic"
        case .manual: "Manual"
        }
    }
}

/// Used in both the register and a single transaction. In the latter, show only
/// the other side, including the actual account and posting date.
struct TransferSections: View {
    @Environment(BudgetStore.self) private var store
    @Binding var finding: TransferRequest?
    var entry: JSON? = nil
    var wide = false
    var select: ((JSON) -> Void)?
    var rename: ((TransferPair) -> Void)?
    @State private var filter = TransferFilter.all
    @State private var pairs = [TransferPair]()
    @State private var offset = 0
    @State private var more = false
    @State private var eligible = false
    var split: ((JSON) -> Void)?
    @State private var error: String?
    @State private var loaded: JSON = .null

    private var request: JSON {
        [store.data["revision"], .string(entry?.id ?? ""), .string(filter.rawValue)]
    }
    private var picker: some View {
        Picker("Matches", selection: $filter) {
            ForEach(TransferFilter.allCases, id: \.self) { choice in
                Text(choice.label).tag(choice)
            }
        }.accessibilityIdentifier("transfers.filter")
    }
    var body: some View {
        Section {
            if entry == nil {
                if wide {
                    picker.pickerStyle(.segmented)
                } else {
                    picker.pickerStyle(.menu)
                }
            }
            if loaded != request {
                ProgressView("Checking transfers…")
            } else {
                if let error { Text(error).foregroundStyle(Color("SupportingText")) }
                if let rename, store.canEdit, let pair = pairs.first(where: { $0.canUnlink && !$0.suggestion }) {
                    Button("Rename Payee", systemImage: "pencil") { rename(pair) }
                        .disabled(!store.online || store.busy)
                }
                if store.canEdit && (entry == nil || eligible) {
                    Button {
                        finding = TransferRequest(revision: store.data["revision"], source: entry)
                    } label: {
                        Label(entry == nil ? "Link Transactions" : "Link the Other Side", systemImage: "link")
                            .frame(minHeight: 44)
                    }
                    .disabled(!store.online || store.busy)
                    .accessibilityIdentifier("transfers.find")
                    if let entry, let split {
                        Button("Split & Link", systemImage: "arrow.triangle.branch") {
                            split(entry)
                        }
                        .frame(minHeight: 44)
                        .disabled(!store.online || store.busy)
                        .accessibilityIdentifier("transfers.split")
                    }
                }
                if entry == nil && store.result["transferMatches"]["needsScan"].bool {
                    Label(
                        store.canEdit
                            ? store.transferScanIssue ?? "Earlier matches pending sync."
                            : "An editor can sync earlier matches.",
                        systemImage: "clock"
                    ).font(.subheadline).foregroundStyle(Color("SupportingText"))
                }
            }
        }
        .task(id: request) { load(append: false) }

        if loaded == request {
            if entry == nil && pairs.isEmpty && error == nil {
                ContentUnavailableView {
                    Label(
                        filter == .suggestion ? "No Suggestions" : "No Transfers Found",
                        systemImage: "arrow.left.arrow.right")
                } actions: {
                    if filter != .all {
                        Button("Show All Transfers") { filter = .all }
                    }
                }
            }
            ForEach(pairs) { pair in
                Section {
                    if wide, entry == nil, let select {
                        HStack(spacing: 16) {
                            side(pair.outgoing, select)
                            Image(systemName: "arrow.forward")
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .accessibilityHidden(true)
                            side(pair.incoming, select)
                        }
                    } else {
                        if entry?.id != pair.outgoing.id { leg(pair.outgoing) }
                        if entry?.id != pair.incoming.id { leg(pair.incoming) }
                    }
                    if store.canEdit && (pair.suggestion || pair.canUnlink) {
                        MatchActions(title: pair.title) {
                            if pair.suggestion {
                                TransferAction(pair: pair, change: .dismiss)
                                TransferAction(pair: pair, change: .link)
                            } else {
                                if let entry {
                                    Button("Change") {
                                        let other = entry.id == pair.outgoing.id ? pair.incoming : pair.outgoing
                                        finding = TransferRequest(revision: pair.revision, source: entry, previous: other)
                                    }
                                    .buttonStyle(.bordered).controlSize(.large)
                                    .disabled(!store.online || store.busy)
                                    .accessibilityIdentifier("transfers.change")
                                }
                                TransferAction(pair: pair, change: .unlink)
                            }
                        }
                    }
                } header: {
                    if !store.canEdit || (!pair.suggestion && !pair.canUnlink) { Text(pair.title) }
                }
            }
            if more { Button("Show More Matches") { load(append: true) } }
        }
    }

    private func leg(_ row: JSON) -> some View {
        TransactionLink(entry: row) {
            TransferLeg(row: row)
        }.accessibilityIdentifier("transfers.counterpart." + row.id)
    }

    // Independent buttons keep the two destinations distinct in a single wide list row.
    private func side(_ row: JSON, _ select: @escaping (JSON) -> Void) -> some View {
        Button {
            select(row)
        } label: {
            HStack {
                TransferLeg(row: row)
                if row["amount"].int > 0 {
                    Image(systemName: "chevron.forward")
                        .font(.footnote.bold()).foregroundStyle(.tertiary).accessibilityHidden(true)
                }
            }.frame(maxWidth: .infinity).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func load(append: Bool) {
        if !append {
            offset = 0
            pairs.removeAll()
            more = false
            eligible = false
        }
        defer { loaded = request }
        do {
            let page: JSON
            if entry == nil && filter == .all && offset == 0 && !store.result["transferMatches"].isNull {
                page = store.result["transferMatches"]
            } else {
                page = try store.evaluate(
                    "transferMatches",
                    [
                        store.data, .string(entry?.id ?? ""), .int(offset), .string(filter.rawValue),
                    ])
            }
            let rows = Dictionary(
                store.data["transactions"].array.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let items = page["items"].array
            let revision = store.data["revision"]
            pairs.append(contentsOf: items.compactMap { TransferPair(item: $0, rows: rows, revision: revision) })
            if let entry {
                eligible = try store.evaluate("canLinkTransfer", [store.data, entry["id"]]).bool
            }
            more = page["more"].bool && !items.isEmpty
            offset += items.count
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}

struct TransferPayeeEditor: View {
    @Environment(BudgetStore.self) private var store
    let pair: TransferPair
    let entry: JSON
    @State private var name: String

    init(pair: TransferPair, entry: JSON) {
        self.pair = pair
        self.entry = entry
        _name = State(initialValue: entry["payee"].string)
    }

    var body: some View {
        let payees = store.data["payees"].array
        LedgerForm(
            title: "Rename Payee", disabled: name.ledgerTrim.isEmpty || name.ledgerTrim == entry["payee"].string,
            draft: .string(name),
            action: {
                try await store.save(pair.rename(entry.id, to: name, revision: store.data["revision"]))
            }
        ) {
            Section {
                TransactionRow(entry: entry, showOriginal: true)
                TextField("Payee", text: $name, axis: .vertical).autocorrectionDisabled()
                if !payees.isEmpty {
                    LedgerChooser(
                        title: "Saved payee",
                        selection: Binding(
                            get: { payees.first { $0["name"].string == name }?.id ?? "" },
                            set: { id in
                                if let selected = payees.first(where: { $0.id == id }) {
                                    name = selected["name"].string
                                }
                            }),
                        choices: payees.map { LedgerOption($0.id, $0["name"].string, $0["aliases"].ledgerText) },
                        empty: "Choose", allowEmpty: false, alwaysSearch: true)
                }
            } footer: {
                Text("Only this side of the transfer will change.")
            }
        }
    }
}

struct MatchActions<Actions: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        let layout =
            typeSize >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 8))
        layout {
            Text(title).font(.subheadline).foregroundStyle(Color("SupportingText"))
                .frame(maxWidth: .infinity, alignment: .leading)
            actions()
        }
    }
}

struct TransferLeg: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let row: JSON
    var showCurrency = false
    private var source: String {
        if row.bankEntry { return "Bank sync" }
        return row["source"].string == "csv" ? "Import" : "Manual"
    }
    var body: some View {
        let account = store.account(row["accountId"].string)
        let value = row["amount"].int
        let code = account["currency"].string
        let amount = (value > 0 ? "+" : "") + store.money(value, code)
        let category =
            row["transferOrigin"]["categoryId"].isNull ? row["categoryId"] : row["transferOrigin"]["categoryId"]
        let details = [
            dayLabel(row["date"].string),
            store.category(category.string)["name"].string,
            source == "Manual" ? "" : source,
            (showCurrency || code != store.currency) && !amount.contains(code) ? code : "",
        ].filter { !$0.isEmpty }.joined(separator: " · ")
        HStack(spacing: 11) {
            if !size.isAccessibilitySize {
                let kind = account["kind"].string
                LedgerSymbol(
                    icon: Ledger.accountSymbols[kind] ?? "wallet.bifold.fill",
                    color: Ledger.accountColors[kind] ?? .accentColor, initials: account["logo"].string)
            }
            VStack(alignment: .leading, spacing: 3) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(account["name"].string).frame(maxWidth: .infinity, alignment: .leading)
                        Text(amount).monospacedDigit().fixedSize().foregroundStyle(value < 0 ? Color.budgetNegative : Color.budgetPositive)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(account["name"].string)
                        Text(amount).monospacedDigit().foregroundStyle(value < 0 ? Color.budgetNegative : Color.budgetPositive)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.body.weight(.medium))
                if !row["payee"].string.isEmpty && row["payee"] != account["name"] {
                    Text(row["payee"].string).font(.subheadline).foregroundStyle(Color.budgetInk)
                }
                Text(details).font(.footnote).foregroundStyle(Color.budgetMuted)
            }
        }
        .padding(.vertical, 3)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(
            [value < 0 ? "Outgoing" : "Incoming", source == "Manual" ? source : ""]
                .filter { !$0.isEmpty }.joined(separator: ", "))
    }
}

private struct TransferAction: View {
    @Environment(BudgetStore.self) private var store
    let pair: TransferPair
    let change: TransferPair.Change
    var onSuccess: () -> Void = {}
    @State private var confirmation: TransferPair?
    @Environment(\.dynamicTypeSize) private var typeSize

    private var title: String {
        switch change {
        case .link: "Link these transactions?"
        case .dismiss: "Dismiss this suggestion?"
        case .unlink: "Unlink this transfer?"
        }
    }

    private func leg(_ row: JSON, direction: String, includeCode: Bool) -> some View {
        let account = store.account(row["accountId"].string)
        return LabeledContent {
            SignedAmount(amount: row["amount"].int, currency: account["currency"].string, includeCode: includeCode)
                .font(.headline)
        } label: {
            Text(account["name"].string).font(.headline)
            Text("\(direction) · \(dayLabel(row["date"].string))").foregroundStyle(Color.budgetMuted)
        }
        .accessibilityElement(children: .combine)
    }

    private func review(_ snapshot: TransferPair) -> some View {
        let cross = store.account(snapshot.outgoing["accountId"].string)["currency"]
            != store.account(snapshot.incoming["accountId"].string)["currency"]
        return LedgerForm(title: title, label: change.label, bottomConfirmation: true, action: {
            try await store.save(snapshot.command(change, revision: store.data["revision"]))
            onSuccess()
        }) {
            Section {
                leg(snapshot.outgoing, direction: "From", includeCode: cross)
                leg(snapshot.incoming, direction: "To", includeCode: cross)
            } footer: {
                switch change {
                case .link:
                    if cross { Text("Check both amounts and currencies.") }
                    Text("Both entries stay in your accounts. This transfer won’t count as income or spending.")
                case .dismiss: Text("You can still link these entries later.")
                case .unlink:
                    Text("Both entries keep their original types. Totals may change. This pair won’t auto-link again.")
                }
            }
        }
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var action: some View {
        Button {
            confirmation = pair
        } label: {
            Text(change.label).frame(minWidth: 44)
        }
    }

    var body: some View {
        Group {
            if change == .link {
                action.buttonStyle(.borderedProminent)
            } else {
                action.buttonStyle(.bordered)
            }
        }
        .controlSize(.large)
        .accessibilityLabel(change.label)
        .disabled(!store.canEdit || !store.online || store.busy)
        .accessibilityIdentifier("transfers." + change.label.lowercased())
        .sheet(item: $confirmation) { review($0) }
    }
}
