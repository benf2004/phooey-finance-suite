import PhotosUI
import SwiftUI
import Vision
import VisionKit
import ImageIO

struct TransactionEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.verticalSizeClass) private var height
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 54
    var entry: JSON? = nil
    var accountID: String = ""
    var prefill: JSON? = nil
    var receiptSource: ReceiptSource? = nil
    @State private var reading: ReceiptSource?
    @FocusState private var editingPayee: Bool
    @FocusState private var editingNote: Bool
    @FocusState private var editingAmount: Bool
    private var compactTransfer: Bool { editingAmount && newTransfer && !textSize.isAccessibilitySize }
    @State private var draft: JSON = [:]
    @State private var kind = "expense"
    @State private var multiple = false
    private var modeTint: Color { transfer ? .accentColor : kind == "expense" ? .budgetNegative : .budgetPositive }
    @State private var amount = ""
    @State private var received = ""
    @State private var swappedSource: String?
    @State private var canMatch = false
    @State private var matchRequest: TransferRequest?
    @Environment(\.dismiss) private var dismiss
    @State private var allocation: SplitTransferRequest?
    @State private var allocationError: String?
    @State private var linked = false
    @State private var chosenLeg: JSON?
    @State private var matchRevision: JSON = .null
    @State private var initialFields: JSON = .null
    @State private var originalKind = ""
    @State private var original = ""
    @State private var template = ""
    @State private var toAccount = ""
    @State private var parts = [JSON]()
    @State private var payments = [JSON]()
    @State private var refund = ""
    @State private var categories = [JSON]()
    @State private var addPayee = false
    @State private var aliasMode: String? = "contains"
    @State private var preview = BudgetPayeePreview()
    private var previewQuery: JSON {
        guard addPayee && canAddPayee else { return .null }
        return BudgetPayeePreview.query(remembered, store.data["revision"])
    }
    @State private var newPayeeID = newID()
    @State private var expanded = false
    @State private var showTags = false
    @State private var choosingTags = false
    @State private var matches = [JSON]()
    @State private var matchError: String?
    @State private var addingAccount = false
    @State private var loadTemplate = ""
    @State private var appliedTemplate = false
    @State private var showingAllPayees = false
    private var accounts: [JSON] { store.data["accounts"].array.filter { !$0.valuedAccount && !$0["archived"].bool } }
    private var account: JSON { store.account(draft["accountId"].string) }
    private var currency: String { account.id.isEmpty ? store.currency : account["currency"].string }
    private var otherUnit: String { store.account(toAccount)["currency"].string }
    private var cross: Bool { !otherUnit.isEmpty && otherUnit != currency }
    private var transfer: Bool { kind == "transfer" }
    private var locked: Bool { entry?.bankEntry == true || !(entry?["paymentId"].string ?? "").isEmpty }
    private var categoryOptions: [LedgerOption] {
        Ledger.categories(store.data["categories"].array + categories, date: draft["date"].string)
    }
    private var total: Int { minorUnits(amount, currency) ?? 0 }
    private func sum(_ rows: [JSON]) -> Int {
        rows.reduce(0) { $0 + (minorUnits($1["input"].string, currency) ?? 0) }
    }
    private var newTransfer: Bool { transfer && entry == nil }
    private var matchingExisting: Bool {
        entry != nil && (chosenLeg != nil || (transfer && originalKind != "transfer"))
    }
    private var fields: JSON {
        [draft, .string(amount), .string(received), .string(original), .string(template),
         .string(refund), .array(parts), .array(payments), .bool(addPayee)]
    }
    private var changedFields: Bool {
        entry != nil && (fields != initialFields || (kind != originalKind && !transfer))
    }
    private var linkSource: JSON {
        if let entry { return entry }
        return ["id": draft["id"], "accountId": draft["accountId"], "date": draft["date"],
                "amount": .int(-max(0, total)), "type": "transfer"]
    }
    private var proposedMatch: TransferRequest {
        TransferRequest(revision: store.data["revision"], source: linkSource, newSource: entry == nil)
    }
    private var onlineOnly: Bool {
        entry != nil || !["income", "expense"].contains(kind) || (kind == "expense" && !payments.isEmpty)
    }
    private func invalidAmount(_ value: String, in unit: String) -> Bool {
        (minorUnits(value, unit) ?? 0) <= 0
    }
    private var valid: Bool {
        if !previewQuery.isNull && !preview.ready(previewQuery) { return false }
        guard !account.id.isEmpty, !account["archived"].bool, total > 0 else { return false }
        if chosenLeg != nil {
            return matchRevision == store.data["revision"]
                && !changedFields && store.online
        }
        if matchingExisting { return false }
        if transfer && entry == nil {
            return accounts.contains(where: { $0.id == toAccount }) && toAccount != account.id
                && (!cross || (minorUnits(received, otherUnit) ?? 0) > 0)
        }
        guard !draft["payee"].string.ledgerTrim.isEmpty else { return false }
        if !parts.isEmpty {
            guard sum(parts) == total,
                !parts.contains(where: {
                    $0["categoryId"].string.isEmpty || invalidAmount($0["input"].string, in: currency)
                })
            else { return false }
        }
        if kind == "expense" && !payments.isEmpty {
            guard sum(payments) < total, !payments.contains(where: { invalidAmount($0["input"].string, in: currency) })
            else { return false }
        }
        return true
    }
    private var sheetTitle: String {
        if textSize.isAccessibilitySize { return entry == nil ? "Add Entry" : "Edit Entry" }
        return entry == nil ? "Add Transaction" : "Edit Transaction"
    }
    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                editor
                    .onChange(of: editingPayee) {
                        if editingPayee { revealPayee(in: proxy) }
                    }
                    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                        if editingPayee { revealPayee(in: proxy) }
                    }
            }
        }
    }

    private func revealPayee(in proxy: ScrollViewProxy) {
        // Leave room below the field for the list, including when switching from the amount keypad.
        let anchor = height == .compact || textSize >= .xxLarge ? UnitPoint.top : UnitPoint(x: 0.5, y: 0.2)
        proxy.scrollTo("payeeRow", anchor: anchor)
    }

    private func snapshot() -> DraftSnapshot {
        let row = store.data["transactions"].array.first { $0.id == entry?.id } ?? .null
        let unit = store.account(row["accountId"].string)["currency"].string
        let summary = row.isNull ? "Removed" : [
            row["payee"].string, dayLabel(row["date"].string), store.money(row["amount"].int, unit), row["note"].string,
        ].filter { !$0.isEmpty }.joined(separator: " · ")
        // Linked legs and allocations require a new match if the ledger has changed.
        let standalone = !row.isNull && row["transferId"].isNull && row["paymentId"].isNull
            && row["refundOf"].isNull && row["occurrence"].isNull
        let dependencies: JSON = standalone ? [
            row, store.data["accounts"], store.data["categories"], store.data["settings"],
            store.data["payees"], store.data["bills"], store.data["tags"],
        ] : .null
        return DraftSnapshot(scope: store.scope, revision: store.data["revision"],
                             dependencies: dependencies, summary: summary)
    }

    private var editor: some View {
        LedgerForm(
            title: sheetTitle,
            label: store.online || onlineOnly ? "Save" : "Queue", disabled: !valid,
            onlineOnly: onlineOnly, checkRevision: entry != nil, keyboardDone: !editingPayee && !compactTransfer,
            embedded: true, headerTint: modeTint, review: entry == nil ? nil : snapshot,
            modified: !initialFields.isNull && (appliedTemplate || fields != initialFields || kind != originalKind
                || !toAccount.isEmpty || chosenLeg != nil), action: save
        ) {
            if accounts.isEmpty {
                Section {
                    Button("Add Account", systemImage: "plus.circle") { addingAccount = true }.disabled(!store.online)
                    if !store.online { Label("Reconnect to add your first account.", systemImage: "wifi.slash") }
                }
            } else if !draft.id.isEmpty {
                basics
                if addPayee && canAddPayee {
                    BudgetPayeeHistory(query: previewQuery, preview: $preview)
                }
                if canSchedule && (newTransfer || hasSchedule) { Section { scheduled } }
                if !newTransfer && !matchingExisting {
                    if !transfer { allocationFields }
                    optionalFields
                    details
                    if let entry {
                        Section {
                            NavigationLink {
                                TransactionDetail(insideEditor: true, entry: entry)
                            } label: {
                                Label("Transaction details & actions", systemImage: "info.circle")
                            }
                            .disabled(changedFields)
                        }
                    }
                }
            }
        }
        .contentMargins(.top, compactTransfer ? 0 : 8, for: .scrollContent)
        .presentationBackground(Color.budgetCanvas)
        .onChange(of: store.data["revision"]) {
            if let entry, !store.data["transactions"].array.contains(where: { $0.id == entry.id }) { dismiss() }
        }
        .sheet(item: $allocation, onDismiss: { if linked { dismiss() } }) { request in
            SplitTransferSheet(request: request) { linked = true }
        }
        .ledgerError($allocationError)
        .sheet(isPresented: $choosingTags) {
            TagPicker(selection: $draft.ledgerTags(), source: store.tagSource)
        }
        .task(id: previewQuery) {
            if !previewQuery.isNull {
                await BudgetPayeePreview.load(store, payee: remembered, except: entry?.id ?? "", into: $preview)
            }
        }
        .task(id: [account.id, draft["date"].string, toAccount, kind, draft["occurrence"].string,
                    String(store.data["revision"].int)]) {
            matches = []
            matchError = nil
            guard !account.id.isEmpty, !store.data["bills"].array.isEmpty, !transfer || !toAccount.isEmpty
            else { return }
            do {
                var args = [store.data, draft["accountId"], draft["date"]]
                // The saved occurrence is still occupied until Save. It must
                // remain selectable after a draft unlink or replacement.
                let saved = entry?["occurrence"] ?? .null
                let exception = saved.isNull ? draft["occurrence"] : saved
                if !exception.isNull { args.append(exception) }
                matches = try store.evaluate("paymentMatches", args).array.filter {
                    transfer ? $0["bill"]["toAccountId"].string == toAccount : $0["bill"]["toAccountId"].isNull
                }
            } catch { matchError = error.localizedDescription }
        }
        .navigationDestination(item: $matchRequest) { request in
            TransferPicker(request: request) { row in
                if entry == nil {
                    if total == 0 { amount = moneyText(row["amount"].int, currency) }
                    toAccount = ""
                    received = ""
                } else {
                    kind = "transfer"
                }
                matchRevision = request.revision
                chosenLeg = row
            }
        }
        .onAppear {
            if draft.id.isEmpty {
                load(entry ?? prefill ?? .null)
                reading = receiptSource
            }
        }
        .sheet(item: $reading) { source in
            ReceiptReview(source: source, currency: currency, payee: draft["payee"].string, amount: amount) { name, value in
                draft["payee"] = .string(name)
                amount = value
            }
        }
        .onChange(of: [draft["accountId"].string, toAccount]) { old, new in
            defer { swappedSource = nil }
            let changedSource = !old[0].isEmpty && old[0] != new[0]
            if changedSource {
                chosenLeg = nil
                if new[0] == toAccount { toAccount = "" }
            }
            if changedSource || old[1] != new[1] { draft.remove("occurrence") }
            let changedCurrency = changedSource && store.account(old[0])["currency"] != store.account(new[0])["currency"]
            if changedCurrency { refund = "" }
            if changedCurrency || old[1] != new[1] { received = swappedSource ?? "" }
        }
        .onChange(of: kind) { old, new in
            if new != "transfer" { chosenLeg = nil }
            if new != "refund" { refund = "" }
            if (old == "transfer") != (new == "transfer") && entry == nil { draft.remove("occurrence") }
        }
        .sheet(
            isPresented: $addingAccount,
            onDismiss: {
                if account.id.isEmpty { draft["accountId"] = accounts.first?["id"] ?? .null }
            }
        ) { AccountEditor() }
    }

    private var typePicker: some View {
        let canTransfer = store.online && (entry == nil || (canMatch && !changedFields))
        let selected = kind == "refund" ? "income" : kind
        return Picker("Type", selection: Binding(
            get: { selected },
            set: { next in
                if next == "transfer" {
                    guard canTransfer else { return }
                } else if locked && next != originalKind { return }
                kind = next
            }
        )) {
            Text("Expense").tag("expense").disabled(locked && originalKind != "expense")
            Text("Income").tag("income").disabled(locked && originalKind != "income" && originalKind != "refund")
            Text("Transfer").tag("transfer").disabled(!canTransfer)
        }
    }

    @ViewBuilder private var modeActions: some View {
        if !transfer && !locked && store.online && (entry == nil || kind == "income" || kind == "refund") {
            HStack(spacing: 10) {
                if entry == nil {
                    Menu {
                        if ReceiptSource.cameraAvailable {
                            Button("Scan receipt", systemImage: "doc.viewfinder") { reading = .camera }
                        }
                        Button("Choose photo", systemImage: "photo") { reading = .photo }
                    } label: { BudgetActionLabel(title: "From receipt", systemImage: "viewfinder") }
                }
                if kind == "income" || kind == "refund" {
                    Button {
                        kind = kind == "refund" ? "income" : "refund"
                    } label: {
                        BudgetActionLabel(title: kind == "refund" ? "Refund ✓" : "Refund", systemImage: "arrow.uturn.backward")
                    }.accessibilityLabel("Refund").accessibilityAddTraits(kind == "refund" ? .isSelected : [])
                }
                if entry == nil {
                    templates
                }
                Spacer(minLength: 0)
            }
            .font(.footnote.weight(.medium)).buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.regular).tint(Color.budgetInk)
        }
    }

    @ViewBuilder private var accountHeading: some View {
        if !transfer {
            let layout = textSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
            layout {
                Text(kind == "expense" ? "Paid from" : "Received into").font(.caption.bold()).textCase(.uppercase)
                if textSize < .xxLarge { Spacer() }
                if entry == nil && store.online && kind == "expense" &&
                    accounts.contains(where: { $0.id != account.id && $0["currency"].string == currency }) {
                    Picker("Payment accounts", selection: $multiple) {
                        Text("One account").tag(false)
                        Text("Several accounts").tag(true)
                    }.labelsHidden().pickerStyle(.segmented).textCase(nil)
                        .frame(maxWidth: textSize >= .xxLarge ? .infinity : 238)
                        .disabled(!payments.isEmpty)
                }
            }
        }
    }

    @ViewBuilder private func amountWarning(_ value: String, in unit: String) -> some View {
        if !value.isEmpty && invalidAmount(value, in: unit) {
            Label("Enter a positive amount in \(unit).", systemImage: "exclamationmark.circle")
                .font(.subheadline).foregroundStyle(Color.budgetNegative)
        }
    }

    @ViewBuilder private var typeSelector: some View {
        if entry?["type"].string == "transfer" {
            Text(kind.capitalized).font(.headline)
        } else if textSize >= .xxLarge {
            typePicker.pickerStyle(.menu).controlSize(.large)
        } else {
            typePicker.pickerStyle(.segmented).controlSize(.large)
                .frame(minHeight: 44)
        }
    }

    private var amountField: some View {
        // During payee entry, keep the amount visible without taking a separate line for currency.
        let compact = compactTransfer || (editingPayee && textSize < .xxLarge)
        let local = Locale.current
        let unit = currency == local.currency?.identifier ? (local.currencySymbol ?? currency) : currency
        let sign = transfer ? "" : kind == "expense" ? "−" : "+"
        let tint: Color = transfer ? .budgetMuted : kind == "expense" ? .budgetNegative : .budgetPositive
        return VStack(spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(sign + unit)
                    .font(compact ? .headline : .title.bold())
                    .foregroundStyle(tint)
                    .accessibilityHidden(true)
                TextField(
                    "Amount", text: $amount,
                    prompt: Text("0").foregroundColor(Color.budgetMuted)
                )
                .font(compact ? .title2.weight(.semibold) : .system(size: amountSize, weight: .bold))
                .monospacedDigit()
                .minimumScaleFactor(0.5)
                .multilineTextAlignment(.center)
                .keyboardType(.decimalPad)
                .foregroundStyle(kind == "income" || kind == "refund" ? Color.budgetPositive : Color.budgetInk)
                .frame(minWidth: 44, maxWidth: max(44, CGFloat(amount.count) * (compact ? 15 : amountSize * 0.65) + 10), minHeight: 44)
                .disabled(locked || matchingExisting || chosenLeg != nil)
                .accessibilityLabel("Amount in \(currency)")
                .focused($editingAmount)
                .accessibilityIdentifier("transaction.amount")
                if compactTransfer {
                    Button("Done") { editingAmount = false }
                        .buttonStyle(.borderless).frame(minWidth: 44, minHeight: 44)
                }
            }
            .frame(maxWidth: .infinity)
            if !compact {
                Text("\(currency) · \(account["name"].string)")
                    .font(.footnote).foregroundStyle(Color.budgetMuted)
            }
            amountWarning(amount, in: currency)
        }
        .frame(maxWidth: .infinity)
    }

    private var entryTime: Binding<Date> {
        Binding(get: {
            let pieces = draft["time"].string.split(separator: ":").compactMap { Int($0) }
            guard pieces.count == 2 else { return .now }
            return Calendar.current.date(from: DateComponents(hour: pieces[0], minute: pieces[1])) ?? .now
        }, set: { value in
            let fields = Calendar.current.dateComponents([.hour, .minute], from: value)
            draft["time"] = .string(String(format: "%02d:%02d", fields.hour ?? 0, fields.minute ?? 0))
        })
    }

    @ViewBuilder private var basics: some View {
        if !store.online && !onlineOnly {
            Label("Offline · Saves to the queue", systemImage: "wifi.slash")
                .font(.subheadline).foregroundStyle(Color.budgetMuted)
        }
        Section {
            VStack(spacing: editingPayee || compactTransfer ? 4 : 9) {
                typeSelector
                if !editingPayee && !compactTransfer { modeActions }
                amountField
                if !newTransfer && !matchingExisting && draft["excluded"].bool {
                    Label("Excluded from budget", systemImage: "eye.slash").font(.subheadline)
                }
            }
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
            .listRowBackground(Color.clear)
        }
        Section {
            LedgerChooser(
                title: transfer ? (linkSource["amount"].int > 0 ? "To" : "From") : "Account", selection: $draft.ledgerString("accountId"),
                choices: accounts.map(\.ledgerOption), empty: "Choose", allowEmpty: false, symbol: "wallet.bifold", badge: currency
            )
            .disabled(locked || matchingExisting || chosenLeg != nil)
            .accessibilityIdentifier(transfer ? "transaction.from" : "transaction.account")
        } header: { accountHeading }
        .listRowBackground(Color.budgetCard)
        if kind == "expense" && entry == nil && (multiple || !payments.isEmpty) { fundingFields }
        if newTransfer && chosenLeg == nil {
            Section {
                transferFields
            } header: {
                HStack {
                    Text("Where the money goes")
                    Spacer()
                    Button {
                        let exchange = cross
                        let source = account.id
                        draft["accountId"] = .string(toAccount)
                        toAccount = source
                        if exchange {
                            swappedSource = amount
                            amount = received
                        }
                    } label: {
                        Image(systemName: "arrow.up.arrow.down").frame(width: 44, height: 44).budgetGlass(Circle())
                    }.accessibilityLabel("Swap accounts").disabled(toAccount.isEmpty)
                }
            }
        }
        Section {
            if !transfer && parts.isEmpty && refund.isEmpty {
                let layout = textSize >= .xxLarge
                    ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                layout {
                    categoryChooser($draft.ledgerString("categoryId"))
                    Button {
                        var first: JSON = ["id": .string(newID())]
                        if !draft["categoryId"].isNull { first["categoryId"] = draft["categoryId"] }
                        parts = [first, ["id": .string(newID())]]
                    } label: {
                        BudgetActionLabel(title: "Split", systemImage: "arrow.triangle.branch")
                            .font(.footnote.weight(.semibold)).fixedSize()
                            .padding(.horizontal, 12).padding(.vertical, 7)
                            .background(Color.budgetMuted.opacity(0.1), in: Capsule())
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.borderless).layoutPriority(1).accessibilityLabel("Split by Category")
                        .accessibilityIdentifier("transaction.split")
                }
            }
            let dateLayout = textSize >= .xxLarge
                ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 8))
            dateLayout {
                DatePicker(selection: $draft.ledgerDate("date", fallback: store.today), displayedComponents: .date) {
                    LedgerFieldLabel(title: "Date", symbol: "calendar")
                }.disabled(locked || matchingExisting)
                if !newTransfer && !matchingExisting {
                    if draft["time"].string.isEmpty {
                        Button { entryTime.wrappedValue = .now } label: {
                            BudgetActionLabel(title: "Time", systemImage: "clock")
                                .font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetInk)
                                .padding(.horizontal, 12).frame(minHeight: 44)
                                .background(Color.budgetMuted.opacity(0.1), in: Capsule())
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).fixedSize(horizontal: true, vertical: false)
                        .accessibilityLabel("Time")
                    } else {
                        DatePicker("Time", selection: entryTime, displayedComponents: .hourAndMinute).labelsHidden()
                    }
                }
            }.frame(minHeight: 44)
            if !transfer && !locked {
                Toggle(isOn: $draft.ledgerBool("pending")) {
                    LedgerFieldLabel(title: "Pending", symbol: "clock")
                }
            }
            if draft["date"].string != store.today && !locked && !matchingExisting && chosenLeg == nil {
                Button("Today") { draft["date"] = .string(store.today) }.frame(minHeight: 44)
            }
        } footer: {
            if locked && !matchingExisting {
                Text(
                    entry?.bankEntry == true
                        ? "Bank amounts, accounts and dates are fixed."
                        : "Shared payments keep their amounts and date.")
            }
        }
        .listRowInsets(EdgeInsets(top: compactTransfer ? 0 : 4, leading: 16, bottom: compactTransfer ? 0 : 4, trailing: 16))
        .listRowBackground(Color.budgetCard)
        if !newTransfer && !matchingExisting {
            Section {
                if kind == "refund" { purchase }
                payeeFields.id("payeeRow")
                if editingPayee { suggestions }
                LedgerField("Payment type", $draft.ledgerString("method"), hint: "Optional", symbol: "creditcard")
                    .accessibilityLabel("Payment method")
                    .accessibilityIdentifier("transaction.method")
                noteField
            }.listRowBackground(Color.budgetCard)
        }
        if newTransfer || canMatch {
            matchFields
        } else if entry == nil && kind != "refund" && parts.isEmpty && payments.isEmpty && store.online && (expanded || total > 0) {
            Section("Transfers") {
                splitLinkButton
            }
        }
    }

    private var splitLinkButton: some View {
        Button {
            do {
                let actions: [JSON]
                if entry != nil {
                    actions = []
                } else if newTransfer {
                    var withdrawal = linkSource
                    withdrawal["payee"] = "Withdrawal"
                    actions = [["kind": "transaction", "value": withdrawal]]
                } else {
                    actions = try transactionActions(units: total)
                }
                guard let source = entry ?? actions.last?["value"] else { return }
                editingAmount = false
                allocation = SplitTransferRequest(revision: store.data["revision"], source: source, added: actions)
            } catch { allocationError = error.localizedDescription }
        } label: {
            transferAction("Split & Link", icon: "arrow.triangle.branch", multiple: true)
        }
        .buttonStyle(.borderless)
        .disabled(changedFields || !store.online || store.busy || (entry == nil &&
            (total <= 0 || account.id.isEmpty || draft["pending"].bool || !draft["occurrence"].string.isEmpty
                || !template.ledgerTrim.isEmpty || (newTransfer ? !toAccount.isEmpty : !valid))))
        .accessibilityLabel("Split & Link")
        .accessibilityHint("Link all or part of this amount to other payments")
        .accessibilityIdentifier("transfers.split")
    }

    private func transferAction(_ title: String, icon: String, multiple: Bool) -> some View {
        let deposits = entry.map { $0["amount"].int < 0 } ?? (kind != "income")
        let detail = multiple
            ? (deposits ? "Allocate across deposits" : "Allocate across withdrawals")
            : (deposits ? "Match one deposit" : "Match one withdrawal")
        return HStack(spacing: 10) {
            if !textSize.isAccessibilitySize {
                Image(systemName: icon).frame(width: 22).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(title).fontWeight(.medium)
                if !compactTransfer {
                    Text(detail).font(.subheadline).foregroundStyle(Color.budgetMuted)
                }
            }
            Spacer()
            Image(systemName: "chevron.right").font(.footnote.bold()).foregroundStyle(.tertiary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(minHeight: compactTransfer ? 36 : 44)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var matchFields: some View {
        Section {
            if let chosenLeg {
                TransferLeg(row: chosenLeg, showCurrency: store.account(chosenLeg["accountId"].string)["currency"].string != currency)
                    .accessibilityIdentifier("transaction.counterpart")
                let layout = textSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading))
                    : AnyLayout(HStackLayout())
                layout {
                    Button("Change", systemImage: "arrow.triangle.2.circlepath") { matchRequest = proposedMatch }
                        .frame(minHeight: 44)
                    if !textSize.isAccessibilitySize { Spacer() }
                    Button("Clear", systemImage: "xmark.circle") {
                        self.chosenLeg = nil
                        if let entry { kind = entry.ledgerType }
                    }.frame(minHeight: 44)
                }.buttonStyle(.borderless)
            } else {
                if !accounts.isEmpty {
                    Button {
                        editingAmount = false
                        matchRequest = proposedMatch
                    } label: {
                        transferAction(proposedMatch.matchTitle, icon: "link", multiple: false)
                    }
                    .buttonStyle(.borderless)
                    .disabled(changedFields || !store.online || store.busy || (newTransfer &&
                        (!draft["occurrence"].string.isEmpty || (!amount.ledgerTrim.isEmpty && total <= 0))))
                    .accessibilityLabel(proposedMatch.matchTitle)
                    .accessibilityHint(newTransfer ? "Choose a matching deposit" : "Choose a matching deposit or withdrawal")
                    .accessibilityIdentifier("transfers.find")
                    splitLinkButton
                }
            }
        } header: {
            if chosenLeg == nil {
                Text(newTransfer ? "Already recorded the deposit?" : "Transfers").textCase(nil)
            }
        } footer: {
            if chosenLeg != nil {
                if matchRevision != store.data["revision"] {
                    Text("Transactions changed. Choose again.")
                } else {
                    Text(newTransfer ? "Adds only the withdrawal." : "Keeps both entries out of income and spending.")
                }
            } else if newTransfer && !draft["occurrence"].string.isEmpty {
                Text("Unlink the scheduled payment first.")
            } else if changedFields && canMatch {
                Text("Save changes before linking.")
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
        .listRowBackground(Color.budgetCard)
    }

    @ViewBuilder private var templates: some View {
        if entry == nil && !store.data["templates"].array.isEmpty && !transfer {
            Menu {
                    ForEach(store.data["templates"].array) { t in
                        Button(t["name"].string) { loadTemplate = t.id }
                    }
                } label: { BudgetActionLabel(title: "Templates", systemImage: "square.grid.2x2") }
                .confirmationDialog(
                    "Replace this draft with the template?",
                    isPresented: Binding(
                        get: { !loadTemplate.isEmpty },
                        set: {
                            if !$0 { loadTemplate = "" }
                        })
                ) {
                    Button("Use Template") {
                        if let t = store.data["templates"].array.first(where: { $0.id == loadTemplate }) {
                            load(t["entry"])
                            appliedTemplate = true
                        }
                    }
                }
        }
    }

    @ViewBuilder private var transferFields: some View {
        if accounts.count < 2 {
            Button("Add Account", systemImage: "plus.circle") { addingAccount = true }.disabled(!store.online)
        } else {
            LedgerChooser(
                title: "To", selection: $toAccount,
                choices: accounts.filter { $0.id != account.id }.map(\.ledgerOption),
                empty: "Choose", allowEmpty: false, symbol: "arrow.right.circle", badge: toAccount.isEmpty ? "" : otherUnit
            )
            .accessibilityIdentifier("transaction.to")
            if cross {
                LedgerField("Received (\(otherUnit))", $received, hint: moneyText(0, otherUnit), keyboard: .decimalPad)
                amountWarning(received, in: otherUnit)
            }
        }
    }

    private var savedPayee: JSON? {
        let name = draft["payee"].string.ledgerTrim
        return store.data["payees"].array.first { $0["name"].string.caseInsensitiveCompare(name) == .orderedSame }
    }

    private var rememberAlias: PayeeAlias? {
        guard let entry, entry["payee"].string != draft["payee"].string.ledgerTrim else { return nil }
        let original = entry["rawPayee"].string.isEmpty ? entry["payee"].string : entry["rawPayee"].string
        let alias = PayeeAlias(text: original, mode: aliasMode)
        guard !alias.label.isEmpty, alias.key != PayeeAlias(text: draft["payee"].string).key,
            savedPayee?.payeeAliases.contains(where: { $0.key == alias.key }) != true else { return nil }
        return alias
    }

    private var remembered: JSON {
        var payee = savedPayee ?? ["id": .string(newPayeeID), "name": draft["payee"], "aliases": []]
        if let alias = rememberAlias { payee.setAliases(payee.payeeAliases + [alias]) }
        return payee
    }

    private var canAddPayee: Bool {
        store.online && !newTransfer && !matchingExisting && !draft["payee"].string.ledgerTrim.isEmpty &&
            (savedPayee == nil || rememberAlias != nil)
    }

    private var noteField: some View {
        let expanded = editingNote || !draft["note"].string.isEmpty || textSize >= .xxLarge
        let layout = expanded ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout())
        return layout {
            LedgerFieldLabel(title: "Note", symbol: "note.text").accessibilityHidden(true)
            TextField("Note", text: $draft.ledgerString("note"), prompt: Text("Add note").foregroundStyle(Color.accentColor),
                      axis: .vertical)
                .focused($editingNote)
                .multilineTextAlignment(expanded ? .leading : .trailing)
                .lineLimit(expanded ? 2...5 : 1...1)
                .frame(minHeight: 44)
                .accessibilityIdentifier("transaction.note")
        }
        .contentShape(Rectangle())
        .onTapGesture { editingNote = true }
    }

    private var payeeFields: some View {
        let stacked = textSize >= .xxLarge
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            LedgerFieldLabel(title: "Payee", symbol: "person").layoutPriority(1)
            HStack(spacing: 0) {
                TextField(
                    "Payee", text: $draft.ledgerString("payee"),
                    prompt: Text("Required").foregroundColor(Color.budgetMuted), axis: stacked ? .vertical : .horizontal
                )
                .lineLimit(stacked ? 4 : 1)
                .focused($editingPayee)
                .submitLabel(.done)
                .multilineTextAlignment(stacked ? .leading : .trailing)
                .autocorrectionDisabled()
                .frame(minHeight: 44)
                .accessibilityLabel("Payee, required")
                .accessibilityIdentifier("transaction.payee")
                .onChange(of: draft["payee"].string) {
                    addPayee = false
                    showingAllPayees = false
                    aliasMode = "contains"
                }
            }
        }
    }

    @ViewBuilder private var suggestions: some View {
        let names = payeeNames
        if names.count > 3 {
            Button(showingAllPayees ? "Show Fewer" : "Show All Matches (\(names.count))") {
                showingAllPayees.toggle()
            }.accessibilityIdentifier("payee.showMatches")
        }
        ForEach(names.prefix(showingAllPayees ? names.count : 3), id: \.self) { name in
            Button {
                draft["payee"] = .string(name)
                addPayee = false
                editingPayee = false
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    let saved = store.data["payees"].array.contains { $0["name"].string == name }
                    Image(systemName: saved ? "bookmark.fill" : "arrow.up.left")
                        .accessibilityLabel(saved ? "Saved payee" : "From transactions")
                    Text(verbatim: name)
                        .multilineTextAlignment(.leading)
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
                .foregroundStyle(.tint)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("payee.suggestion")
        }
    }

    private var payeeNames: [String] {
        let saved = store.data["payees"].array
        let names = saved.map { $0["name"].string }
        let recent = store.data["transactions"].array.suffix(100).reversed().map { $0["payee"].string }
        var seen = Set<String>()
        let search = draft["payee"].string.ledgerTrim
        let aliasNames = search.isEmpty ? Set<String>() : Set(saved.compactMap { payee -> String? in
            payee["aliases"].array.contains { $0.string.localizedCaseInsensitiveContains(search) }
                ? payee["name"].string : nil
        })
        return (recent + names).filter { name in
            !name.ledgerTrim.isEmpty &&
                (search.isEmpty || name.localizedCaseInsensitiveContains(search) || aliasNames.contains(name))
                && name != search && seen.insert(name.lowercased()).inserted
        }
    }

    private var optionalFields: some View {
        Section {
            if showTags {
                TagField(selection: $draft.ledgerTags(), source: store.tagSource)
            } else {
                Button("Add Tags", systemImage: "tag") {
                    showTags = true
                    choosingTags = true
                }.accessibilityIdentifier("transaction.tagsToggle")
            }
        }
    }

    private var purchase: some View {
        LedgerChooser(
            title: "Original purchase", selection: $refund, choices: refundChoices.map(\.option),
            empty: "Unlinked"
        )
        .onChange(of: refund) { _, key in
            guard let choice = refundChoices.first(where: { $0.option.id == key }) else { return }
            if amount.isEmpty { amount = moneyText(choice.left, currency) }
            if draft["payee"].string.isEmpty { draft["payee"] = choice.row["payee"] }
            draft["categoryId"] = choice.part["categoryId"]
            if draft["categoryId"].isNull { draft.remove("categoryId") }
            parts = []
        }
    }

    @ViewBuilder private var allocationFields: some View {
        if refund.isEmpty && !parts.isEmpty {
            ForEach($parts) { $part in
                let number = (parts.firstIndex { $0.id == part.id } ?? 0) + 1
                Section("Split \(number)") {
                    categoryChooser($part.ledgerString("categoryId"), identifier: "transaction.splitCategory.\(number)")
                    LedgerField("Amount", $part.ledgerString("input"), hint: currency, keyboard: .decimalPad)
                        .accessibilityIdentifier("transaction.splitAmount.\(number)")
                    amountWarning(part["input"].string, in: currency)
                    TagField(selection: $part.ledgerTags(), source: store.tagSource)
                    TextField("Note", text: $part.ledgerString("note"))
                    if total > sum(parts) {
                        Button("Use Remainder") {
                            part["input"] = .string(
                                moneyText(total - sum(parts.filter { $0.id != part.id }), currency))
                        }
                        .accessibilityIdentifier("transaction.remainder.\(number)")
                    }
                    Button("Remove Split", role: .destructive) {
                        let removedID = part.id
                        parts.removeAll { $0.id == removedID }
                        if parts.count == 1 {
                            draft["categoryId"] = parts[0]["categoryId"]
                            parts = []
                        }
                    }
                }
            }
            Section {
                let remaining = total - sum(parts)
                if remaining < 0 {
                    Label("Over by \(store.money(-remaining, currency))", systemImage: "exclamationmark.circle")
                        .foregroundStyle(Color.budgetNegative)
                } else {
                    LabeledContent("Left to split", value: store.money(remaining, currency))
                }
                Button("Add Split", systemImage: "plus.circle") { parts.append(["id": .string(newID())]) }
                    .disabled(parts.count >= 30)
            }
        }
    }

    private func categoryChooser(
        _ binding: Binding<String>, identifier: String = "transaction.category"
    ) -> some View {
        LedgerChooser(
            title: "Category", selection: binding, choices: categoryOptions, empty: "Uncategorized", symbol: "tag",
            create: store.online
                ? { name in
                    let id = newID()
                    categories.append(["id": .string(id), "name": .string(name)])
                    binding.wrappedValue = id
                } : nil)
            .accessibilityIdentifier(identifier)
    }

    @ViewBuilder private var fundingFields: some View {
        let available = accounts.filter { $0["currency"].string == currency && $0.id != account.id }
        if !available.isEmpty || !payments.isEmpty {
            Section {
                if !payments.isEmpty {
                    LabeledContent(account["name"].string, value: store.money(total - sum(payments), currency))
                }
                ForEach($payments) { $leg in
                    LedgerChooser(
                        title: "Also paid from", selection: $leg.ledgerString("accountId"),
                        choices: available.map(\.ledgerOption), empty: "Choose", allowEmpty: false)
                    LedgerField("Contribution", $leg.ledgerString("input"), hint: currency, keyboard: .decimalPad)
                    amountWarning(leg["input"].string, in: currency)
                    Button("Remove Contribution", role: .destructive) {
                        let removedID = leg.id
                        payments.removeAll { $0.id == removedID }
                    }
                }
                Button("Pay from Another Account", systemImage: "creditcard.and.123") {
                    let used = Set(payments.map { $0["accountId"].string })
                    guard let item = available.first(where: { !used.contains($0.id) }) else { return }
                    payments.append(["id": .string(newID()), "accountId": .string(item.id)])
                }.disabled(payments.count >= min(11, available.count))
            } footer: {
                if !payments.isEmpty && sum(payments) >= total {
                    Label(
                        "Leave a positive amount for \(account["name"].string).", systemImage: "exclamationmark.circle"
                    )
                    .foregroundStyle(Color.budgetNegative)
                }
            }
        }
    }

    private var details: some View {
        Section {
            DisclosureGroup(isExpanded: Binding(
                get: { expanded },
                set: { value in
                    expanded = value
                    if entry == nil {
                        UserDefaults.standard.set(value ? "show" : "", forKey: preferenceKey(store, "fields"))
                    }
                })) {
                if locked || transfer {
                    Toggle("Pending", isOn: $draft.ledgerBool("pending"))
                        .disabled(locked && entry?.canPostDetached(in: account) != true)
                }
                if canAddPayee {
                    Toggle(isOn: $addPayee) {
                        Text(rememberAlias == nil ? "Save as New Payee" : "Remember This Payee")
                        Text(rememberAlias == nil ? "Use this name for future transactions." : "Save the bank name as an alias.")
                    }.frame(minHeight: 44)
                    if addPayee, let alias = rememberAlias {
                        Picker("Match", selection: $aliasMode) {
                            Text("Contains").tag(String?.some("contains"))
                            Text("Starts with").tag(String?.some("starts"))
                            Text("Exact match").tag(String?.some("exact"))
                        }
                        PayeeExample(original: alias.label, name: draft["payee"].string)
                    }
                }
                if canSchedule && !hasSchedule { scheduled }
                Toggle("Exclude from the Budget", isOn: $draft.ledgerBool("excluded"))
                LedgerField("Group", $draft.ledgerString("groupId"))
                if !draft["time"].string.isEmpty {
                    Button("Remove time", systemImage: "clock.badge.xmark") { draft.remove("time") }
                }
                LedgerField("Location", $draft.ledgerString("location"))
                LedgerField("Reference", $draft.ledgerString("reference"))
                LedgerField("Link", $draft.ledgerString("url"), hint: "https://", keyboard: .URL)
                LedgerChooser(
                    title: "Original currency", selection: $draft.ledgerString("originalCurrency"),
                    choices: Ledger.currencies)
                if !draft["originalCurrency"].string.isEmpty {
                    LedgerField(
                        "Original amount", $original, hint: draft["originalCurrency"].string, keyboard: .decimalPad)
                    amountWarning(original, in: draft["originalCurrency"].string)
                }
                if store.online && !transfer && refund.isEmpty && (payments.isEmpty || kind != "expense") {
                    LedgerField("Save as template", $template, hint: "Template name")
                }
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text("More Details")
                    if !expanded && !activeDetails.isEmpty {
                        Text(activeDetails).font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                }
            }
        }
    }

    private var activeDetails: String {
        [draft["pending"].bool ? "Pending" : "", draft["excluded"].bool ? "Excluded" : "",
         addPayee && canAddPayee ? "Remember payee" : "", draft["originalCurrency"].string]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var canSchedule: Bool {
        store.online && !matchingExisting && chosenLeg == nil && (payments.isEmpty || kind != "expense")
    }

    private var hasSchedule: Bool { !draft["occurrence"].string.isEmpty || matchError != nil }

    @ViewBuilder private var scheduled: some View {
        if !matches.isEmpty || hasSchedule {
            if let matchError { Text(matchError).foregroundStyle(.secondary) }
            LedgerChooser(
                title: "Scheduled payment", selection: $draft.ledgerString("occurrence"),
                choices: matches.map {
                    LedgerOption(
                        $0["occurrence"].string, $0["bill"].billTitle, dayLabel($0["date"].string))
                },
                empty: "Unlinked")
        }
    }

    private struct Refund {
        let row: JSON, part: JSON, index: Int?, left: Int, option: LedgerOption
    }
    private var refundChoices: [Refund] {
        let rows = store.data["transactions"].array
        let eligible = Set(accounts.filter { $0["currency"].string == currency }.map(\.id))
        var refunds: [String: Int] = [:]
        for r in rows where !r["refundOf"].isNull && r.id != draft.id {
            let key = r["refundOf"].string + ":" + (r["refundSplit"].isNull ? "" : String(r["refundSplit"].int))
            refunds[key, default: 0] += r["amount"].int
        }
        var options = [Refund]()
        for r in rows
        where r.id != draft.id && r.ledgerType == "expense" && r["amount"].int < 0
            && eligible.contains(r["accountId"].string)
        {
            let splits = r["splits"].array
            for (i, part) in (splits.isEmpty ? [r] : splits).enumerated() {
                let key = r.id + ":" + (splits.isEmpty ? "" : String(i))
                let left = abs(part["amount"].int) - refunds[key, default: 0]
                guard left > 0 else { continue }
                let label = [
                    dayLabel(r["date"].string), store.category(part["categoryId"].string)["name"].string,
                    store.money(left, currency),
                ]
                .filter { !$0.isEmpty }.joined(separator: " · ")
                options.append(
                    Refund(
                        row: r, part: part, index: splits.isEmpty ? nil : i, left: left,
                        option: LedgerOption(key, r["payee"].string, label)))
            }
        }
        return options.sorted { $0.row["date"].string > $1.row["date"].string }
    }

    private func load(_ seed: JSON) {
        let preferred = accountID.isEmpty ? preferenceValue(store, "account") : accountID
        let account = accounts.first(where: { $0.id == preferred }) ?? accounts.first ?? .null
        var value: JSON = seed.isNull ? [:] : seed
        if entry == nil {
            value["id"] = .string(newID())
            value["date"] = .string(store.today)
            for key in [
                "refundOf", "refundSplit", "occurrence", "transferId", "transferOrigin", "paymentId", "providerId",
                "source", "edited",
                "review", "ruleId", "ruleFields", "importId", "payeeId", "rawPayee", "dismissed",
            ] { value.remove(key) }
            if value["method"].isNull { value.ledgerSet("method", preferenceValue(store, "payment")) }
        }
        if value["accountId"].isNull { value["accountId"] = .string(account.id) }
        chosenLeg = nil
        kind = seed.isNull ? "expense" : seed.ledgerType
        originalKind = kind
        if let entry, store.canEdit, store.online {
            canMatch = (try? store.evaluate("canLinkTransfer", [store.data, entry["id"]]).bool) == true
        }
        draft = value
        amount = value["amount"].isNull ? "" : moneyText(abs(value["amount"].int), currency)
        let showFields = preferenceValue(store, "fields") == "show"
        expanded = showFields || value["pending"].bool || value["excluded"].bool || !value["originalCurrency"].string.isEmpty
        showTags = showFields || !value["tags"].array.isEmpty
        received = ""
        template = ""
        toAccount = ""
        payments = []
        multiple = false
        categories = []
        addPayee = false
        original =
            value["originalAmount"].isNull
            ? "" : moneyText(value["originalAmount"].int, value["originalCurrency"].string)
        if !value["refundOf"].isNull {
            refund =
                value["refundOf"].string + ":" + (value["refundSplit"].isNull ? "" : String(value["refundSplit"].int))
        } else {
            refund = ""
        }
        parts = value["splits"].array.map { p in
            var result = p
            result["id"] = .string(newID())
            result["input"] = .string(moneyText(abs(p["amount"].int), currency))
            return result
        }
        initialFields = fields
    }

    private func save() async throws {
        if let chosenLeg {
            guard valid else { throw BudgetFailure("Choose a match again.") }
            try await store.link(proposedMatch, to: chosenLeg)
            return
        }
        guard !matchingExisting else { throw BudgetFailure("Choose the other side.") }
        let units = try Ledger.amount(amount, currency: currency)
        if transfer && entry == nil {
            var action: JSON = [
                "kind": "transfer", "from": .string(account.id), "to": .string(toAccount),
                "amount": .int(units), "date": draft["date"],
            ]
            if cross { action["toAmount"] = .int(try Ledger.amount(received, currency: otherUnit)) }
            action.ledgerSet("occurrence", draft["occurrence"].string)
            try await store.save(action)
            return
        }
        let actions = try transactionActions(units: units)
        try await store.save(actions.count == 1 ? actions[0] : .array(actions))
    }

    private func transactionActions(units: Int) throws -> [JSON] {
        var value = draft
        let sign = kind == "expense" || (transfer && draft["amount"].int < 0) ? -1 : 1
        value["amount"] = .int(sign * units)
        value["type"] = .string(kind == "refund" ? "expense" : kind)
        if value["tags"].isNull { value["tags"] = [] }
        for key in ["refundOf", "refundSplit", "originalAmount", "splits"] { value.remove(key) }
        if transfer || !parts.isEmpty || value["categoryId"].isNull { value.remove("categoryId") }
        if !value["originalCurrency"].isNull {
            value["originalAmount"] = .int(try Ledger.amount(original, currency: value["originalCurrency"].string))
        }
        if kind == "refund" && !refund.isEmpty {
            guard let choice = refundChoices.first(where: { $0.option.id == refund }), units <= choice.left else {
                throw BudgetFailure("The refund exceeds the remaining purchase amount. Choose a purchase again.")
            }
            value["refundOf"] = .string(choice.row.id)
            if let index = choice.index { value["refundSplit"] = .int(index) }
        }
        var used = Set([value["categoryId"].string])
        if !parts.isEmpty && !transfer {
            value["splits"] = .array(
                try parts.map { part in
                    used.insert(part["categoryId"].string)
                    let units = try Ledger.amount(part["input"].string, currency: currency)
                    var split: JSON = ["amount": .int(units * sign), "categoryId": part["categoryId"]]
                    split.ledgerSet("note", part["note"].string)
                    if !part["tags"].array.isEmpty { split["tags"] = part["tags"] }
                    return split
                })
        }
        var actions: [JSON] = categories.filter { used.contains($0.id) }.map { ["kind": "category", "value": $0] }
        if addPayee && canAddPayee {
            guard preview.ready(previewQuery) else { throw BudgetFailure("Wait for the preview to finish.") }
            actions.append(["kind": "payee", "value": remembered, "ids": .array(preview.selection.ids.map(JSON.string))])
        }
        if !template.ledgerTrim.isEmpty && refund.isEmpty && !transfer && (payments.isEmpty || kind != "expense") {
            actions.append([
                "kind": "template",
                "value": ["id": .string(newID()), "name": .string(template.ledgerTrim), "entry": value],
            ])
        }
        if kind == "expense" && !payments.isEmpty && entry == nil {
            value.remove("occurrence")
            var legs: [JSON] = [["accountId": .string(account.id), "amount": .int(units - sum(payments))]]
            for leg in payments {
                let amount = try Ledger.amount(leg["input"].string, currency: currency)
                legs.append(["accountId": leg["accountId"], "amount": .int(amount)])
            }
            actions.append(["kind": "fundPayment", "value": value, "payments": .array(legs)])
        } else {
            actions.append(["kind": "transaction", "value": value])
        }
        return actions
    }
}


enum ReceiptSource: String, Identifiable {
    case camera, photo
    var id: String { rawValue }
    @MainActor static var cameraAvailable: Bool { VNDocumentCameraViewController.isSupported }
}

// The image and recognized text stay in the sheet. Only reviewed fields enter the draft.
private struct ReceiptReview: View {
    @Environment(\.dismiss) private var dismiss
    let source: ReceiptSource
    let currency: String
    @State var payee: String
    @State var amount: String
    let apply: (String, String) -> Void
    @State private var photo: PhotosPickerItem?
    @State private var picking = false
    @State private var scanning = false
    @State private var busy = false
    @State private var lines: [String] = []
    @State private var issue: String?
    @State private var started = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Payee", text: $payee)
                    TextField("Amount in \(currency)", text: $amount).keyboardType(.decimalPad)
                } footer: {
                    Text("Check the payee and total before using them. The image stays on this device.")
                }
                if busy { ProgressView("Reading receipt") }
                if let issue { Text(issue).foregroundStyle(Color.budgetNegative) }
                if !lines.isEmpty {
                    Section("Choose a line") {
                        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                            Menu {
                                Button("Use as payee") { payee = line }
                                if let value = ReceiptReader.price(line, currency) {
                                    Button("Use amount \(value)") { amount = value }
                                }
                            } label: { Text(line).foregroundStyle(Color.budgetInk) }
                        }
                    }
                }
                Section {
                    Button("Choose photo", systemImage: "photo") { picking = true }
                    if ReceiptSource.cameraAvailable {
                        Button("Scan receipt", systemImage: "doc.viewfinder") { scanning = true }
                    }
                }.disabled(busy)
            }
            .budgetPanel().navigationTitle("From receipt").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Use details") {
                        apply(payee.ledgerTrim, amount)
                        dismiss()
                    }.disabled(busy || (minorUnits(amount, currency) ?? 0) <= 0 || payee.ledgerTrim.isEmpty)
                }
            }
            .onAppear {
                if !started {
                    started = true
                    scanning = source == .camera
                    picking = source == .photo
                }
            }
            .photosPicker(isPresented: $picking, selection: $photo, matching: .images)
            .task(id: photo) {
                guard let photo else { return }
                busy = true
                let data = try? await photo.loadTransferable(type: Data.self)
                await recognize(data)
            }
            .fullScreenCover(isPresented: $scanning) {
                ReceiptCamera { data in
                    scanning = false
                    if let data { Task { await recognize(data) } }
                }
            }
        }
    }

    private func recognize(_ data: Data?) async {
        busy = true
        issue = nil
        defer { busy = false }
        let results = await ReceiptReader.read(data)
        guard !Task.isCancelled else { return }
        lines = results
        if results.isEmpty {
            issue = "No readable text found. Try another photo or enter the details."
            return
        }
        if payee.isEmpty { payee = results[0] }
        if amount.isEmpty, let line = results.last(where: {
            let name = $0.lowercased()
            return name.hasPrefix("total") || name.hasPrefix("grand total") || name.hasPrefix("amount due")
        }) {
            amount = ReceiptReader.price(line, currency) ?? ""
        }
    }
}

