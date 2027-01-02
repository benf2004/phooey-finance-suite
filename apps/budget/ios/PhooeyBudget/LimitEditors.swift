import Foundation
import SwiftUI

struct LimitEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @State private var draft: LimitDraft
    @FocusState private var focusedLimit: String?
    @State private var showOptions: Bool
    @State private var recurring: String
    @State private var cadence: PlanCadence
    @State private var rollover: Bool
    @State private var deficit: Bool
    @State private var strategy: String
    @State private var by: String
    @State private var snooze: Bool
    @State private var until: String
    @State private var specific: Bool
    @State private var accounts: Set<String>
    @State private var cover: String
    @State private var priority: Int
    @State private var preview: Preview?
    @State private var issue: String?

    private struct Preview {
        let key: JSON
        let action: JSON
        let rows: [JSON]
        func total(_ field: String) -> Int { rows.reduce(0) { $0 + $1[field].int } }
        func balance(for category: String) -> (line: JSON, owner: JSON)? {
            for row in rows {
                if row["categories"][0].string == category { return (row, .null) }
                if let child = row["limits"].array.first(where: { $0["categoryId"].string == category }) {
                    return (child, row)
                }
            }
            return nil
        }
    }

    init(store: BudgetStore, row: JSON? = nil, category: String = "") {
        let rule = store.result["targets"][row?.planLimitID ?? ""]
        _draft = State(
            initialValue: LimitDraft(
                data: store.data, start: store.planStart, row: row ?? .null, rule: rule, category: category))
        let once = rule["once"].bool || (row != nil && rule.isNull)
        _recurring = State(initialValue: once ? "once" : rule["schedule"].isNull ? "period" : "custom")
        _cadence = State(initialValue: PlanCadence(rule["schedule"], store.planStart))
        _rollover = State(initialValue: rule["rollover"].bool)
        _deficit = State(initialValue: rule["deficit"].bool)
        _strategy = State(initialValue: rule.planText("strategy", or: "fixed"))
        let end = store.result["period"]["end"].string
        _by = State(initialValue: max(rule.planText("by", or: shifted(end, by: -1)), store.planStart))
        _snooze = State(initialValue: !rule["snooze"].isNull)
        _until = State(initialValue: max(rule.planText("snooze", or: end), store.planStart))
        _specific = State(initialValue: !rule["accounts"].isNull)
        _accounts = State(initialValue: Set(rule["accounts"].array.map(\.string)))
        _cover = State(initialValue: rule["coverFrom"].string)
        _priority = State(initialValue: rule["priority"].int)
        _showOptions = State(initialValue: row != nil)
    }

    private var eligible: [JSON] {
        let allowed = store.result["planAccounts"]
        return store.planAccounts.filter { allowed.isNull || allowed.array.contains($0["id"]) }
    }

    private var settings: JSON {
        let once = recurring == "once"
        var value: JSON = [
            "from": .string(draft.start), "once": .bool(once), "rollover": .bool(!once && rollover),
            "deficit": .bool(!once && rollover && deficit), "priority": .int(priority),
            "strategy": .string(recurring == "period" ? strategy : "fixed"),
        ]
        if recurring == "custom" { value["schedule"] = cadence.value() }
        if recurring == "period" && strategy == "balance" { value["by"] = .string(by) }
        if !once && snooze { value["snooze"] = .string(until) }
        if !once && !cover.isEmpty { value["coverFrom"] = .string(cover) }
        if specific { value["accounts"] = .array(eligible.filter { accounts.contains($0.id) }.map { $0["id"] }) }
        return value
    }

    private var key: JSON { [draft.changes, settings, .bool(draft.selection.isNull), store.data["revision"]] }
    private var current: Preview? { preview?.key == key ? preview : nil }

    private func preparePreview() async {
        guard !draft.selection.isNull else { return }
        let request = key
        issue = nil
        preview = nil
        guard !draft.picked.isEmpty else { return }
        let values = draft.shared ? [draft.sharedAmount] : draft.selectedChoices.map { draft.input($0.id) }
        guard !values.contains(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else { return }
        do {
            try await Task.sleep(for: .milliseconds(220))
            guard request == key else { return }
            if draft.applied && (eligible.isEmpty || (specific && settings["accounts"].array.isEmpty)) {
                throw BudgetFailure("Choose an included spending account.")
            }
            let action = try draft.actions(settings: settings, evaluate: store.evaluate)
            let ids = Set(action.array.filter { $0["kind"] == "budget" }.map { $0["value"].id })
            let rows = try store.previewPlan(action)["plan"]["budgets"].array.filter { ids.contains($0.planLimitID) }
            guard rows.count == ids.count else { throw BudgetFailure("Check the selected categories.") }
            preview = Preview(key: request, action: action, rows: rows)
        } catch is CancellationError {} catch { issue = error.localizedDescription }
    }

    var body: some View {
        PlanForm(
            draft.editing ? "Edit Limit" : "New Limit",
            saveLabel: draft.count > 1 ? "Save Limits" : "Save Limit", saveDisabled: current == nil,
            draft: [draft.changes, settings], reviewable: true,
            action: {
                guard let current else { throw BudgetFailure("Check the amounts.") }
                return current.action
            }
        ) {
            Section {
                if draft.editing {
                    TextField(draft.shared ? "Shared limit name" : "Limit name", text: $draft.name)
                        .accessibilityLabel("Limit name")
                    if draft.shared { PlanMoney("Shared limit", $draft.sharedAmount) }
                }
                if draft.picked.isEmpty && !draft.editing {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("What are you budgeting for?").font(.title3.bold())
                        Text("Choose one or more categories. You’ll set the amounts next.")
                            .foregroundStyle(Color.budgetMuted)
                    }.listRowSeparator(.hidden)
                }
                NavigationLink {
                    LimitCategoryPicker(draft: draft) { draft = $0 }
                } label: {
                    if draft.picked.isEmpty {
                        BudgetActionLabel(title: "Choose Categories", systemImage: "checklist")
                            .font(.headline).foregroundStyle(.white)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Color.budgetAction, in: Capsule())
                    } else {
                        Label("Categories", systemImage: "checklist").badge(draft.selectedChoices.count)
                            .frame(minHeight: 44)
                    }
                }
                .navigationLinkIndicatorVisibility(draft.picked.isEmpty ? .hidden : .automatic)
                .accessibilityIdentifier("limit.categories")
                .disabled(draft.selection.isNull)
                if !draft.applied && !draft.picked.isEmpty {
                    LabeledContent("Starts", value: dayLabel(draft.start))
                }
            } footer: {
                if draft.shared {
                    Text(draft.selectedChoices.map(\.name).joined(separator: ", "))
                }
            }
            if !draft.shared && !draft.selectedChoices.isEmpty { amounts }
            if draft.row["override"].bool {
                Text("Saving replaces this period’s temporary \(store.money(draft.row["target"].int)) limit.")
                    .foregroundStyle(Color("SupportingText"))
            }
            if let current { summary(current) }
            if let issue {
                Label(issue, systemImage: "exclamationmark.circle")
                    .foregroundStyle(Color("OverBudget")).accessibilityLabel("Check limits. \(issue)")
            }
            if draft.applied || draft.picked.isEmpty { options }
        }
        .onAppear {
            if draft.selection.isNull {
                do { try draft.load(store) } catch { issue = error.localizedDescription }
            }
        }
        .sensoryFeedback(.selection, trigger: draft.selectedChoices.map(\.id))
        .task(id: key) { await preparePreview() }
        .presentationSizing(.page)
    }

    private var amounts: some View {
        Section {
            ForEach(draft.selectedChoices) { option in amountRow(option) }
        } header: {
            Text("Limits · \(store.currency)")
        } footer: {
            if !draft.absorbed.isEmpty {
                Text("Existing limits become sublimits this period.")
            }
            if draft.reusing {
                Text("Existing schedules and rules still apply.")
            }
        }
    }

    private func amountRow(_ option: LimitDraft.Choice) -> some View {
        let parent = draft.selection["within"][option.id].string
        let depth = option.ancestors.filter { draft.selection["selected"].array.contains(.string($0)) }.count
        let strategyForRow =
            !draft.editing && !draft.selection["existing"][option.id].isNull
            ? draft.selection["existing"][option.id].planText("strategy", or: "fixed") : settings["strategy"].string
        let target = parent.isEmpty && strategyForRow != "fixed"
        let editing = focusedLimit == option.id
        let raw = draft.input(option.id)
        let display = draft.displayInput(option.id, editing: editing)
        let stacked = size >= .xxLarge || draft.input(option.id).count > 9
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            HStack(spacing: 10) {
                if !size.isAccessibilitySize {
                    CategoryIcon(category: option.category, size: parent.isEmpty ? 32 : 26)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(option.name).fontWeight(parent.isEmpty ? .medium : .regular)
                    if let balance = current?.balance(for: option.id) {
                        balanceLabel(balance.line, owner: balance.owner, parent: parent)
                    } else if !parent.isEmpty {
                        Text("Within \(parentName(parent))")
                            .font(.footnote).foregroundStyle(Color("SupportingText"))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            TextField(
                target ? "Target" : "Limit",
                text: Binding(
                    get: { draft.input(option.id) },
                    set: { draft.amounts[option.id] = $0 }
                )
            )
            .focused($focusedLimit, equals: option.id)
            .textFieldStyle(.plain)
            // Never feed a grouping separator into the editable decimal.
            .foregroundStyle(display == raw ? Color.budgetInk : Color.clear)
            .overlay(alignment: stacked ? .leading : .trailing) {
                if display != raw {
                    Text(display).lineLimit(1).minimumScaleFactor(0.75)
                        .accessibilityHidden(true).allowsHitTesting(false)
                }
            }
            .accessibilityValue(display)
            .font(.body.weight(.semibold)).monospacedDigit()
            .keyboardType(.decimalPad).multilineTextAlignment(stacked ? .leading : .trailing)
            .padding(.horizontal, 9)
            .frame(maxWidth: stacked ? .infinity : 120, minHeight: 44)
            .background(Color.accentColor.opacity(0.07), in: RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
            .onTapGesture { focusedLimit = option.id }
            .accessibilityLabel(option.label + (target ? " target balance" : " limit"))
            .accessibilityIdentifier("limit.amount.\(option.id)")
        }
        .padding(.leading, size.isAccessibilitySize ? 0 : CGFloat(depth) * 18)
    }

    private func parentName(_ id: String) -> String {
        draft.choices.first { $0.id == id }?.name ?? store.planName(id)
    }

    private func balanceLabel(_ balance: JSON, owner: JSON, parent: String) -> some View {
        let remaining = balance["remaining"].int
        let carry = balance["carry"].int
        let explanation = store.limitExplanation(balance, limits: owner["limits"].array, owner: owner.planName)
        let status = remaining < 0 ? "\(store.money(-remaining)) over" : "\(store.money(remaining)) left"
        let context = size.isAccessibilitySize && !parent.isEmpty ? " in \(parentName(parent))" : ""
        let rollover = carry == 0 ? "" : " · \(store.money(carry)) rollover"
        return Text((explanation ?? status + context) + rollover)
            .font(.footnote).monospacedDigit()
            .foregroundStyle(remaining < 0 ? Color("OverBudget") : Color("SupportingText"))
    }

    private func summary(_ value: Preview) -> some View {
        Section {
            DisclosureGroup {
                PlanValue("Assigned", value.total("target"))
                if value.total("carry") != 0 { PlanValue("Rollover", value.total("carry")) }
                PlanValue("Spent", value.total("spent"))
            } label: {
                let remaining = value.total("remaining")
                PlanValue(remaining < 0 ? "Over budget" : "Available", abs(remaining))
                    .fontWeight(.semibold)
                    .foregroundStyle(remaining < 0 ? Color("OverBudget") : Color.primary)
            }
        }
    }

    @ViewBuilder private var options: some View {
        Section {
            LabeledContent("Starts", value: dayLabel(draft.start))
            Picker("Repeats", selection: $recurring) {
                Text("Every period").tag("period")
                Text("Only this period").tag("once")
                Text("Custom").tag("custom")
            }.onChange(of: recurring) { if recurring != "period" { strategy = "fixed" } }
            if recurring == "custom" { PlanCadenceFields(schedule: $cadence) }
        } header: {
            Text(draft.reusing ? "Schedule for New Limits" : "Schedule")
        }
        Section {
            DisclosureGroup("More Options", isExpanded: $showOptions) {
                if recurring == "period" {
                    Picker("Limit rule", selection: $strategy) {
                        Text("Fixed amount").tag("fixed")
                        Text("Refill to limit").tag("refill")
                        Text("Target by date").tag("balance")
                    }.onChange(of: strategy) { if strategy != "fixed" { rollover = true } }
                    if strategy == "balance" { datePicker("Deadline", $by) }
                }
                if recurring != "once" {
                    Toggle("Roll over unused limit", isOn: $rollover).disabled(strategy != "fixed")
                    if rollover { Toggle("Carry overspending", isOn: $deficit) }
                }
                Toggle("Use specific accounts", isOn: $specific)
                    .onChange(of: specific) {
                        if specific && accounts.isEmpty { accounts = Set(eligible.map(\.id)) }
                    }
                if specific {
                    ForEach(eligible) { PlanSetChoice(title: $0.planName, id: $0.id, selected: $accounts) }
                }
                if recurring != "once" {
                    Toggle("Pause contributions", isOn: $snooze)
                    if snooze { datePicker("Resume from", $until) }
                    Picker("Cover overspending from", selection: $cover) {
                        Text("None").tag("")
                        ForEach(
                            store.planRows.filter {
                                $0.planLimitID != draft.id && !draft.absorbed.contains($0.planLimitID)
                            }, id: \.planLimitID
                        ) {
                            Text($0.planName).tag($0.planLimitID)
                        }
                    }
                    if !cover.isEmpty { Stepper("Priority \(priority)", value: $priority, in: 0...max(999, priority)) }
                }
            }
        } footer: {
            if strategy != "fixed" && !draft.selection["within"].object.isEmpty {
                Text("Targets apply to parent categories. Sublimits apply per period.")
            }
            if !showOptions {
                if specific { Text("Selected accounts only") }
                if recurring != "once" {
                    if rollover { Text(deficit ? "Rollover includes overspending" : "Unused money rolls over") }
                    if snooze { Text("Paused until \(dayLabel(until))") }
                    if !cover.isEmpty { Text("Overspending covered by another limit") }
                }
            }
        }
    }

    private func datePicker(_ title: String, _ value: Binding<String>) -> some View {
        DatePicker(
            title,
            selection: Binding(
                get: { dayDate(value.wrappedValue) }, set: { value.wrappedValue = isoDay($0) }
            ), in: dayDate(draft.start)..., displayedComponents: .date)
    }
}

struct AmountException: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON
    @FocusState private var editing: Bool
    @State private var enteredAmount: String?
    @State private var permanent = false

    var body: some View {
        let target = store.result["targets"][row.planLimitID]
        let initial = permanent ? target["amount"].int : row["target"].int
        let amount = enteredAmount ?? moneyText(initial, store.currency)
        let field = Binding(get: { amount }, set: { (value: String) in enteredAmount = value })
        PlanForm(
            "Change Limit", draft: [.string(amount), .bool(permanent)],
            action: {
                let value: JSON = .int(try planAmount(amount, store.currency, zero: true))
                if permanent {
                    var change = target
                    change["from"] = .string(store.planStart)
                    change["amount"] = value
                    return ["kind": "target", "value": change]
                }
                return [
                    "kind": "override",
                    "value": [
                        "categoryId": .string(row.planLimitID), "period": .string(store.planStart), "amount": value,
                    ],
                ]
            }
        ) {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text("\(row.planName) limit · \(store.currency)").font(.subheadline).foregroundStyle(Color.budgetMuted)
                    // Keep the text input free of currency symbols and grouping separators.
                    let display = editing ? nil : minorUnits(amount, store.currency)
                    TextField("Amount", text: field)
                        .focused($editing)
                        .keyboardType(.decimalPad)
                        .textFieldStyle(.plain)
                        .foregroundStyle(display == nil ? Color.budgetInk : Color.clear)
                        .overlay(alignment: .leading) {
                            if let display {
                                Text(store.money(display)).lineLimit(1).minimumScaleFactor(0.65)
                                    .accessibilityHidden(true).allowsHitTesting(false)
                            }
                        }
                        .font(.system(.title, design: .rounded, weight: .bold)).monospacedDigit()
                        .frame(minHeight: 44)
                        .overlay(alignment: .bottom) {
                            Rectangle().fill(Color.accentColor.opacity(editing ? 1 : 0.5)).frame(height: 2)
                        }
                        .accessibilityLabel("\(row.planName) limit in \(store.currency)")
                        .accessibilityIdentifier("budget.limitAmount")
                }
                PlanValue("Spent this period", row["spent"].int)
            } footer: {
                if target.isNull || target["once"].bool { Text("Includes scheduled bills.") }
            }
            if !target.isNull && !target["once"].bool {
                Section {
                    Picker("Apply to", selection: $permanent) {
                        Text("This period only").tag(false)
                        Text("This and future periods").tag(true)
                    }.pickerStyle(.inline).labelsHidden()
                } header: {
                    Text("Apply to")
                } footer: {
                    if permanent {
                        Text("Starts \(dayLabel(store.planStart)).")
                    } else {
                        Text("Includes scheduled bills. The regular limit resumes next period.")
                    }
                }
            }
            if !target["limits"].array.isEmpty {
                Section {
                    ForEach(target["limits"].array, id: \.self) { cap in
                        PlanValue(store.planCategoryLabel(cap["categoryId"].string), cap["amount"].int)
                    }
                } header: {
                    Text("Subcategory limits")
                } footer: {
                    Text("Sublimits stay unchanged.")
                }
            }
        }
    }
}

