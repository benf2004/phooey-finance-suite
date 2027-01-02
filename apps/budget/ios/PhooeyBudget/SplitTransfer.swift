import SwiftUI

struct SplitTransferRequest: Identifiable {
    let id = UUID()
    let revision: JSON
    let source: JSON
    var added: [JSON] = []
    var selected: [JSON] = []

    // A group has one withdrawal or one deposit on the source side.
    static func fromSelection(_ rows: [JSON], revision: JSON) -> SplitTransferRequest? {
        guard (2...31).contains(rows.count) else { return nil }
        let debits = rows.filter { $0["amount"].int < 0 }
        let credits = rows.filter { $0["amount"].int > 0 }
        guard debits.count + credits.count == rows.count else { return nil }
        if debits.count == 1 {
            return SplitTransferRequest(revision: revision, source: debits[0], selected: credits)
        }
        if credits.count == 1 {
            return SplitTransferRequest(revision: revision, source: credits[0], selected: debits)
        }
        return nil
    }

    func command(_ split: TransferAllocation, data: JSON) throws -> JSON {
        guard revision == data["revision"], split.ready, split.total == abs(source["amount"].int),
              added.isEmpty ? data["transactions"].array.contains(source) : added.last?["value"] == source
        else { throw BudgetFailure("Review the transactions and amounts before linking.") }
        let sign = source["amount"].int.signum()
        let parts: [JSON] = split.rows.map { row in
            ["id": row["id"], "amount": .int(-sign * split.amount(row))]
        }
        let link: JSON = [
            "kind": "splitTransfer", "id": source["id"], "amount": .int(sign * split.sum), "parts": .array(parts),
        ]
        return added.isEmpty ? link : .array(added + [link])
    }
}

struct TransferAllocation {
    let total: Int
    let currency: String
    private(set) var rows: [JSON] = []
    private(set) var inputs: [String: String] = [:]
    var keep = false

    init(total: Int, currency: String, selected: [JSON] = []) {
        self.total = total
        self.currency = currency
        for row in selected { toggle(row) }
    }

    func amount(_ row: JSON) -> Int { minorUnits(inputs[row.id] ?? "", currency) ?? 0 }
    func valid(_ row: JSON) -> Bool {
        let value = amount(row)
        return value > 0 && value <= abs(row["amount"].int)
    }
    var sum: Int { rows.reduce(0) { $0 + max(0, amount($1)) } }
    var remaining: Int { total - sum }
    var ready: Bool {
        !rows.isEmpty && rows.count <= 30 && rows.allSatisfy(valid) && (remaining == 0 || (remaining > 0 && keep))
    }
    mutating func update(_ row: JSON, _ value: String) {
        inputs[row.id] = value
        keep = false
    }
    mutating func toggle(_ row: JSON) {
        if inputs.removeValue(forKey: row.id) != nil {
            rows.removeAll { $0.id == row.id }
        } else {
            guard rows.count < 30 else { return }
            let full = abs(row["amount"].int)
            let value = remaining > 0 ? min(full, remaining) : full
            rows.append(row)
            inputs[row.id] = moneyText(value, currency)
        }
        keep = false
    }
}

private func remainderLabel(_ row: JSON) -> String {
    let type = row["transferOrigin"]["type"].isNull ? row["type"] : row["transferOrigin"]["type"]
    return type == "expense" || row["amount"].int < 0 ? "an expense" : "income"
}

struct SplitTransferSheet: View {
    @Environment(BudgetStore.self) private var store
    let request: SplitTransferRequest
    var completed: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @State private var candidates: [JSON]?
    @State private var failure: String?
    private var source: JSON { request.source }

