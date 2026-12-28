import SwiftUI

struct AnnualPlanButton: View {
    let id: String
    let price: String
    let choose: () -> Void

    @Environment(\.dynamicTypeSize) private var type
    private var bundle: Bool { id == BudgetPurchases.bundle }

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
                ViewThatFits(in: .horizontal) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline) {
                            title.fixedSize()
                            Spacer(minLength: 12)
                            amount.fixedSize()
                        }
                        detail
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        title
                        detail
                        amount
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.bold())
                    .foregroundStyle(Color.budgetMuted).accessibilityHidden(true)
            }
            .foregroundStyle(Color.budgetInk)
            .padding(.vertical, 18).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityIdentifier(id)
        .accessibilityHint("Review subscription before purchasing")
    }

    private var title: some View {
        Text(bundle ? "Bundle" : "Budget").font(.headline)
    }

    private var detail: some View {
        Text(bundle ? "Budget, Finance & Invoicer" : "Shared budgeting")
            .font(.subheadline).foregroundStyle(Color.budgetMuted)
    }

    private var amount: some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(price).font(.headline.monospacedDigit())
            Text("/year").font(.subheadline).foregroundStyle(Color.budgetMuted)
        }
    }
}