struct MoveLimit: View {
    @Environment(BudgetStore.self) private var store
    @State private var source: String
    @State private var destination: String
    @State private var amount = ""

    init(store: BudgetStore, row: JSON? = nil) {
        let src =
            (row?.freeToMove ?? 0) > 0 ? row?.planLimitID : store.planRows.first { $0.freeToMove > 0 }?.planLimitID
        let preferred = row?.planLimitID != src ? row?.planLimitID : nil
        let fallback =
            store.planRows.first { $0.planLimitID != src && $0["remaining"].int < 0 }
            ?? store.planRows.first { $0.planLimitID != src }
        _source = State(initialValue: src ?? "")
        _destination = State(initialValue: preferred ?? fallback?.planLimitID ?? "")
    }

    private func action() throws -> JSON {
        guard let origin = store.planRows.first(where: { $0.planLimitID == source }), !destination.isEmpty,
            destination != source
        else { throw BudgetFailure("Select two different limits.") }
        let move = try planAmount(amount, store.currency)
        guard move <= origin.freeToMove else {
            throw BudgetFailure("You can move up to \(store.money(origin.freeToMove)).")
        }
        return [
            "kind": "plan",
            "value": [
                "id": .string(newID()), "type": "move", "period": .string(store.planStart), "source": .string(source),
                "destination": .string(destination), "amount": .int(move),
            ],
        ]
    }

