import Foundation
import SwiftUI

extension Binding where Value == [String: String] {
    func planValue(_ key: String, _ fallback: String = "") -> Binding<String> {
        Binding<String>(get: { wrappedValue[key] ?? fallback }, set: { wrappedValue[key] = $0 })
    }
}

extension BudgetStore {
    var planRows: [JSON] { result["plan"]["budgets"].array }
    var planStart: String { result["period"]["start"].string }
    var planWritable: Bool { canEdit && online && !busy }

    var planAccounts: [JSON] {
        data["accounts"].array.filter {
            !$0["archived"].bool && $0.budgetAccount && !$0["excluded"].bool && $0["currency"].string == currency
        }
    }

    func planCategoryLabel(_ id: String, on date: String? = nil) -> String {
        var path: [String] = []
        var key = id
        while !key.isEmpty && path.count < 3 {
            let c = category(key)
            if c.id.isEmpty { break }
            path.insert(c["name"].string, at: 0)
            key = c.planParent(date ?? planStart)
        }
        return path.isEmpty ? "Uncategorized" : path.joined(separator: " › ")
    }

    func limitExplanation(_ line: JSON, limits: [JSON], owner: String?) -> String? {
        let left = line["remaining"].int
        guard !line["amount"].isNull, left < line["amount"].int + line["carry"].int - line["spent"].int else { return nil }
        // A nested limit may itself be capped by a higher ancestor.
        var name = owner
        var id = line["categoryId"].string
        var seen = Set<String>()
        while !id.isEmpty, seen.insert(id).inserted {
            id = category(id).planParent(planStart)
            if let parent = limits.first(where: { $0["categoryId"].string == id }),
               parent["amount"].int + parent["carry"].int - parent["spent"].int <= left {
                name = parent.planName
                break
            }
        }
        guard let name, !name.isEmpty else { return nil }
        return left > 0 ? "Limited to \(money(left)) by \(name)" : "\(name) has no funds left"
    }

    func planName(_ id: String) -> String {
        let group = data["budgets"].array + data["envelopes"].array
        return group.first { $0.id == id }?["name"].string ?? planCategoryLabel(id)
    }

    func previewPlan(_ action: JSON) throws -> JSON {
        try evaluate("preview", [data, action, .string(day), .string(today)])["result"]
    }
}

extension JSON {
    func planParent(_ day: String) -> String {
        if self["moves"].array.isEmpty { return self["parentId"].string }
        return self["moves"].array.last { $0["from"].string <= day }?["parentId"].string ?? ""
    }
    var planLimitID: String { self["budgetId"].string }
    var freeToMove: Int { max(0, self["remaining"].int - self["reserved"].int) }
    var planName: String { self["name"].string }
    var billTitle: String { planText("title", or: planName) }
    func planText(_ key: String, or fallback: String) -> String {
        self[key].string.isEmpty ? fallback : self[key].string
    }
    mutating func planSet(_ key: String, _ value: String?) {
        if let value, !value.isEmpty { self[key] = .string(value) } else { remove(key) }
    }
}

func planAmount(_ text: String, _ currency: String, zero: Bool = false) throws -> Int {
    guard let n = minorUnits(text, currency), n <= 1_000_000_000_000, zero ? n >= 0 : n > 0 else {
        throw BudgetFailure(
            zero
                ? "Enter zero or more in \(currency)."
                : "Enter a positive amount in \(currency).")
    }
    return n
}

/// Opening the calendar doesn't assign a date. Only a selection or Clear changes the draft.
struct OptionalDay: View {
    let title: String
    @Binding var value: String
    let fallback: String
    @State private var expanded = false

