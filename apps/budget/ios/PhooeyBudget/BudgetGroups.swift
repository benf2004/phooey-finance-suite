import SwiftUI
import Charts

struct PlanGroup: Identifiable {
    let id: String
    let name: String?
    let owner: String?
    var assigned = 0
    var available = 0
    var lines: [JSON] = []

    // Nested limits constrain an owner's allocation, so only the owner contributes to totals.
    @MainActor static func grouped(_ rows: [JSON], store: BudgetStore) -> [PlanGroup] {
        var groups: [PlanGroup] = []
        var positions: [String: Int] = [:]
        for row in rows {
            let owner = row["limits"].array.isEmpty ? nil : row.planLimitID
            let parents = Set(row["categories"].array.map { store.category($0.string).planParent(store.planStart) })
            let key: String, title: String?
            if let owner {
                key = "limit." + owner
                title = row.planName
            } else if parents.count == 1, let parent = parents.first, !parent.isEmpty,
                      !store.category(parent).planName.isEmpty {
                key = "parent." + parent
                title = store.category(parent).planName
            } else {
                // Keep adjacent standalone rows together without a heading or disclosure.
                if let last = groups.last, last.name == nil { key = last.id }
                else { key = "row." + row.planLimitID }
                title = nil
            }
            let index = positions[key] ?? groups.count
            if index == groups.count {
                positions[key] = index
                groups.append(PlanGroup(id: key, name: title, owner: owner))
            }
            groups[index].assigned += row["target"].int
            groups[index].available += row["remaining"].int
            groups[index].lines += owner == nil ? [row] : SubcategoryLimits.ordered(row, store: store)
        }
        return groups
    }
}

struct PlanColumns: View {
    enum Style { case group, line, total }
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let name: String
    let assigned: Int
    let available: Int
    let style: Style

    var body: some View {
        let stacked = size >= .xxLarge
        let heading = style == .group
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 4))
        layout {
            Text(heading ? name.uppercased() : name)
                .font(heading ? .footnote.weight(.semibold) : .body.weight(.semibold))
                .tracking(heading ? 0.5 : 0)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            let numbers = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading))
                : AnyLayout(HStackLayout(spacing: 6))
            numbers {
                amount("Assigned", assigned, remaining: false)
                amount("Available", available, remaining: true)
            }
        }
        .foregroundStyle(Color.budgetInk)
    }

    private func amount(_ title: String, _ value: Int, remaining: Bool) -> some View {
        let heading = style == .group
        let tint: Color = remaining ? (value < 0 ? .budgetNegative : value == 0 ? .budgetMuted : .budgetPositive)
            : heading ? .budgetInk : .budgetMuted
        let pill = style == .line && remaining
        let large = size >= .xxLarge
        return VStack(alignment: large ? .leading : .trailing, spacing: 1) {
            if heading || large {
                Text(title.uppercased()).font(.caption2.weight(.semibold)).foregroundStyle(Color.budgetMuted)
            }
            Text(store.money(value))
                .font(heading ? .footnote.bold() : remaining ? .subheadline.bold() : .subheadline)
                .monospacedDigit().foregroundStyle(tint)
                .lineLimit(large ? nil : 1).minimumScaleFactor(0.72)
                .padding(.horizontal, pill ? 8 : 0).padding(.vertical, pill ? 3 : 0)
                .background(tint.opacity(pill ? 0.13 : 0), in: Capsule())
                .accessibilityLabel("\(title) \(store.money(value))")
        }
        .frame(width: large ? nil : 96, alignment: .trailing)
    }
}

struct PlanHeading: View {
    let group: PlanGroup
    let name: String
    let collapsed: Bool
    let selected: Bool
    let toggle: () -> Void
    let open: (String) -> Void

    private var columns: some View {
        PlanColumns(name: name, assigned: group.assigned, available: group.available, style: .group)
            .padding(.trailing, 20).padding(.vertical, 7).frame(minHeight: 44).contentShape(Rectangle())
    }
    private var disclosure: some View {
        Image(systemName: collapsed ? "chevron.forward" : "chevron.down")
            .font(.caption.weight(.bold)).foregroundStyle(Color.budgetMuted)
            .frame(width: 44, height: 44).contentShape(Rectangle())
    }
    var body: some View {
        let hint = (collapsed ? "Expand " : "Collapse ") + name
        HStack(spacing: 0) {
            if let owner = group.owner {
                Button(action: toggle) { disclosure }
                    .accessibilityLabel(hint).accessibilityIdentifier("budget.group." + group.id)
                Button { open(owner) } label: { columns }
                    .accessibilityIdentifier("budget.limit." + owner).accessibilityHint("Open group details")
            } else {
                Button(action: toggle) {
                    HStack(spacing: 0) { disclosure; columns }
                }.accessibilityHint(hint).accessibilityIdentifier("budget.group." + group.id)
            }
        }
        .buttonStyle(.plain)
        .background(Color.accentColor.opacity(selected ? 0.09 : 0))
    }
}