enum ReceiptReader {
    static func price(_ line: String, _ currency: String) -> String? {
        let digits = currencyScale(currency)
        let pattern = digits == 0 ? #"\d+$"# : #"\d+[.,]\d{"# + String(digits) + "}$"
        guard let range = line.range(of: pattern, options: .regularExpression) else { return nil }
        // Do not infer a total from the trailing digits of a grouped number.
        if range.lowerBound > line.startIndex && ",.".contains(line[line.index(before: range.lowerBound)]) { return nil }
        let value = String(line[range]).replacingOccurrences(of: ",", with: ".")
        return minorUnits(value, currency) == nil ? nil : value
    }

    static func read(_ data: Data?) async -> [String] {
        await Task.detached(priority: .userInitiated) { () -> [String] in
            guard let data, let source = CGImageSourceCreateWithData(data as CFData, nil),
                let preview = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 2600
                ] as CFDictionary) else { return [] }
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            do { try VNImageRequestHandler(cgImage: preview).perform([request]) } catch { return [] }
            return request.results?.compactMap { $0.topCandidates(1).first?.string } ?? []
        }.value
    }
}

private struct ReceiptCamera: UIViewControllerRepresentable {
    let finish: (Data?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }
    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let scanner = VNDocumentCameraViewController()
        scanner.delegate = context.coordinator
        return scanner
    }
    func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {}
    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let finish: (Data?) -> Void
        init(finish: @escaping (Data?) -> Void) { self.finish = finish }
        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { finish(nil) }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) { finish(nil) }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            finish(scan.pageCount > 0 ? scan.imageOfPage(at: 0).jpegData(compressionQuality: 0.9) : nil)
        }
    }
}
