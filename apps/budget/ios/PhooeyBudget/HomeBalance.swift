import Charts
import SwiftUI

/// The opening point can be reconstructed from posted activity before the
/// first recorded balance. The series ends by the household's current day.
struct HomeBalance: View {
    @Environment(BudgetStore.self) private var store
    let data: JSON
    let custom: Bool
    let customize: () -> Void

    static func usesMonthGrid(_ settings: JSON) -> Bool {
        // The picker can jump across schedule changes, including into older periods.
        ([settings["schedule"]] + settings["history"].array).allSatisfy { schedule in
            schedule["unit"].string == "month" && schedule["interval"].int == 1
                && schedule["anchor"].string.hasSuffix("-01")
        }
    }

    var body: some View {
        let series = data["cashHistory"].array
        VStack(alignment: .leading, spacing: 7) {
            if !series.isEmpty {
                BalanceChart(
                    title: "Balance trend",
                    points: series.map { BalancePoint(id: $0["day"].string, amount: $0["balance"].int) },
                    currency: store.currency, identifier: "cash", customize: customize, customRange: custom)
            } else {
                HStack {
                    CardHeading(title: "Balance trend", icon: "wallet.bifold")
                    Button(action: customize) { CardControl(icon: "gearshape").frame(width: 44, height: 44) }
                        .accessibilityLabel("Customize balance trend")
                }
                let future = data["period"]["start"].string > store.today
                Label(future ? "No balance yet" : "No cash balance this period", systemImage: "banknote")
                    .font(.headline).foregroundStyle(Color.budgetMuted)
            }
        }
        .budgetSurface(padding: 18)
    }
}