    var body: some View {
        Group {
            if let failure {
                ContentUnavailableView {
                    Label("Can’t Link Payments", systemImage: "link")
                } description: {
                    Text(failure)
                } actions: {
                    Button("Close") { dismiss() }.buttonStyle(.bordered)
                }
            } else if let candidates {
                AllocationForm(request: request, candidates: candidates, completed: completed,
                    split: TransferAllocation(total: abs(source["amount"].int),
                                              currency: store.account(source["accountId"].string)["currency"].string,
                                              selected: request.selected))
            } else {
                ProgressView("Finding payments…")
            }
        }
        .task {
            do {
                let rows = try store.evaluate("allocationCandidates", [store.data, source]).array
                if request.added.isEmpty {
                    guard try store.evaluate("canLinkTransfer", [store.data, source["id"]]).bool,
                          request.selected.allSatisfy({ rows.contains($0) }) else {
                        throw BudgetFailure("Choose posted, unsplit and unlinked payments in the same currency.")
                    }
                }
                candidates = rows
            } catch { failure = error.localizedDescription }
        }
    }
}

private struct AllocationForm: View {
    @Environment(BudgetStore.self) private var store
    let request: SplitTransferRequest
    let candidates: [JSON]
    let completed: () -> Void
    @State var split: TransferAllocation
    private var source: JSON { request.source }
    private func money(_ amount: Int) -> String { store.money(amount, split.currency) }
    private var deposits: Bool { source["amount"].int < 0 }
    private var pickerTitle: String { deposits ? "Choose Deposits" : "Choose Withdrawals" }

    var body: some View {
        LedgerForm(title: "Split & Link", label: "Link", disabled: !split.ready, keyboardDone: true,
                   modified: !split.rows.isEmpty, action: {
            try await store.save(request.command(split, data: store.data))
            completed()
        }) {
            Section {
                TransactionRow(entry: source)
                VStack(alignment: .leading, spacing: 8) {
                    LabeledContent("Allocated", value: "\(money(split.sum)) of \(money(split.total))")
                        .font(.headline).monospacedDigit()
                    ProgressView(value: Double(min(split.sum, split.total)), total: Double(split.total))
                    if split.remaining < 0 {
                        Text("\(money(-split.remaining)) over").foregroundStyle(Color.budgetNegative)
                    } else if split.remaining == 0 {
                        Label("Balanced · \(money(0)) remaining", systemImage: "checkmark.circle").foregroundStyle(Color.budgetPositive)
                    } else if split.sum > 0 && split.rows.allSatisfy(split.valid) {
                        Toggle("Keep \(money(split.remaining)) as \(remainderLabel(source))", isOn: $split.keep)
                            .accessibilityIdentifier("allocation.keep")
                    }
                }.font(.subheadline).padding(.vertical, 4)
            }
            Section {
                ForEach(split.rows) { row in
                    VStack(alignment: .leading, spacing: 10) {
                        TransactionRow(entry: row)
                        LabeledContent("Link amount (\(split.currency))") {
                            TextField("Amount", text: Binding(
                                get: { split.inputs[row.id] ?? "" }, set: { split.update(row, $0) }
                            ))
                            .keyboardType(.decimalPad).monospacedDigit().multilineTextAlignment(.trailing)
                            .textFieldStyle(.roundedBorder).frame(maxWidth: 150)
                            .accessibilityLabel("Link amount in \(split.currency)")
                            .accessibilityIdentifier("allocation.amount." + row.id)
                        }
                        let full = abs(row["amount"].int)
                        if !split.valid(row) {
                            Text("Enter a positive amount up to \(money(full)).")
                                .font(.subheadline).foregroundStyle(Color.budgetNegative)
                        } else if split.amount(row) < full {
                            Text("\(money(full - split.amount(row))) stays as \(remainderLabel(row)).")
                                .font(.subheadline).foregroundStyle(Color.budgetMuted)
                        }
                        Button("Remove", systemImage: "minus.circle", role: .destructive) { split.toggle(row) }
                            .buttonStyle(.borderless).frame(minHeight: 44)
                    }
                }
                if candidates.isEmpty {
                    Text("No unlinked \(source["amount"].int < 0 ? "deposits" : "withdrawals") in \(split.currency).")
                        .foregroundStyle(Color.budgetMuted)
                } else {
                    NavigationLink {
                        AllocationPicker(candidates: candidates, deposits: deposits, split: split) { split = $0 }
                    } label: {
                        Label(split.rows.isEmpty ? pickerTitle : (deposits ? "Add Deposit" : "Add Withdrawal"),
                              systemImage: "plus.circle")
                    }
                    .accessibilityIdentifier("allocation.choose")
                }
            } header: {
                Text(deposits ? "Deposits" : "Withdrawals")
            } footer: {
                Text("Linked amounts count as transfers. Any remainder keeps its original category.")
            }
        }
    }
}