struct PlanLine: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.budgetCompactRows) private var compact
    let row: JSON
    let marker: CGFloat?
    var child = false
    var nested = false
    var body: some View {
        let spent = row["spent"].int, left = row["remaining"].int
        let assigned = row[child ? "amount" : "target"].int
        let capacity = child ? assigned + row["carry"].int : row["available"].int
        let fraction = capacity > 0 ? Double(max(0, spent)) / Double(capacity) : spent > 0 ? 1.0 : 0
        let tint = left < 0 ? Color.budgetNegative : Color.accentColor
        VStack(alignment: .leading, spacing: compact ? 4 : 7) {
            PlanColumns(name: row.planName, assigned: assigned, available: left, style: .line)
            GeometryReader { box in
                Capsule().fill(Color.budgetInk.opacity(0.10))
                Capsule().fill(tint).frame(width: box.size.width * min(fraction, 1))
                if let marker {
                    Capsule().fill(Color.budgetInk).frame(width: 2, height: 10)
                        .offset(x: marker * max(0, box.size.width - 2), y: -2)
                }
            }.frame(height: 6).accessibilityHidden(true)
            let usage = spent < 0 ? "Refunded" : capacity <= 0 ? "No funds" :
                fraction.formatted(.percent.precision(.fractionLength(0))) + " used"
            (Text(usage).fontWeight(.semibold).foregroundStyle(Color.budgetInk)
             + Text(" · \(store.money(abs(spent))) of \(store.money(capacity))").foregroundStyle(Color.budgetMuted))
                .font(.footnote)
            if child && left < capacity - spent {
                Text("Limited by parent budget").font(.caption).foregroundStyle(Color.budgetMuted)
            }
        }
        .padding(.leading, nested ? 16 : 0).padding(.vertical, compact ? 7 : 12)
        .contentShape(Rectangle()).accessibilityElement(children: .combine)
    }
}

enum PlanMetric: String, CaseIterable {
    case assigned = "Assigned", spent = "Spent", available = "Available", overspent = "Overspent"

    func amount(_ row: JSON) -> Int {
        switch self {
        case .assigned: row["target"].int
        case .spent: row["spent"].int
        case .available: row["remaining"].int
        case .overspent: max(0, -row["remaining"].int)
        }
    }
}

struct BudgetTotals: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let totals: JSON
    @Binding var analysis: PlanMetric?

    var body: some View {
        let over = store.planRows.filter { $0["remaining"].int < 0 }
        let columns = Array(repeating: GridItem(.flexible(), alignment: .topLeading), count: size >= .xxLarge ? 1 : 2)
        LazyVGrid(columns: columns, alignment: .leading, spacing: 12) {
            ForEach(PlanMetric.allCases, id: \.self) { metric in
                let amount = metric == .overspent ? over.reduce(0) { $0 + metric.amount($1) } : metric.amount(totals)
                let color: Color = metric == .overspent ? (amount > 0 ? .budgetNegative : .budgetMuted)
                    : metric == .available ? (amount < 0 ? .budgetNegative : .budgetPositive) : .budgetInk
                Button { analysis = metric } label: {
                    HStack(spacing: 3) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(metric.rawValue.uppercased()).font(.caption2.weight(.semibold)).tracking(0.5)
                            let count = over.count == 1 ? "1 line" : "\(over.count) lines"
                            (Text(store.money(amount)).font(.headline.bold()).foregroundStyle(color)
                             + Text(metric == .overspent ? " · " + count : "").font(.footnote))
                                .monospacedDigit().minimumScaleFactor(0.8)
                        }
                        Spacer(minLength: 0)
                        if size >= .xxLarge || metric == .spent || metric == .overspent {
                            Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.tertiary)
                        }
                    }.foregroundStyle(Color.budgetMuted).frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }
    }
}

struct PlanChart: View {
    @Environment(BudgetStore.self) private var store
    @State var metric: PlanMetric
    @State private var editing = false
    private let palette: [Color] = [.accentColor, .teal, .orange, .indigo, .pink, .mint, .purple, .cyan]

    var body: some View {
        let rows = store.planRows.filter { metric.amount($0) != 0 }.sorted { metric.amount($0) > metric.amount($1) }
        let signed = rows.contains { metric.amount($0) < 0 }
        let total = rows.reduce(0) { $0 + metric.amount($1) }
        List {
            Picker("Show", selection: $metric) {
                ForEach(PlanMetric.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            if rows.isEmpty {
                ContentUnavailableView(metric == .overspent ? "No overspent limits" : "No amounts to chart", systemImage: "chart.pie")
                    .listRowBackground(Color.clear)
            } else {
                Section {
                    Text(store.money(total)).font(.title.bold()).monospacedDigit()
                        .frame(maxWidth: .infinity).padding(.top, 8)
                    Chart {
                        ForEach(rows.indices, id: \.self) { index in
                            let row = rows[index]
                            let amount = metric.amount(row)
                            if signed {
                                BarMark(x: .value("Amount", amount), y: .value("Category", row.planName))
                                    .foregroundStyle(amount < 0 ? Color.budgetNegative : Color.accentColor)
                                    .accessibilityValue(store.money(amount))
                            } else {
                                SectorMark(angle: .value("Amount", amount), innerRadius: .ratio(0.64), angularInset: 1)
                                    .cornerRadius(3).foregroundStyle(palette[index % palette.count])
                                    .accessibilityLabel(row.planName).accessibilityValue(store.money(amount))
                            }
                        }
                    }
                    .chartXAxis(.hidden)
                    .frame(height: signed ? max(160, CGFloat(rows.count * 30)) : 205)
                    .padding(.vertical, 8)
                }.listRowSeparator(.hidden)
                Section {
                    ForEach(rows.indices, id: \.self) { index in
                        let row = rows[index]
                        NavigationLink {
                            BudgetBreakdown(id: row.planLimitID, embedded: false, editing: $editing)
                        } label: {
                            HStack {
                                let color: Color = metric.amount(row) < 0 ? .budgetNegative : .accentColor
                                Circle().fill(signed ? color : palette[index % palette.count]).frame(width: 10, height: 10)
                                PlanValue(row.planName, metric.amount(row))
                            }
                        }
                    }
                }
            }
        }
        .scrollContentBackground(.hidden).background(Color.budgetCanvas)
        .budgetScrollClearance(24).navigationTitle("Budget charts").navigationBarTitleDisplayMode(.inline)
    }
}