    var body: some View {
        PlanForm(
            "Move Limit", saveLabel: "Move", draft: [.string(source), .string(destination), .string(amount)],
            action: action
        ) {
            Section {
                Picker("From", selection: $source) {
                    Text("Choose").tag("")
                    ForEach(store.planRows.filter { $0.freeToMove > 0 }, id: \.planLimitID) {
                        Text("\($0.planName) · \(store.money($0.freeToMove))").tag($0.planLimitID)
                    }
                }
                Picker("To", selection: $destination) {
                    Text("Choose").tag("")
                    ForEach(store.planRows, id: \.planLimitID) { Text($0.planName).tag($0.planLimitID) }
                }
                PlanMoney("Amount", $amount)
            } footer: {
                Text("Only this period changes. Bill reserves and bank balances stay intact.")
            }
            if let from = store.planRows.first(where: { $0.planLimitID == source }),
                let to = store.planRows.first(where: { $0.planLimitID == destination }),
                let n = minorUnits(amount, store.currency), n > 0, n <= from.freeToMove, source != destination
            {
                Section("After this move") {
                    PlanValue(from.planName, from["remaining"].int - n)
                    PlanValue(to.planName, to["remaining"].int + n)
                }
            }
            let moves = store.data["plans"].array.filter {
                $0["type"] == "move" && $0["period"].string == store.planStart
            }
            if !moves.isEmpty {
                Section("Moves this period") {
                    ForEach(moves) { move in
                        let from = store.planName(move["source"].string)
                        let to = store.planName(move["destination"].string)
                        PlanValue("\(from) → \(to)", move["amount"].int)
                        PlanCommand(
                            "Undo Move", "arrow.uturn.backward",
                            ["kind": "removePlanning", "entity": "plans", "id": move["id"]],
                            message: "Undo this move and recalculate both budgets?", close: true)
                    }
                }
            }
        }
    }
}

