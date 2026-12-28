import SwiftUI

/// A compact wallet drawn in points so that the details scale on Retina displays.
struct BudgetWallet: View {
    private let gold = Color(red: 1, green: 0.72, blue: 0.12)
    private let navy = Color(red: 0.08, green: 0.19, blue: 0.52)
    var body: some View {
        ZStack {
            Ellipse().fill(navy.opacity(0.13)).frame(width: 140, height: 9).blur(radius: 4).offset(y: 52)
            ZStack {
                RoundedRectangle(cornerRadius: 15).fill(navy.gradient).frame(width: 122, height: 76)
                RoundedRectangle(cornerRadius: 9).fill(Color.mint.gradient)
                    .frame(width: 88, height: 53)
                    .overlay {
                        RoundedRectangle(cornerRadius: 6).stroke(.white.opacity(0.53), lineWidth: 1.5).padding(5)
                        Circle().fill(.white.opacity(0.38)).frame(width: 23)
                    }
                    .rotationEffect(.degrees(-18)).offset(x: -13, y: -26)
                VStack(spacing: 5) {
                    ForEach(0..<3) { index in
                        Capsule().fill(navy.opacity(0.25)).frame(width: index == 1 ? 26 : 32, height: 3)
                    }
                }
                .frame(width: 50, height: 60, alignment: .top).padding(.top, 10)
                .background(.white, in: RoundedRectangle(cornerRadius: 6))
                .shadow(color: navy.opacity(0.2), radius: 3)
                .rotationEffect(.degrees(14)).offset(x: 22, y: -26)
                let front = RoundedRectangle(cornerRadius: 15, style: .continuous)
                front.fill(LinearGradient(colors: [Color(red: 0.27, green: 0.57, blue: 1), .budgetAction],
                                          startPoint: .topLeading, endPoint: .bottomTrailing))
                    .overlay(front.inset(by: 5).stroke(.white.opacity(0.47),
                        style: StrokeStyle(lineWidth: 1, lineCap: .round, dash: [3, 4])))
                    .frame(width: 124, height: 68).offset(y: 6)
                Capsule().fill(navy.gradient).frame(width: 35, height: 23)
                    .overlay(alignment: .leading) { Circle().fill(gold.gradient).frame(width: 9).padding(7) }
                    .offset(x: 48, y: 6)
            }.rotationEffect(.degrees(-6)).offset(y: 10)
            Circle().fill(gold.gradient)
                .overlay(Circle().stroke(.yellow, lineWidth: 2).padding(4))
                .overlay(Image(systemName: "dollarsign").font(.system(size: 21, weight: .black)).foregroundStyle(.brown))
                .frame(width: 41, height: 41)
                .shadow(color: .brown.opacity(0.28), radius: 0, y: 3)
                .rotationEffect(.degrees(12)).offset(x: -54, y: 34)
            Image(systemName: "sparkle").font(.system(size: 22)).foregroundStyle(gold).offset(x: 71, y: -33)
            Image(systemName: "sparkle").font(.system(size: 13)).foregroundStyle(.mint).offset(x: -78, y: -17)
            Circle().fill(gold).frame(width: 6).offset(x: -67, y: -41)
        }.frame(width: 200, height: 128).accessibilityHidden(true)
    }
}

struct AnnualPlanButton: View {
    let id: String
    let price: String
    let choose: () -> Void
    @Environment(\.dynamicTypeSize) private var type
    private var bundle: Bool { id == BudgetPurchases.bundle }
    private var amount: some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(price).font(.system(.title3, design: .rounded, weight: .bold))
            Text("/ year").font(.subheadline).foregroundStyle(Color.budgetMuted)
        }
    }
    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                if !type.isAccessibilitySize {
                    Image(systemName: bundle ? "square.stack.3d.up.fill" : "wallet.bifold.fill")
                        .font(.system(size: 20, weight: .medium))
                        .foregroundStyle(bundle ? Color.budgetPositive : Color.accentColor)
                        .frame(width: 44, height: 44)
                        .background((bundle ? Color.mint : Color.blue).opacity(0.13),
                                    in: RoundedRectangle(cornerRadius: 14))
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 4) {
                    ViewThatFits(in: .horizontal) {
                        HStack {
                            title.fixedSize()
                            Spacer(minLength: 8)
                            amount.fixedSize()
                        }
                        VStack(alignment: .leading) { title; amount }
                    }
                    Text(bundle ? "Budget, Finance and Invoicer" : "Shared household budgeting")
                        .font(.subheadline).foregroundStyle(Color.budgetMuted)
                }.frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.budgetMuted)
                    .accessibilityHidden(true)
            }
            .foregroundStyle(Color.budgetInk).budgetSurface().contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityIdentifier(id)
        .accessibilityHint("Review subscription before purchasing")
    }
    private var title: some View {
        Text(bundle ? "Bundle" : "Budget").font(.headline)
    }
}
