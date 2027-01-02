import SwiftUI

struct SpendingPivot: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @Binding var filters: JSON
    @State private var dimension = "category"
    @State private var column = "month"
    @State private var heat = true
    @State private var table: JSON = .null
    @State private var saving = false
    @State private var name = ""
    @State private var export: ExportedReport?
    @State private var exporting = false
    @State private var removing: JSON?
    @ScaledMetric(relativeTo: .subheadline) private var lineHeight: CGFloat = 50
    @ScaledMetric(relativeTo: .subheadline) private var labelWidth: CGFloat = 116
    private let fields = ["category", "payee", "account", "month", "type"]
    private var code: String { result["currency"].string }
    private var keys: [String] { table["columns"].array.map(\.string) }
    private var names: [String] { table["cells"].object.keys.sorted() }
    private var maxAmount: Double {
        table["cells"].object.values.flatMap { $0.object.values }.map { abs($0["amount"].double) }.max() ?? 0
    }
    private func total(_ name: String) -> Int { table["cells"][name].object.values.reduce(0) { $0 + $1["amount"].int } }
    var body: some View {
        List {
            Section {
                Picker("Rows", selection: $dimension) { ForEach(fields, id: \.self) { Text($0.capitalized) } }
                Picker("Columns", selection: $column) { ForEach(fields, id: \.self) { Text($0.capitalized) } }
                Toggle("Shade by Amount", isOn: $heat)
            } footer: {
                Text(
                    "\(dayLabel(result["report"]["start"].string)) – \(dayLabel(result["report"]["end"].string)) · \(code)"
                )
            }
            if names.isEmpty {
                ContentUnavailableView(
                    "No Spending", systemImage: "tablecells",
                    description: Text("Change filters or period."))
            } else {
                Section {
                    matrix
                        .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 6, trailing: 0))
                    Button("Export Pivot CSV", systemImage: "square.and.arrow.up") { download() }
                }
            }
            Section("Saved views") {
                ForEach(store.data["views"].array) { item in
                    Button {
                        dimension = item["dimension"].string
                        column = item["column"].string
                        heat = item["heatmap"].bool
                        var next: JSON = ["currency": item["currency"]]
                        for key in ["categoryId", "accountId"] {
                            if !item[key].isNull { next[key] = item[key] }
                        }
                        filters = next
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(item["name"].string)
                            Text(savedScope(item)).font(.subheadline).foregroundStyle(.secondary)
                        }.frame(minHeight: 44)
                    }
                    .swipeActions(allowsFullSwipe: false) {
                        if store.planWritable { Button("Delete", role: .destructive) { removing = item } }
                    }
                }
                if store.canEdit {
                    if saving {
                        TextField("View name", text: $name)
                        Text("Share rows, columns, shading, currency, account and category with the household.")
                            .font(.footnote).foregroundStyle(.secondary)
                        HStack {
                            Button("Cancel") {
                                name = ""
                                saving = false
                            }
                            Spacer()
                            Button("Save View") { Task { await save() } }
                                .disabled(!store.planWritable || name.ledgerTrim.isEmpty)
                        }.buttonStyle(.borderless).frame(minHeight: 44).disabled(store.busy)
                    } else {
                        Button("Save View", systemImage: "plus") { saving = true }.disabled(!store.planWritable)
                    }
                }
                if !store.data["views"].array.isEmpty {
                    Text("Opening a view replaces the report filters and keeps the current dates.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .budgetPanel().navigationTitle("Spending Pivot")
        .task(
            id: JSON.array([
                store.data["revision"], .string(dimension), .string(column), result["report"], filters,
            ])
        ) {
            do { table = try store.evaluate("pivot", [store.data, result, .string(dimension), .string(column)]) } catch
            { store.error = error.localizedDescription }
        }
        .confirmationDialog(
            "Delete this saved view?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing
        ) { item in
            Button("Delete", role: .destructive) {
                Task {
                    do { try await store.save(["kind": "removeValue", "collection": "views", "id": item["id"]]) } catch
                    { store.error = error.localizedDescription }
                }
            }
        }
        .fileExporter(
            isPresented: $exporting, document: export, contentType: .commaSeparatedText,
            defaultFilename: "Spending Pivot"
        ) { status in
            if case .failure(let e) = status { store.error = e.localizedDescription }
        }
    }
    // One vertical list row keeps the labels and amounts aligned. Only the amounts pan.
    private var matrix: some View {
        let labels = names
        let columns = keys
        let high = maxAmount
        return HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Text(dimension.capitalized).foregroundStyle(Color.budgetMuted)
                    .frame(height: lineHeight).accessibilityIdentifier("pivot.frozen")
                ForEach(labels, id: \.self) { name in
                    Text(name).lineLimit(2).minimumScaleFactor(0.8)
                        .frame(maxWidth: .infinity, alignment: .leading).frame(height: lineHeight)
                        .overlay(alignment: .top) { Divider() }
                }
            }
            .fontWeight(.medium).frame(width: min(labelWidth, 144), alignment: .leading)
            .padding(.trailing, 6).overlay(alignment: .trailing) { Divider() }
            ScrollView(.horizontal) {
                Grid(alignment: .trailing, horizontalSpacing: 12, verticalSpacing: 0) {
                    GridRow {
                        ForEach(columns, id: \.self) { Text($0).lineLimit(1) }
                        Text("Total").accessibilityIdentifier("pivot.total")
                    }.frame(height: lineHeight).fontWeight(.semibold).foregroundStyle(Color.budgetMuted)
                    ForEach(labels, id: \.self) { name in
                        GridRow {
                            ForEach(columns, id: \.self) { key in
                                value(name, key, high)
                                    .accessibilityLabel(name + ", " + key)
                                    .accessibilityValue(table["cells"][name][key].isNull ? "—" : store.money(table["cells"][name][key]["amount"].int, code))
                            }
                            Text(store.money(total(name), code)).fontWeight(.semibold)
                        }
                        .frame(height: lineHeight)
                    }
                }
                .monospacedDigit().padding(.horizontal, 12)
            }.accessibilityIdentifier("pivot.values")
        }.font(.subheadline).foregroundStyle(Color.budgetInk)
    }

    @ViewBuilder private func value(_ name: String, _ key: String, _ high: Double) -> some View {
        let cell = table["cells"][name][key]
        if cell.isNull {
            Text("—").foregroundStyle(.tertiary)
        } else {
            NavigationLink {
                ReportItems(
                    items: result["report"]["transactions"].array.compactMap { row in
                        guard let portion = cell["parts"].object[row.id] else { return nil }
                        var v = row
                        v["amount"] = portion
                        return v
                    }, title: name + " · " + key)
            } label: {
                Text(store.money(cell["amount"].int, code)).padding(.horizontal, 6).frame(minHeight: 44)
                    .background(
                        Color.accentColor.opacity(heat ? 0.17 * abs(cell["amount"].double) / max(1, high) : 0),
                        in: RoundedRectangle(cornerRadius: 8))
            }.buttonStyle(.borderless)
        }
    }
    private func savedScope(_ item: JSON) -> String {
        let account = item["accountId"].string
        let category = item["categoryId"].string
        return [
            item["currency"].string,
            account.isEmpty ? "All accounts" : store.account(account).planText("name", or: "Unavailable account"),
            category.isEmpty ? "All categories" : store.planCategoryLabel(category),
        ].joined(separator: " · ")
    }

    private func save() async {
        var item: JSON = [
            "id": .string(newID()), "name": .string(name.ledgerTrim), "dimension": .string(dimension),
            "column": .string(column), "currency": .string(code), "heatmap": .bool(heat),
        ]
        for field in ["categoryId", "accountId"] where !filters[field].isNull { item[field] = filters[field] }
        do {
            try await store.save(["kind": "view", "value": item])
            name = ""
            saving = false
        } catch { store.error = error.localizedDescription }
    }
    private func download() {
        let headers = [dimension.capitalized] + keys + ["Total \(code)"]
        var matrix: [JSON] = [.array(headers.map(JSON.string))]
        for key in names {
            var row: [JSON] = [.string(key)]
            for k in keys {
                row.append(
                    .double(NSDecimalNumber(decimal: units(table["cells"][key][k]["amount"].int, code)).doubleValue))
            }
            row.append(.double(NSDecimalNumber(decimal: units(total(key), code)).doubleValue))
            matrix.append(.array(row))
        }
        do {
            export = try ExportedReport(store.evaluate("encodeCSV", [.array(matrix)]).string)
            exporting = true
        } catch { store.error = error.localizedDescription }
    }
}