struct PlanConfiguration: View {
    @Environment(BudgetStore.self) private var store

    var body: some View {
        let selected = store.result["planAccounts"]
        let spendingCount = selected.isNull ? store.planAccounts.count : selected.array.count
        let selection = selected.isNull ? "eligible" : "selected"
        List {
            Section {
                row(
                    .spending, "creditcard",
                    "\(spendingCount) \(selection) · \(store.currency) · From \(dayLabel(store.planStart))")
                row(
                    .calendar, "calendar",
                    "\(dayLabel(store.planStart)) – \(dayLabel(shifted(store.result["period"]["end"].string, by: -1)))")
            } footer: {
                Text("Changes apply to this household.")
            }
        }.budgetPanel().navigationTitle("Budget Settings")
    }

    private func row(_ section: PlanSettingsEditor.SectionKind, _ icon: String, _ detail: String) -> some View {
        NavigationLink {
            PlanSettingsEditor(store: store, section: section)
        } label: {
            Label {
                VStack(alignment: .leading, spacing: 3) {
                    Text(section.rawValue)
                    Text(detail).font(.subheadline).foregroundStyle(.secondary)
                }
            } icon: {
                Image(systemName: icon)
            }
        }.accessibilityIdentifier("plan." + section.id)
    }
}

struct PlanSettingsEditor: View {
    enum SectionKind: String {
        case spending = "Spending Accounts"
        case funding = "Funding Accounts"
        case calendar = "Calendar"
        var title: String {
            switch self {
            case .spending: "Spending"
            case .funding: "Funding"
            case .calendar: "Calendar"
            }
        }
        var id: String { title.lowercased() }
        var saveLabel: String { self == .calendar ? "Save" : "Save " + title }
    }
    @Environment(BudgetStore.self) private var store
    @State private var spending: Set<String>
    @State private var all: Bool
    @State private var cash: Set<String>
    @ScaledMetric private var dayFieldWidth: CGFloat = 52
    @State private var days: String
    let section: SectionKind
    @State private var schedule: PlanCadence
    @State private var removeConflicts = false
    let locked: Bool