private struct AllocationPicker: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let candidates: [JSON]
    let deposits: Bool
    @State var split: TransferAllocation
    let apply: (TransferAllocation) -> Void
    @State private var query = ""
    @State private var index = [String: String]()
    var body: some View {
        let term = query.ledgerTrim
        let matches = term.isEmpty ? candidates : candidates.filter { row in
            let text = index[row.id] ?? store.transferKeywords(row, date: dayLabel(row["date"].string))
            return text.localizedStandardContains(term)
        }
        List {
            Section {
                ForEach(matches) { row in
                    let selected = split.inputs[row.id] != nil
                    Button {
                        split.toggle(row)
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                .font(.title3).foregroundStyle(selected ? Color.accentColor : Color.budgetMuted)
                            TransactionRow(entry: row)
                        }.contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!selected && split.rows.count >= 30)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("allocation.choice." + row.id)
                }
            } header: {
                VStack(alignment: .leading, spacing: 6) {
                    LabeledContent(deposits ? "Withdrawal" : "Deposit", value: store.money(split.total, split.currency))
                        .font(.headline).foregroundStyle(Color.budgetInk)
                    Text("Choose up to 30 \(deposits ? "deposits" : "withdrawals") in \(split.currency). Adjust amounts next.")
                }.textCase(nil)
            }
        }
        .overlay { if matches.isEmpty { ContentUnavailableView.search(text: term) } }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Payee, account, date or amount")
        .budgetPanel().navigationTitle(deposits ? "Choose Deposits" : "Choose Withdrawals")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            HStack(spacing: 12) {
                Text("\(split.rows.count) selected").font(.subheadline.weight(.medium))
                    .foregroundStyle(Color.budgetMuted)
                Spacer()
                Button("Done") { apply(split); dismiss() }
                    .disabled(split.rows.isEmpty)
                    .buttonStyle(.borderedProminent).controlSize(.large).tint(Color.budgetAction)
                    .accessibilityIdentifier("allocation.done")
            }
            .padding(.horizontal, 20).padding(.vertical, 8).background(.bar)
        }
        .task { index = await store.transferSearchIndex(candidates) }
    }
}

struct SplitTransferDetails: View {
    @Environment(BudgetStore.self) private var store
    let entry: JSON
    @State private var confirming = false
    @State private var error: String?

    var body: some View {
        let rows = store.data["transactions"].array.filter { $0["transferId"] == entry["transferId"] }
        let currency = store.account(entry["accountId"].string)["currency"].string
        Section {
            ForEach([entry] + rows.filter { $0.id != entry.id }) { row in
                let linked = row["transferOrigin"]["allocated"].int
                let leftover = row["amount"].int - linked
                VStack(alignment: .leading, spacing: 4) {
                    if row.id != entry.id { TransactionRow(entry: row) }
                    LabeledContent("Linked", value: store.money(linked, currency)).monospacedDigit()
                    if leftover != 0 {
                        let category = store.category(row["transferOrigin"]["categoryId"].string)["name"].string
                        Text("\(store.money(abs(leftover), currency)) stays as \(remainderLabel(row))\(category.isEmpty ? "" : " · " + category)")
                            .foregroundStyle(Color.budgetMuted)
                    }
                }.font(.subheadline)
            }
            if store.canEdit {
                Button("Unlink All", systemImage: "link", role: .destructive) { confirming = true }
                    .disabled(!store.online || store.busy)
                    .accessibilityIdentifier("allocation.unlink")
            }
        } header: {
            Text("Split transfer")
        }
        .confirmationDialog("Unlink all transactions?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Unlink All", role: .destructive) {
                Task {
                    do { try await store.save(["kind": "unlinkGroup", "transferId": entry["transferId"]]) }
                    catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("All linked amounts will return to their original transactions and categories.")
        }
        .ledgerError($error)
    }
}