    var body: some View {
        HStack(spacing: 16) {
            Button {
                expanded.toggle()
            } label: {
                LabeledContent(title) {
                    Text(value.isEmpty ? "Add Date" : dayLabel(value))
                        .foregroundStyle(Color.accentColor)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
            if !value.isEmpty {
                Button {
                    value = ""
                    expanded = false
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear \(title)")
            }
        }
        if expanded {
            DatePicker(title, selection: Binding(
                get: { dayDate(value.isEmpty ? fallback : value) },
                set: {
                    value = isoDay($0)
                    expanded = false
                }), displayedComponents: .date).datePickerStyle(.graphical)
            if value.isEmpty {
                Button("Use \(dayLabel(fallback))") {
                    value = fallback
                    expanded = false
                }
            }
        }
    }
}

struct PlanDate: View {
    let title: String
    @Binding var day: String
    init(_ title: String, _ day: Binding<String>) {
        self.title = title
        self._day = day
    }
    var body: some View {
        DatePicker(
            title,
            selection: Binding(
                get: { dayDate(day) },
                set: { day = isoDay($0) }
            ), displayedComponents: .date)
    }
}

struct PlanMoney: View {
    @Environment(BudgetStore.self) private var store
    let title: String
    @Binding var value: String
    let currency: String?

    init(_ title: String, _ value: Binding<String>, _ currency: String? = nil) {
        self.title = title
        self._value = value
        self.currency = currency
    }

    var body: some View {
        LabeledContent(title) {
            TextField(currency ?? store.currency, text: $value)
                .keyboardType(.decimalPad).monospacedDigit().multilineTextAlignment(.trailing)
                .accessibilityLabel(title)
        }
    }
}

struct PlanCadence {
    var date: String
    var unit: String
    var interval: Int

    init(_ base: JSON, _ date: String) {
        self.date = base.planText("anchor", or: date)
        self.unit = base.planText("unit", or: "month")
        self.interval = max(base["interval"].int, 1)
    }

    var label: String {
        if unit == "twice-monthly" { return "Twice a month" }
        if interval > 1 { return "Every \(interval) \(unit)s" }
        return unit == "day" ? "Daily" : unit.capitalized + "ly"
    }

    func value(_ anchor: String? = nil) -> JSON {
        ["anchor": .string(anchor ?? date), "unit": .string(unit), "interval": .int(interval)]
    }
}

struct PlanCadenceFields: View {
    @Environment(\.dynamicTypeSize) private var size
    @Binding var schedule: PlanCadence
    var showDate = true
    var body: some View {
        if showDate { PlanDate("First date", $schedule.date) }
        let plural = schedule.interval != 1
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
        layout {
            HStack(spacing: 4) {
                Text("Every \(schedule.interval)").monospacedDigit()
                Picker("Frequency", selection: $schedule.unit) {
                    Text(plural ? "days" : "day").tag("day")
                    Text(plural ? "weeks" : "week").tag("week")
                    Text(plural ? "half-months" : "half-month").tag("twice-monthly")
                    Text(plural ? "months" : "month").tag("month")
                    Text(plural ? "years" : "year").tag("year")
                }.labelsHidden().pickerStyle(.menu).accessibilityIdentifier("plan.cadenceUnit")
            }
            if !size.isAccessibilitySize { Spacer(minLength: 0) }
            Stepper("Interval", value: $schedule.interval, in: 1...366)
                .labelsHidden().fixedSize().accessibilityValue(String(schedule.interval))
                .accessibilityIdentifier("plan.cadenceInterval")
        }
    }
}

/// Keeps a draft bound to the household and revision where editing began.
struct PlanForm<Fields: View>: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?
    @State private var saving = false
    @State private var original: String?
    @State private var snapshot: DraftSnapshot?
    @State private var baseline: JSON?
    let draft: JSON?
    let pushed: Bool
    let reviewable: Bool
    let reordering: Bool
    private var modified: Bool { baseline != nil && draft != baseline }
    let title: String
    let saveLabel: String
    let saveDisabled: Bool
    let action: () throws -> JSON
    let fields: Fields

    init(
        _ title: String, saveLabel: String = "Save", saveDisabled: Bool = false, draft: JSON? = nil,
        pushed: Bool = false, reviewable: Bool = false, reordering: Bool = false,
        action: @escaping () throws -> JSON, @ViewBuilder fields: () -> Fields
    ) {
        self.title = title
        self.draft = draft
        self.pushed = pushed
        self.reviewable = reviewable
        self.reordering = reordering
        self.saveLabel = saveLabel
        self.saveDisabled = saveDisabled
        self.action = action
        self.fields = fields()
    }

    private func capture() -> DraftSnapshot {
        let dependencies: JSON = [
            .string(store.planStart), store.data["settings"], store.data["accounts"], store.data["categories"],
            store.data["budgets"], store.data["plans"], store.data["targets"], store.data["overrides"],
            store.data["bills"], store.data["funding"], store.data["envelopes"], store.data["allocations"],
        ]
        let totals = store.result["planned"].isNull ? store.result : store.result["planned"]
        let summary = "\(dayLabel(store.planStart)) · \(store.money(totals["spent"].int)) spent · \(store.money(totals["remaining"].int)) left"
        return DraftSnapshot(scope: store.scope, revision: store.data["revision"],
                             dependencies: dependencies, summary: summary)
    }

    private var context: String {
        "\(store.household.id)|\(store.session["userId"].string)|\(store.data["revision"].int)|\(store.planStart)"
    }

    var body: some View {
        Group { if pushed { form.navigationBarBackButtonHidden() } else { NavigationStack { form } } }
            .interactiveDismissDisabled(saving || modified)
    }

    private var form: some View {
        Form {
            if let snapshot, original != context && !saving {
                let latest = capture()
                DraftReview(original: snapshot, latest: latest) {
                    guard store.scope == latest.scope, latest.revision == store.data["revision"],
                          snapshot.canResume(with: capture()), store.planWritable else { return }
                    self.snapshot = latest
                    original = context
                }.id(latest.revision)
            } else if original != nil && original != context && !saving {
                Text("The household or budget changed. Close this form and review the latest amounts.").foregroundStyle(
                    .secondary)
            } else if !store.online {
                Label("Reconnect to save.", systemImage: "wifi.slash")
            }
            fields
        }.disabled(saving).scrollContentBackground(.hidden).background(Color.budgetCanvas).listSectionSpacing(16)
            .transformEnvironment(\.editMode) { mode in
                if reordering { mode = .constant(.active) }
            }
            .scrollDismissesKeyboard(.interactively).navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        guard !saving, store.planWritable, original == context else { return }
                        saving = true
                        Task {
                            defer { saving = false }
                            guard original == context, store.planWritable else { return }
                            do {
                                try await store.save(action())
                                dismiss()
                            } catch { failure = error.localizedDescription }
                        }
                    } label: {
                        if saving { ProgressView().accessibilityLabel("Saving") } else { Text(saveLabel) }
                    }.disabled(saveDisabled || saving || !store.planWritable || original != context)
                }
            }.onAppear {
                if original == nil {
                    original = context
                    if reviewable { snapshot = capture() }
                }
                if baseline == nil { baseline = draft }
            }
            .draftCancellation(modified: modified, saving: saving) { dismiss() }
            .onChange(of: store.scope) { dismiss() }
            .alert("Couldn’t Save", isPresented: Binding(get: { failure != nil }, set: { _ in failure = nil })) {
                Button("OK") {}
            } message: {
                Text(failure ?? "")
            }
    }
}