    init(store: BudgetStore, section: SectionKind) {
        let d = store.data
        let f = d["funding"][0]
        let a = store.result["planAccounts"]
        _spending = State(initialValue: Set((a.isNull ? store.planAccounts.map { $0["id"] } : a.array).map(\.string)))
        _all = State(initialValue: a.isNull)
        _cash = State(initialValue: Set(f["accounts"].array.map(\.string)))
        _days = State(initialValue: f["days"].isNull ? "30" : String(f["days"].int))
        self.section = section
        locked =
            !d["settings"]["activated"].isNull || !d["settings"]["history"].array.isEmpty
            || d["targets"].array.contains { !$0["inactive"].bool }
            || ["plans", "overrides", "envelopes", "bills"].contains { !d[$0].array.isEmpty }
            || d["categories"].array.contains { !$0["moves"].array.isEmpty }
        var value = PlanCadence(d["settings"]["schedule"], store.planStart)
        if locked { value.date = store.result["currentPeriod"]["end"].string }
        _schedule = State(initialValue: value)
    }

    private func action() throws -> JSON {
        if section == .calendar {
            let preview = try PeriodPreview(store: store, schedule: schedule)
            guard preview.conflicts.isEmpty || removeConflicts else {
                throw BudgetFailure("Review limits between the new start dates.")
            }
            var settings = store.data["settings"]
            settings["schedule"] = schedule.value()
            let change: JSON = ["kind": "settings", "value": settings]
            return .array(preview.conflicts.map(\.removal) + [change])
        }
        let accounts = store.planAccounts.filter { section == .spending || $0.cashAccount }
        let ids = accounts.filter { (section == .spending ? spending : cash).contains($0.id) }.map { $0["id"] }
        guard (section == .spending && all) || !ids.isEmpty else { throw BudgetFailure("Choose at least one account.") }
        if section == .funding {
            guard let days = Int(days), (1...366).contains(days) else { throw BudgetFailure("Enter 1 to 366 days.") }
            return ["kind": "funding", "value": ["id": "household", "accounts": .array(ids), "days": .int(days)]]
        }
        return [
            "kind": "plan",
            "value": [
                "type": "accounts", "id": .string(newID()), "all": .bool(all), "accounts": .array(all ? [] : ids),
                "period": .string(store.planStart),
            ],
        ]
    }

