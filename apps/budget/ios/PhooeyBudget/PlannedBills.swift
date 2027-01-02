import Foundation
import SwiftUI

struct PlannedBills: View {
    @Environment(BudgetStore.self) private var store
    @State private var editing: JSON?

    private var bills: [JSON] {
        let paid = Set(store.data["transactions"].array.filter { !$0["pending"].bool }.map { $0["occurrence"].string })
        return store.data["bills"].array.map { raw in
            var item = raw
            let dates = store.result["nextOccur"][raw.id].array
            let next = dates.first { date in
                let day = date["date"].string
                return (day >= store.today || raw["repeat"].isNull) && !paid.contains(raw.id + ":" + day)
            }
            item["next"] = next?["date"] ?? .null
            item["projected"] = next?["amount"] ?? raw["amount"]
            return item
        }.sorted { $0.planText("next", or: "9999") < $1.planText("next", or: "9999") }
    }

    private func status(_ row: JSON) -> String {
        if row["paused"].bool { return "Paused" }
        if !row["next"].isNull { return "Due \(dayLabel(row["next"].string))" }
        if !row["ends"].isNull { return "Ended" }
        if row["repeat"].isNull { return dayLabel(row["due"].string) }
        return "View schedule"
    }

    var body: some View {
        List {
            Section {
                ForEach(bills) { bill in
                    let account = store.account(bill["accountId"].string)
                    NavigationLink {
                        BillDetails(id: bill.id)
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            PlanValue(bill.billTitle, bill["projected"].int, account["currency"].string)
                            if bill.billTitle != bill.planName {
                                Text(bill.planName).font(.subheadline).foregroundStyle(.secondary)
                            }
                            Text("\(account.planName) · \(status(bill))\(bill["variableAmount"].bool ? " · Amount varies" : "")\(bill["autoPost"].bool ? " · Automatic" : "")")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
                if store.canEdit {
                    Button("Add Scheduled Item", systemImage: "plus.circle") { editing = .object([:]) }
                        .disabled(!store.planWritable || !store.data["accounts"].array.contains(where: { !$0.valuedAccount && !$0["archived"].bool }))
                }
            } footer: {
                if !store.data["accounts"].array.contains(where: { !$0.valuedAccount && !$0["archived"].bool }) {
                    Text("Add an account before scheduling a payment.")
                } else {
                    Text("Automatic posting only records transactions. Pay bills separately.")
                }
            }
            if store.canEdit && !store.result["suggestions"].array.isEmpty {
                Section("Possible recurring payments") {
                    ForEach(store.result["suggestions"].array, id: \.self) { bill in
                        Button {
                            editing = bill
                        } label: {
                            let account = store.account(bill["accountId"].string)
                            VStack(alignment: .leading, spacing: 5) {
                                PlanValue(bill.billTitle, bill["amount"].int, account["currency"].string)
                                let cadence = PlanCadence(bill["repeat"], bill["due"].string)
                                Text("\(cadence.label)\(bill["variableAmount"].bool ? " · Amount varies" : "") · \(account.planName) · Due \(dayLabel(bill["due"].string))")
                                    .font(.subheadline).foregroundStyle(.secondary)
                            }
                        }.disabled(!store.planWritable)
                    }
                }
            }
        }.budgetPanel().navigationTitle("Scheduled")
            .sheet(item: $editing) { BillEditor(store: store, bill: $0) }
    }
}

struct BillEditor: View {
    @Environment(BudgetStore.self) private var store
    let original: JSON
    @State private var account: String
    @State private var destination: String
    @State private var name: String
    @State private var title: String
    @State private var category: String
    @State private var type: String
    @State private var amount: String
    @State private var mode: String
    @State private var from: String
    @State private var due: String
    @State private var variable: Bool
    @State private var repeated: Bool
    @State private var cadence: PlanCadence
    @State private var reminder: Bool
    @State private var days: Int
    @State private var automatic: Bool
    @State private var endDate: String

    init(store: BudgetStore, bill: JSON) {
        original = bill
        let first = store.data["accounts"].array.first { !$0.valuedAccount && !$0["archived"].bool }
        let account = bill.planText("accountId", or: first?.id ?? "")
        let currency = store.account(account)["currency"].string
        let day = bill.planText("due", or: store.today)
        _account = State(initialValue: account)
        _destination = State(initialValue: bill["toAccountId"].string)
        _name = State(initialValue: bill.planName)
        _title = State(initialValue: bill["title"].string)
        _category = State(initialValue: bill["categoryId"].string)
        _type = State(
            initialValue: !bill["toAccountId"].isNull ? "transfer" : bill["amount"].int > 0 ? "income" : "expense")
        _amount = State(initialValue: bill["amount"].isNull ? "" : moneyText(abs(bill["amount"].int), currency))
        _mode = State(initialValue: bill.planText("mode", or: "scheduled"))
        _from = State(initialValue: bill.planText("from", or: store.today))
        _due = State(initialValue: day)
        _variable = State(initialValue: bill["variableAmount"].bool)
        _repeated = State(initialValue: !bill["repeat"].isNull)
        _cadence = State(initialValue: PlanCadence(bill["repeat"], day))
        _reminder = State(initialValue: !bill["reminderDays"].isNull)
        _days = State(initialValue: bill["reminderDays"].int)
        _automatic = State(initialValue: bill["autoPost"].bool)
        _endDate = State(initialValue: bill["ends"].string)
    }
    private var currency: String { store.account(account)["currency"].string }
    private var varies: Bool { repeated && type != "transfer" && variable }
    private var canPlan: Bool { type == "expense" && store.account(account).budgetAccount && currency == store.currency }

    private func action() throws -> JSON {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw BudgetFailure(type == "transfer" ? "Enter a transfer name." : "Enter a payee.")
        }
        guard !account.isEmpty else { throw BudgetFailure("Choose an account.") }
        if type == "transfer" && (destination.isEmpty || account == destination) {
            throw BudgetFailure("Choose another destination account.")
        }
        if repeated && !endDate.isEmpty && endDate <= due { throw BudgetFailure("Set the end date after the first payment.") }
        var value = original
        value["id"] = .string(original.id.isEmpty ? newID() : original.id)
        value["name"] = .string(name.trimmingCharacters(in: .whitespacesAndNewlines))
        value.planSet("title", title.trimmingCharacters(in: .whitespacesAndNewlines))
        value["amount"] = .int((type == "income" ? 1 : -1) * (try planAmount(amount, currency)))
        value["accountId"] = .string(account)
        value.planSet("toAccountId", type == "transfer" ? destination : nil)
        value.planSet("categoryId", type == "expense" ? category : nil)
        value["mode"] = .string(canPlan ? mode : "scheduled")
        value["due"] = .string(due)
        value["from"] = .string(canPlan && mode == "spread" ? from : due)
        if repeated { value["repeat"] = cadence.value(due) } else { value.remove("repeat") }
        value.planSet("ends", repeated && !endDate.isEmpty ? endDate : nil)
        if varies { value["variableAmount"] = .bool(true) } else { value.remove("variableAmount") }
        value["autoPost"] = .bool(automatic)
        value.planSet("autoStart", automatic ? original.planText("autoStart", or: store.today) : nil)
        if reminder { value["reminderDays"] = .int(days) } else { value.remove("reminderDays") }
        return ["kind": "bill", "value": value]
    }

    var body: some View {
        let draft: JSON = [
            .strings(account, destination, name, title, category, type, amount, mode, from, due, endDate),
            .bool(repeated), .bool(variable), cadence.value(), .bool(reminder), .int(days), .bool(automatic),
        ]
        PlanForm(original.id.isEmpty ? "New Scheduled Item" : "Edit Schedule", draft: draft, action: action) {
            Section {
                let label = type == "transfer" ? "Transfer name" : "Payee"
                LabeledContent(label) {
                    TextField(label, text: $name).multilineTextAlignment(.trailing)
                }
                LabeledContent("Title") {
                    TextField("Optional", text: $title).multilineTextAlignment(.trailing)
                        .accessibilityLabel("Title (optional)")
                }
                Picker("Type", selection: $type) {
                    Text("Expense").tag("expense")
                    Text("Income").tag("income")
                    Text("Transfer").tag("transfer")
                }
                PlanMoney(varies ? "Estimated amount" : "Amount", $amount, currency)
                Picker("Account", selection: $account) {
                    ForEach(store.data["accounts"].array.filter { !$0.valuedAccount && !$0["archived"].bool || $0.id == account }) {
                        Text("\($0.planName) · \($0["currency"].string)").tag($0.id)
                    }
                }.onChange(of: account) { _, _ in destination = "" }
                if type == "transfer" {
                    Picker("To", selection: $destination) {
                        Text("Choose").tag("")
                        ForEach(
                            store.data["accounts"].array.filter {
                                $0.id != account && !$0.valuedAccount && $0["currency"].string == currency && !$0["archived"].bool
                            }
                        ) {
                            Text($0.planName).tag($0.id)
                        }
                    }
                }
                if type == "expense" {
                    Picker("Category", selection: $category) {
                        Text("None").tag("")
                        ForEach(store.data["categories"].array.filter { !$0["archived"].bool }) {
                            Text(store.planCategoryLabel($0.id)).tag($0.id)
                        }
                    }
                }
            }
            Section {
                PlanDate("Due", $due)
                Toggle("Repeats", isOn: $repeated)
                if repeated {
                    if type != "transfer" {
                        Toggle("Amount varies", isOn: $variable)
                        if varies {
                            Text("Budget matches imports from this payee on this account within \(store.result["variablePercent"].int)% of the estimate and 3 days of the due date. The ledger keeps the actual amount.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    PlanCadenceFields(schedule: $cadence, showDate: false)
                    OptionalDay(title: "Stop before", value: $endDate, fallback: shifted(due, by: 366))
                }
                Toggle("Remind Household", isOn: $reminder)
                if reminder {
                    Stepper(days == 0 ? "On due date" : days == 1 ? "1 day before" : "\(days) days before",
                        value: $days, in: 0...365)
                }
                Toggle("Post automatically", isOn: $automatic)
            } footer: {
                if reminder { Text("Each member can choose how to get reminders in Settings → Reminders.") }
                if automatic { Text("Budget records the entry without sending money.") }
            }
            if canPlan {
                Section("Budget") {
                    Picker("Reserve", selection: $mode) {
                        Text("Schedule only").tag("scheduled")
                        Text("Full amount when due").tag("due")
                        Text("Spread across periods").tag("spread")
                    }
                    if mode == "spread" { PlanDate("Start reserving", $from) }
                }
            }
        }
    }
}

private struct BillDetails: View {
    @Environment(BudgetStore.self) private var store
    let id: String
    @State private var editing = false
    @State private var selected: PaymentChoice?
    private var item: JSON? { store.data["bills"].array.first { $0.id == id } }

    private func togglePause(_ bill: JSON) -> JSON {
        var updated = bill
        let paused = bill["paused"].bool
        updated["paused"] = .bool(!paused)
        updated.planSet("pausedFrom", paused ? nil : store.today)
        if paused && !bill["pausedFrom"].isNull && bill["pausedFrom"].string < store.today {
            updated["pauses"] = .array(
                bill["pauses"].array + [["start": bill["pausedFrom"], "end": .string(store.today)]])
        }
        return ["kind": "bill", "value": updated]
    }

    private func dates(_ bill: JSON, _ matches: [String: JSON]) -> [String] {
        var all = Set(store.result["nextOccur"][id].array.map { $0["date"].string })
        all.formUnion(matches.keys)
        all.formUnion(bill["skipped"].array.map(\.string))
        all.formUnion(bill["reverted"].array.map(\.string))
        if bill["repeat"].isNull { all.insert(bill["due"].string) }
        return all.sorted()
    }

    var body: some View {
        let matches = Dictionary(
            store.data["transactions"].array.compactMap { tx -> (String, JSON)? in
                let stamp = tx["occurrence"].string
                return stamp.hasPrefix(id + ":") ? (String(stamp.suffix(10)), tx) : nil
            }, uniquingKeysWith: { first, _ in first })
        List {
            if let bill = item {
                let account = store.account(bill["accountId"].string)
                Section {
                    PlanValue(account.planName, bill["amount"].int, account["currency"].string)
                    if !bill["toAccountId"].isNull {
                        LabeledContent("To", value: store.account(bill["toAccountId"].string).planName)
                    }
                    if bill.billTitle != bill.planName {
                        LabeledContent(bill["toAccountId"].isNull ? "Payee" : "Transfer name", value: bill.planName)
                    }
                    LabeledContent("First due", value: dayLabel(bill["due"].string))
                    LabeledContent("Posting", value: bill["autoPost"].bool ? "Automatic" : "Manual")
                }
                if store.canEdit {
                    Section {
                        Button("Edit Schedule", systemImage: "pencil") { editing = true }
                        let paused = bill["paused"].bool
                        PlanCommand(
                            paused ? "Resume Schedule" : "Pause Schedule", paused ? "play" : "pause", togglePause(bill),
                            message: "Past entries remain. Missed payments won’t post on resume.")
                        PlanCommand(
                            "Delete Schedule", "trash", ["kind": "delete", "entity": "bill", "id": bill["id"]],
                            message:
                                "Delete \(bill.billTitle) and recalculate limits? Recorded transactions remain.",
                            destructive: true, close: true)
                    }.disabled(!store.planWritable)
                }
                Section("Payments") {
                    ForEach(dates(bill, matches), id: \.self) { day in
                        payment(bill, day: day, match: matches[day], currency: account["currency"].string)
                    }
                }
            }
        }
        .budgetPanel().navigationTitle(item?.billTitle ?? "Schedule")
        .sheet(isPresented: $editing) { if let item { BillEditor(store: store, bill: item) } }
        .sheet(item: $selected) { choice in
            if let item {
                OccurrenceEditor(
                    bill: item, choice: choice, currency: store.account(item["accountId"].string)["currency"].string)
            }
        }
    }

    @ViewBuilder private func payment(_ bill: JSON, day: String, match: JSON?, currency: String) -> some View {
        let value =
            bill["changed"].array.first { $0["date"].string == day } ?? bill["versions"].array.filter {
                $0["from"].string <= day
            }.max { $0["from"].string < $1["from"].string } ?? bill
        let amount = match?["amount"].int ?? value["amount"].int
        let skipped = bill["skipped"].array.contains(.string(day))
        let reversed = bill["reverted"].array.contains(.string(day))
        DisclosureGroup {
            if let match {
                TransactionLink(entry: match) { Text("View Transaction") }
                if store.canEdit {
                    PlanCommand(
                        "Reverse Match", "arrow.uturn.backward",
                        ["kind": "revertOccurrence", "billId": bill["id"], "date": .string(day)],
                        message:
                            "This deletes an unedited automatic entry or unlinks the payment. Automatic posting stays off for this date.",
                        destructive: true)
                }
            } else if store.canEdit {
                if skipped || reversed {
                    PlanCommand("Restore Payment", "arrow.uturn.backward", restored(bill, day))
                } else if !bill["paused"].bool {
                    Button("Record or Match", systemImage: "checkmark.circle") {
                        selected = PaymentChoice(day: day, amount: amount, record: true)
                    }
                    Button("Change Amount", systemImage: "pencil") {
                        selected = PaymentChoice(day: day, amount: amount, record: false)
                    }
                    PlanCommand(
                        "Skip Payment", "forward.end", skippedPayment(bill, day),
                        message: "Skip \(dayLabel(day)) for \(bill.billTitle)?")
                }
            }
        } label: {
            VStack(alignment: .leading) {
                PlanValue(dayLabel(day), amount, currency)
                let status =
                    match != nil
                    ? (match?["pending"].bool == true ? "Pending" : "Posted")
                    : skipped ? "Skipped" : reversed ? "Reversed" : "Expected"
                Text(status).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private func restored(_ bill: JSON, _ date: String) -> JSON {
        var value = bill
        for key in ["skipped", "reverted"] { value[key] = .array(value[key].array.filter { $0.string != date }) }
        return ["kind": "bill", "value": value]
    }
    private func skippedPayment(_ bill: JSON, _ date: String) -> JSON {
        var value = bill
        value["skipped"] = .array(bill["skipped"].array + [.string(date)])
        return ["kind": "bill", "value": value]
    }
}

private struct PaymentChoice: Identifiable {
    var id: String { day }
    let day: String
    let amount: Int
    let record: Bool
}

private struct OccurrenceEditor: View {
    @Environment(BudgetStore.self) private var store
    let bill: JSON
    let choice: PaymentChoice
    let currency: String
    @State private var future = false
    @State private var existing = ""
    @State private var date: String
    @State private var amount: String

    init(bill: JSON, choice: PaymentChoice, currency: String) {
        self.bill = bill
        self.choice = choice
        self.currency = currency
        _date = State(initialValue: choice.day)
        _amount = State(initialValue: moneyText(abs(choice.amount), currency))
    }

    private var compatible: [JSON] {
        let tolerance = bill["variableAmount"].bool
            ? (try? store.evaluate("amountTolerance", [.int(choice.amount)]).int) ?? 0 : 0
        return store.data["transactions"].array.filter {
            $0["accountId"] == bill["accountId"] && $0["occurrence"].isNull && $0["type"] != "transfer"
                && abs($0["amount"].int - choice.amount) <= tolerance && !$0["pending"].bool
        }.sorted { $0["date"].string > $1["date"].string }
    }

    private func action() throws -> JSON {
        let n = try planAmount(amount, currency)
        let value = JSON.int(choice.amount > 0 ? n : -n)
        let day = choice.day
        if !choice.record {
            var update = bill
            var changed = bill["changed"].array.filter { $0["date"].string != day }
            if future {
                let versions = bill["versions"].array.filter { $0["from"].string < day }
                update["versions"] = .array(versions + [["from": .string(day), "amount": value]])
            } else {
                changed.append(["date": .string(day), "amount": value])
            }
            update["changed"] = .array(changed)
            return ["kind": "bill", "value": update]
        }
        let key = JSON.string(bill.id + ":" + day)
        if !existing.isEmpty {
            guard var record = compatible.first(where: { $0.id == existing }) else {
                throw BudgetFailure("Select a current matching purchase.")
            }
            record["occurrence"] = key
            return ["kind": "transaction", "value": record]
        }
        if !bill["toAccountId"].isNull {
            return [
                "kind": "transfer", "from": bill["accountId"], "to": bill["toAccountId"], "date": .string(date),
                "amount": .int(n), "occurrence": key,
            ]
        }
        var record: JSON = [
            "id": .string(newID()), "payee": bill["name"], "accountId": bill["accountId"], "amount": value,
            "type": .string(choice.amount > 0 ? "income" : "expense"), "date": .string(date), "occurrence": key,
        ]
        if !bill["categoryId"].isNull { record["categoryId"] = bill["categoryId"] }
        return ["kind": "transaction", "value": record]
    }

    var body: some View {
        PlanForm(choice.record ? "Record Payment" : "Change Amount",
                 draft: .strings(existing, date, amount), action: action) {
            LabeledContent(bill.billTitle, value: dayLabel(choice.day))
            if choice.record && bill["toAccountId"].isNull && !compatible.isEmpty {
                Picker("Match", selection: $existing) {
                    Text("New transaction").tag("")
                    ForEach(compatible) { entry in
                        Text("\(entry["payee"].string) · \(store.money(entry["amount"].int, currency)) · \(dayLabel(entry["date"].string))").tag(entry.id)
                    }
                }
            }
            if existing.isEmpty {
                PlanMoney("Amount", $amount, currency)
                if choice.record { PlanDate("Posting date", $date) }
                if !choice.record && !bill["repeat"].isNull { Toggle("This and future payments", isOn: $future) }
            }
        }
    }
}