struct PlanCommand: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var confirm = false
    @State private var saving = false
    @State private var error: String?
    let title: String
    let icon: String
    let message: String?
    let destructive: Bool
    let close: Bool
    let action: JSON

    init(
        _ title: String, _ icon: String, _ action: JSON, message: String? = nil, destructive: Bool = false,
        close: Bool = false
    ) {
        self.title = title
        self.icon = icon
        self.message = message
        self.destructive = destructive
        self.close = close
        self.action = action
    }

    private func save() {
        guard !saving, store.planWritable else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.save(action)
                if close { dismiss() }
            } catch { self.error = error.localizedDescription }
        }
    }

    var body: some View {
        Button(role: destructive ? .destructive : nil) {
            if message == nil { save() } else { confirm = true }
        } label: {
            Label(title, systemImage: icon)
        }
        .disabled(!store.planWritable || saving)
        .confirmationDialog(title, isPresented: $confirm, titleVisibility: .visible) {
            Button(title, role: destructive ? .destructive : nil) { save() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(message ?? "")
        }
        .alert("Couldn’t Save", isPresented: Binding(get: { error != nil }, set: { _ in error = nil })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
    }
}

struct PlanSetChoice: View {
    let title: String
    let id: String
    @Binding var selected: Set<String>

    var body: some View {
        Toggle(
            title,
            isOn: Binding(
                get: { selected.contains(id) },
                set: {
                    if $0 { selected.insert(id) } else { selected.remove(id) }
                }))
    }
}

struct PlanCategories: View {
    @Environment(BudgetStore.self) private var store
    @Binding var selected: Set<String>
    @Binding var extras: [JSON]
    let owner: String
    @State private var name = ""

    var body: some View {
        Section {
            NavigationLink {
                List {
                    Section {
                        ForEach(store.data["categories"].array + extras) { c in
                            if !c["archived"].bool {
                                let taken = store.result["owners"][c.id].string
                                let label = extras.contains(c) ? c.planName : store.planCategoryLabel(c.id)
                                if !taken.isEmpty && taken != owner && !selected.contains(c.id) {
                                    LabeledContent(label, value: store.planName(taken)).foregroundStyle(.secondary)
                                } else {
                                    PlanSetChoice(title: label, id: c.id, selected: $selected)
                                }
                            }
                        }
                    } footer: {
                        Text(
                            "Parent categories include subcategories. Each purchase can use only one budget or envelope."
                        )
                    }
                    Section("New category") {
                        TextField("Category name", text: $name)
                        Button("Add to Draft") {
                            let id = newID()
                            extras.append([
                                "id": .string(id), "name": .string(name.trimmingCharacters(in: .whitespaces)),
                            ])
                            selected.insert(id)
                            name = ""
                        }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                .budgetPanel().navigationTitle("Categories")
            } label: {
                LabeledContent("Categories", value: selected.isEmpty ? "Choose" : "\(selected.count) selected")
            }
        } footer: {
            Text(
                (store.data["categories"].array + extras).filter { selected.contains($0.id) }.map(\.planName).joined(
                    separator: ", "))
        }
    }
}

struct PlanValue: View {
    @Environment(BudgetStore.self) private var store
    let title: String
    let amount: Int
    let currency: String?
    init(_ title: String, _ amount: Int, _ currency: String? = nil) {
        self.title = title
        self.amount = amount
        self.currency = currency
    }
    var body: some View {
        LabeledContent(title) { Text(store.money(amount, currency)).monospacedDigit() }
    }
}