    var body: some View {
        let draft: JSON = [
            .bool(all), .array(spending.sorted().map(JSON.string)), .array(cash.sorted().map(JSON.string)), .string(days),
            schedule.value(), .bool(removeConflicts),
        ]
        let needsAccount = section == .spending && !all && !store.planAccounts.contains { spending.contains($0.id) }
        let needsCash = section == .funding && !store.planAccounts.contains { $0.cashAccount && cash.contains($0.id) }
        let invalidDays = section == .funding && !(1...366).contains(Int(days) ?? 0)
        PlanForm(
            section.title, saveLabel: section.saveLabel, saveDisabled: needsAccount || needsCash || invalidDays,
            draft: draft, pushed: true, reviewable: true, action: action
        ) {
            if section == .spending {
                Section {
                    Picker("Spending accounts", selection: $all) {
                        Text("All eligible").tag(true)
                        Text("Selected").tag(false)
                    }.pickerStyle(.segmented)
                    if !all {
                        ForEach(store.planAccounts) {
                            PlanSetChoice(title: $0.planName, id: $0.id, selected: $spending)
                        }
                    }
                } footer: {
                    if needsAccount { Text("Choose an account or select All eligible.") }
                    Text("Count \(store.currency) spending on these accounts from \(dayLabel(store.planStart)).")
                }
            } else if section == .funding {
                Section {
                    ForEach(store.planAccounts.filter { $0.cashAccount }) {
                        PlanSetChoice(title: $0.planName, id: $0.id, selected: $cash)
                    }
                } footer: {
                    if needsCash { Text("Choose at least one cash account to fund envelopes.") }
                }
                Section {
                    LabeledContent("Reserve bills for") {
                        HStack(spacing: 8) {
                            TextField("Days", text: $days)
                                .keyboardType(.numberPad).multilineTextAlignment(.center)
                                .monospacedDigit().textFieldStyle(.roundedBorder)
                                .frame(width: dayFieldWidth).frame(minHeight: 44)
                                .accessibilityIdentifier("plan.days")
                            Text("days")
                            Stepper("Days to protect", value: Binding(
                                get: { min(366, max(1, Int(days) ?? 1)) },
                                set: { days = String($0) }), in: 1...366)
                                .labelsHidden().fixedSize()
                                .accessibilityValue(days)
                                .accessibilityIdentifier("plan.adjustDays")
                        }
                    }
                } footer: {
                    if invalidDays { Text("Enter a whole number from 1 to 366.") }
                    else { Text("Reserve upcoming payments before funding envelopes.") }
                }
                if let candidate = try? action() { FundingEstimate(candidate: candidate) }
            } else {
                Section {
                    if locked { LabeledContent("Starts", value: dayLabel(schedule.date)) }
                    PlanCadenceFields(schedule: $schedule, showDate: !locked)
                } footer: {
                    if locked { Text("Changes start at the next reset. Earlier periods stay unchanged.") }
                }
                PeriodReview(schedule: schedule, removeConflicts: $removeConflicts).onChange(of: schedule.value()) {
                    removeConflicts = false
                }
            }
        }
    }
}