struct BalanceChart: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @State private var selection: Double?
    let title: String
    let points: [BalancePoint]
    let currency: String
    let identifier: String
    var customize: (() -> Void)? = nil
    var customRange = false
    var breakdown: [String: JSON] = [:]
    private var line: Color { breakdown.isEmpty ? .accentColor : .budgetInk }
    private let strokeWidth: CGFloat = 2
    private let pointSize: CGFloat = 85

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if let last = points.last, let first = points.first {
                let picked = selection.map { min(max(Int($0.rounded()), 0), points.count - 1) }
                let current = picked.map { points[$0] } ?? last
                HStack(spacing: 10) {
                    CardHeading(title: title, icon: identifier == "cash" ? "wallet.bifold" : "chart.xyaxis.line")
                    if picked != nil {
                        Button { selection = nil } label: {
                            Label(dayLabel(current.id), systemImage: "xmark.circle.fill")
                                .font(.footnote.weight(.medium)).frame(minHeight: 44)
                        }
                        .buttonStyle(.borderless).accessibilityHint("Clear chart selection")
                        .accessibilityIdentifier(identifier + ".clearSelection")
                    } else if currency != store.currency {
                        Text(currency).font(.caption.bold()).foregroundStyle(Color.budgetMuted)
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(Color.budgetMuted.opacity(0.11), in: Capsule())
                    }
                    if let customize, picked == nil {
                        Button(action: customize) {
                            CardControl(icon: "gearshape").frame(width: 44, height: 44).contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityLabel("Customize balance trend").padding(.trailing, -6)
                    }
                }.padding(.top, -8)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 8) {
                        amount(current).fixedSize()
                        Spacer(minLength: 0)
                        if points.count > 1 {
                            comparison(current.amount - first.amount, opening: first.amount, since: first.id, alignment: .trailing).fixedSize()
                        }
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        amount(current)
                        if points.count > 1 {
                            comparison(current.amount - first.amount, opening: first.amount, since: first.id, alignment: .leading)
                        }
                    }
                }
                if points.count > 1 {
                    if identifier == "worth" {
                        HStack(spacing: 7) {
                            Capsule().frame(width: 25, height: strokeWidth)
                                .overlay(alignment: .trailing) {
                                    let diameter = 2 * sqrt(pointSize / .pi)
                                    Circle().frame(width: diameter, height: diameter)
                                }
                                .accessibilityHidden(true)
                            Text("Net worth").font(.caption.weight(.medium))
                        }.foregroundStyle(line)
                    }
                    chart(selected: picked)
                    if let row = breakdown[current.id] {
                        LabeledContent("Assets", value: store.money(row["assets"].int, currency)).foregroundStyle(Color.budgetPositive)
                        LabeledContent("Liabilities", value: store.money(row["debts"].int, currency)).foregroundStyle(Color.budgetNegative)
                    }
                }
            }
        }
        .onChange(of: points) { selection = nil }
        .onChange(of: store.day) { selection = nil }
    }

    private func amount(_ point: BalancePoint) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            BalanceAmount(amount: point.amount, currency: currency)
            Text(identifier == "cash" && !customRange && selection == nil && HomeBalance.usesMonthGrid(store.data["settings"])
                 ? dayDate(store.planStart).formatted(.dateTime.month(.wide).year()) : dayLabel(point.id)).font(.footnote).foregroundStyle(Color.budgetMuted)
        }
    }

    private func comparison(_ change: Int, opening: Int, since date: String, alignment: HorizontalAlignment) -> some View {
        let tint: Color = change == 0 ? .budgetMuted : change > 0 ? .budgetPositive : .budgetNegative
        return VStack(alignment: alignment, spacing: 3) {
            HStack(spacing: 6) {
                Text((change > 0 ? "+" : "") + store.money(change, currency)).fontWeight(.semibold).monospacedDigit()
                if opening > 0 {
                    HStack(spacing: 2) {
                        Image(systemName: change == 0 ? "equal" : change > 0 ? "arrow.up.right" : "arrow.down.right")
                            .accessibilityHidden(true)
                        Text((abs(Double(change)) / Double(opening)).formatted(.percent.precision(.fractionLength(0...2))))
                    }.font(.caption.bold()).fixedSize().padding(.horizontal, 6).padding(.vertical, 4)
                        .background(tint.opacity(0.12), in: Capsule())
                }
            }.foregroundStyle(tint).lineLimit(1).minimumScaleFactor(0.78)
            Text("since \(dayDate(date).formatted(.dateTime.month(.abbreviated).day()))")
                .foregroundStyle(Color.budgetMuted).font(.footnote)
        }.font(.subheadline).accessibilityElement(children: .combine)
    }

    private func chart(selected: Int?) -> some View {
        let heights = points.map { Double($0.amount) }
        let low = min(heights.min() ?? 0, breakdown.values.map { -$0["debts"].double }.min() ?? .infinity)
        let high = max(heights.max() ?? 0, breakdown.values.map { $0["assets"].double }.max() ?? -.infinity)
        let space = max(1, (high - low) * 0.12)
        let base = low - space
        let point = selected ?? (points.count - 1)
        return VStack(spacing: 6) {
            Chart {
                ForEach(points.indices, id: \.self) { i in
                    let x = Double(i)
                    let y = heights[i]
                    if let row = breakdown[points[i].id] {
                        BarMark(x: .value("Day", x), y: .value("Assets", row["assets"].double))
                            .foregroundStyle(Color.budgetPositive.opacity(0.84))
                            .accessibilityLabel("Assets, " + dayLabel(points[i].id))
                            .accessibilityValue(store.money(row["assets"].int, currency))
                        BarMark(x: .value("Day", x), y: .value("Liabilities", -row["debts"].double))
                            .foregroundStyle(Color.budgetNegative.opacity(0.84))
                            .accessibilityLabel("Liabilities, " + dayLabel(points[i].id))
                            .accessibilityValue(store.money(row["debts"].int, currency))
                    } else if !opaque && breakdown.isEmpty {
                        AreaMark(x: .value("Day", x), yStart: .value("Baseline", base), yEnd: .value("Balance", y))
                            .interpolationMethod(.monotone)
                            .foregroundStyle(
                                LinearGradient(
                                    colors: [.accentColor.opacity(0.21), .accentColor.opacity(0.01)], startPoint: .top,
                                    endPoint: .bottom)
                            )
                            .accessibilityHidden(true)
                    }
                    LineMark(x: .value("Day", x), y: .value("Balance", y))
                        .interpolationMethod(.monotone).lineStyle(StrokeStyle(lineWidth: strokeWidth, lineCap: .round))
                        .foregroundStyle(line)
                        .accessibilityLabel(dayLabel(points[i].id))
                        .accessibilityValue(store.money(points[i].amount, currency))
                }
                if selected == nil && identifier == "cash" && points.count > 2 {
                    ForEach(low == high ? [] : [low, high], id: \.self) { extreme in
                        if low != high, let index = heights.firstIndex(of: extreme), index != point {
                            PointMark(x: .value("Day", Double(index)), y: .value("Balance", extreme))
                                .foregroundStyle(extreme == low ? Color.budgetNegative : Color.budgetPositive)
                                .symbolSize(58).accessibilityHidden(true)
                        }
                    }
                }
                if selected != nil {
                    RuleMark(x: .value("Day", Double(point)))
                        .foregroundStyle(Color.budgetMuted).lineStyle(StrokeStyle(dash: [4, 3]))
                        .accessibilityHidden(true)
                }
                PointMark(x: .value("Day", Double(point)), y: .value("Balance", heights[point]))
                    .foregroundStyle(line).symbolSize(pointSize).accessibilityHidden(true)
            }
            .chartYScale(domain: base...(high + space))
            .chartXAxis(.hidden)
            .chartYAxis {
                if !textSize.isAccessibilitySize {
                    AxisMarks(position: .leading, values: .automatic(desiredCount: 5)) { tick in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5)).foregroundStyle(Color.budgetMuted.opacity(0.2))
                        if let value = tick.as(Double.self) {
                            AxisValueLabel {
                                Text(units(Int(value.rounded()), currency), format: .currency(code: currency)
                                    .notation(.compactName).precision(.fractionLength(0...2)))
                                    .font(.caption2).foregroundStyle(Color.budgetMuted)
                            }
                        }
                    }
                }
            }
            .chartXSelection(value: $selection)
            .chartGesture { proxy in
                SpatialTapGesture().onEnded { proxy.selectXValue(at: $0.location.x) }
            }
            .frame(height: 158).padding(.top, 8).accessibilityIdentifier(identifier + ".chart")
            HStack {
                let ticks =
                    textSize.isAccessibilitySize || points.count < 6
                    ? [0, points.count - 1] : [0, (points.count - 1) / 2, points.count - 1]
                ForEach(ticks, id: \.self) { index in
                    if index > 0 { Spacer(minLength: 3) }
                    Text(dayDate(points[index].id).formatted(.dateTime.month(.abbreviated).day()))
                }
            }.font(.caption).foregroundStyle(Color.budgetMuted).accessibilityHidden(true)
        }
    }
}
