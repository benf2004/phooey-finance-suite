import SwiftUI

struct AnnualPlanButton: View {
    let price: String?
    let choose: () -> Void

    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                if !type.isAccessibilitySize {
                    Image(systemName: "wallet.bifold.fill")
                        .font(.system(size: 20, weight: .medium))
                        .foregroundStyle(Color.accentColor)
                        .frame(width: 44, height: 44)
                        .background(Color.blue.opacity(0.13),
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
        .disabled(price == nil)
        .buttonStyle(.plain).accessibilityIdentifier(BudgetPurchases.budget)
        .accessibilityHint("Review subscription before purchasing")
    }

    private var title: some View {
        Text("Budget").font(.headline)
    }

    private var detail: some View {
        Text("Shared budgeting")
            .font(.subheadline).foregroundStyle(Color.budgetMuted)
    }

    @ViewBuilder private var amount: some View {
        if let price {
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(price).font(.headline.monospacedDigit())
                Text("/year").font(.subheadline).foregroundStyle(Color.budgetMuted)
            }
        } else {
            ProgressView().controlSize(.small).accessibilityHidden(true)
        }
    }
}