struct PlanOrder: View {
    @State private var categories: [JSON]
    @Environment(BudgetStore.self) private var store
    private let date: String

    init(store: BudgetStore, date: String? = nil) {
        self.date = date ?? store.planStart
        _categories = State(initialValue: CategoryTree.ordered(store.data["categories"].array))
    }

    // Only siblings can change places. Keep every ID in the save, including archived categories.
    private func move(in parent: String, from source: IndexSet, to destination: Int) {
        let positions = categories.indices.filter { categories[$0].parent(on: date) == parent }
        var reordered = positions.map { categories[$0] }
        reordered.move(fromOffsets: source, toOffset: destination)
        for (index, category) in zip(positions, reordered) { categories[index] = category }
    }

    var body: some View {
        let children = Dictionary(grouping: categories) { $0.parent(on: date) }
        let groups = [""] + categories.map(\.id).filter { children[$0] != nil }
        PlanForm(
            "Category Order", draft: .array(categories), reordering: true,
            action: {
                ["kind": "orderCategories", "ids": .array(categories.map { $0["id"] })]
            }
        ) {
            ForEach(groups, id: \.self) { parent in
                Section(parent.isEmpty ? "Categories" : store.planCategoryLabel(parent, on: date)) {
                    let items = children[parent] ?? []
                    ForEach(items) { category in
                        Label {
                            Text(category.planName)
                        } icon: {
                            CategoryIcon(category: category, size: 30, date: date)
                        }
                        .moveDisabled(items.count < 2)
                    }
                    .onMove { move(in: parent, from: $0, to: $1) }
                }
            }
        }
    }
}

struct BranchLimits: View {
    @Environment(BudgetStore.self) private var store
    let category: String
    let merge: Bool
    let children: [JSON]
    @State private var values: [String: String] = [:]
    @State private var weights: [String: String] = [:]
    @State private var amount: String

    init(store: BudgetStore, category: String, merge: Bool) {
        self.category = category
        self.merge = merge
        children = store.data["categories"].array.filter {
            !$0["archived"].bool && $0.planParent(store.planStart) == category
        }
        let ids = Set(children.map(\.id))
        let sum = store.planRows.filter { ids.contains($0["categories"][0].string) }.reduce(0) { $0 + $1["target"].int }
        _amount = State(initialValue: moneyText(sum, store.currency))
    }

    private var hasNestedLimits: Bool {
        let roots = merge ? Set(children.map(\.id)) : Set([category])
        return store.planRows.contains { row in
            roots.contains(row["categories"][0].string) && !row["limits"].array.isEmpty
        }
    }

    private func action() throws -> JSON {
        let lines: [JSON] = try children.map { c in
            let amount = merge ? 0 : try planAmount(values[c.id] ?? "", store.currency, zero: true)
            guard let weight = Int(weights[c.id] ?? "1"), weight >= 0 else {
                throw BudgetFailure("Enter a whole number for each rollover share.")
            }
            return ["categoryId": c["id"], "amount": .int(amount), "weight": .int(weight)]
        }
        var value: JSON = [
            "type": .string(merge ? "merge" : "split"), "categoryId": .string(category),
            "lines": .array(lines), "period": .string(store.planStart), "id": .string(newID()),
        ]
        if merge { value["amount"] = .int(try planAmount(amount, store.currency, zero: true)) }
        return ["kind": "plan", "value": value]
    }

