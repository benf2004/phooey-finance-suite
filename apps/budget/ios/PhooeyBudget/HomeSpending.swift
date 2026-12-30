import Charts
import SwiftUI

struct SpendingDonut: View {
    let slices: [JSON]
    let innerRadius: CGFloat
    @Binding var selected: JSON?
    let tint: (JSON) -> Color
    let value: (JSON) -> String

    var body: some View {
        Chart(slices) { item in
            SectorMark(
                angle: .value("Spending", item["amount"].double), innerRadius: .ratio(innerRadius), angularInset: 1
            )
            .foregroundStyle(tint(item)).cornerRadius(4)
            .opacity(selected == nil || selected?.id == item.id ? 1 : 0.4)
            .accessibilityLabel(item["name"].string)
            .accessibilityValue(value(item))
        }
        .chartGesture { proxy in
            SpatialTapGesture().onEnded { tap in
                let size = proxy.plotSize
                let radius = min(size.width, size.height) / 2
                let distance = hypot(tap.location.x - size.width / 2, tap.location.y - size.height / 2)
                guard distance >= radius * innerRadius, distance <= radius,
                    let amount = proxy.value(atAngle: proxy.angle(at: tap.location), as: Double.self)
                else { return }
                // Adjacent subcategories can share a color. Resolve the tapped angle in chart order.
                var end = 0.0
                selected = slices.first { item in
                    end += item["amount"].double
                    return amount < end
                }
            }
        }
        .accessibilityActions {
            ForEach(slices) { item in
                Button("Show \(item["name"].string) transactions") { selected = item }
            }
        }
    }
}

struct HomeSpending: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let count: Int
    @State private var selected: JSON?
    @State private var expanded = false
    private var report: JSON { store.result["report"] }
    private var categories: [JSON] { report["categories"].array }
    private var slices: [JSON] { categories.filter { $0["amount"].int > 0 } }
    private var total: Int { slices.reduce(0) { $0 + $1["amount"].int } }

    var body: some View {
        if categories.isEmpty {
            Label("No spending this period", systemImage: "chart.pie").foregroundStyle(Color.budgetMuted)
        } else {
            if total > 0 {
                SpendingDonut(
                    slices: slices, innerRadius: 0.76, selected: $selected,
                    tint: { store.categoryAppearance(store.category($0.id)).tint() },
                    value: { "\(store.money($0["amount"].int)), \(percentage($0))" }
                )
                .frame(height: 208)
                .accessibilityIdentifier("home.spending.chart")
                .overlay {
                    if typeSize < .xxLarge {
                        totalLabel.frame(maxWidth: 134, maxHeight: 96).allowsHitTesting(false)
                    }
                }
                .navigationDestination(item: $selected) { item in
                    ReportItems(item, in: report)
                }
                .padding(.vertical, 4)
            }
            if typeSize >= .xxLarge || total == 0 { totalLabel.frame(maxWidth: .infinity) }
            ForEach(Array(categories.prefix(expanded ? categories.count : count))) { item in
                NavigationLink {
                    ReportItems(item, in: report)
                } label: {
                    let layout =
                        typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 10))
                    layout {
                        HStack(spacing: 8) {
                            Circle().fill(store.categoryAppearance(store.category(item.id)).tint()).frame(width: 11, height: 11)
                            Text(item["name"].string).font(.body.weight(.medium))
                        }
                        if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                        HStack {
                            Text(percentage(item)).font(.subheadline).foregroundStyle(Color.budgetMuted)
                            Text(store.money(item["amount"].int)).font(.subheadline.weight(.semibold))
                            Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.secondary)
                                .accessibilityHidden(true)
                        }.monospacedDigit().layoutPriority(1)
                    }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("home.category." + item.id)
            }
            if categories.count > count {
                Button {
                    expanded.toggle()
                } label: {
                    Label(expanded ? "Show Less" : "All Categories", systemImage: expanded ? "chevron.up" : "chevron.down")
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
            }
            if categories.contains(where: { $0["amount"].int < 0 }) {
                Text("Refunds reduce net spending. The chart and percentages use positive amounts.")
                    .font(.footnote).foregroundStyle(Color.budgetMuted)
            }
        }
    }

    private var totalLabel: some View {
        VStack(spacing: 4) {
            Text(selected?["name"].string ?? "Net spending")
                .font(.subheadline).foregroundStyle(Color.budgetMuted).multilineTextAlignment(.center)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            Text(store.money(selected?["amount"].int ?? report["expenses"].int))
                .font(.system(.title3, design: .rounded, weight: .bold)).monospacedDigit()
                .minimumScaleFactor(0.75).lineLimit(2)
        }.accessibilityElement(children: .combine)
    }
    private func percentage(_ item: JSON) -> String {
        if item["amount"].int < 0 { return "Refund" }
        guard total > 0 else { return "" }
        return (item["amount"].double / Double(total)).formatted(.percent.precision(.fractionLength(0)))
    }
}