    var body: some View {
        PlanForm(merge ? "Combine Limits" : "Split Limit", saveDisabled: hasNestedLimits,
                 draft: [.object(values.mapValues(JSON.string)), .object(weights.mapValues(JSON.string)), .string(amount)],
                 action: action) {
            if hasNestedLimits {
                Label(
                    "Remove sublimits before splitting or combining limits.",
                    systemImage: "exclamationmark.triangle")
            } else if merge {
                PlanMoney("Combined limit", $amount)
                ForEach(children) { Text($0.planName) }
            } else {
                ForEach(children) { c in
                    Section(c.planName) {
                        PlanMoney("Limit", $values.planValue(c.id))
                        LabeledContent("Rollover shares") {
                            TextField("Shares", text: $weights.planValue(c.id, "1")).multilineTextAlignment(.trailing)
                                .keyboardType(.numberPad)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("This replaces limits for \(store.planCategoryLabel(category)) and its subcategories from \(dayLabel(store.planStart)).")
                if !merge { Text("Rollover shares divide the prior balance.") }
                Text("Make later changes in another period.")
            }
            .foregroundStyle(.secondary)
        }
    }
}

private struct FundingEstimate: View {
    @Environment(BudgetStore.self) private var store
    let candidate: JSON
    @State private var summary: JSON = .null
    @State private var issue: String?

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 12) {
                if let issue {
                    Label(issue, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                } else if !summary.isNull {
                    LabeledContent("Protected through", value: dayLabel(summary["through"].string))
                        .accessibilityIdentifier("plan.protectedThrough")
                    Divider()
                    if summary["shortfall"].int > 0 {
                        PlanValue("Shortfall", summary["shortfall"].int).foregroundStyle(.red)
                    } else {
                        PlanValue("Available to set aside", summary["available"].int)
                    }
                } else {
                    ProgressView("Estimating available cash…")
                }
            }
            .padding(.vertical, 4)
            .task(id: candidate) {
                issue = nil
                summary = .null
                do {
                    try await Task.sleep(for: .milliseconds(200))
                    let estimate = try store.previewPlan(candidate)["envelope"]
                    guard !estimate.isNull else { throw BudgetFailure("The funding estimate is unavailable.") }
                    summary = estimate
                } catch is CancellationError {} catch { issue = error.localizedDescription }
            }
        }
    }
}

private struct PeriodPreview {
    struct Adjustment {
        let item: JSON
        let target: Bool
        var day: String { item[target ? "from" : "period"].string }
        var removal: JSON {
            if target { return ["kind": "clearTarget", "categoryId": item["categoryId"], "from": item["from"]] }
            return ["kind": "clearOverride", "categoryId": item["categoryId"], "period": item["period"]]
        }
    }

    var periods: [JSON] = []
    var conflicts: [Adjustment] = []
    var kept: [Adjustment] = []

    @MainActor init(store: BudgetStore, schedule: PlanCadence) throws {
        let snapshot: JSON = ["settings": ["schedule": schedule.value()]]
        let next = store.result["currentPeriod"]["end"].string
        var cache: [String: JSON] = [:]
        func period(_ date: String) throws -> JSON {
            if let known = cache[date] { return known }
            let p = try store.evaluate("periodAt", [snapshot, .string(date)])
            cache[date] = p
            return p
        }
        var date = schedule.date
        for _ in 0..<3 {
            let p = try period(date)
            periods.append(p)
            date = p["end"].string
        }
        let targets = store.data["targets"].array.map { Adjustment(item: $0, target: true) }
        let overrides = store.data["overrides"].array.map { Adjustment(item: $0, target: false) }
        for edit in (targets + overrides).sorted(by: { $0.day < $1.day }) where edit.day >= next {
            if try period(edit.day)["start"].string == edit.day { kept.append(edit) } else { conflicts.append(edit) }
        }
    }
}

private struct PeriodReview: View {
    @Environment(BudgetStore.self) private var store
    let schedule: PlanCadence
    @Binding var removeConflicts: Bool

    var body: some View {
        if let preview = try? PeriodPreview(store: store, schedule: schedule) {
            Section("First Three Periods") {
                ForEach(preview.periods, id: \.self) { period in
                    let end = shifted(period["end"].string, by: -1)
                    Text("\(dayLabel(period["start"].string)) – \(dayLabel(end))")
                }
            }
            if !preview.conflicts.isEmpty {
                Section {
                    Label("These limits fall between the new start dates.", systemImage: "exclamationmark.triangle")
                    adjustments(preview.conflicts)
                    Toggle("Remove these changes on save", isOn: $removeConflicts)
                } header: {
                    Text("Review Changes")
                }
            }
            if !preview.kept.isEmpty {
                Section {
                    DisclosureGroup("Future limits that keep their dates") { adjustments(preview.kept) }
                }
            }
        } else {
            Text("Choose a valid start date and interval.").foregroundStyle(.secondary)
        }
    }

    private func adjustments(_ changes: [PeriodPreview.Adjustment]) -> some View {
        ForEach(changes.indices, id: \.self) { index in
            let edit = changes[index]
            LabeledContent {
                Text(store.money(edit.item["amount"].int)).monospacedDigit()
            } label: {
                Text(store.planName(edit.item["categoryId"].string))
                Text("\(dayLabel(edit.day)) · \(edit.target ? "Target" : "Exception")")
            }
        }
    }
}
