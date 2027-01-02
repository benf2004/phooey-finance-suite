import SwiftUI

extension Color {
    // White SF Symbols need a darker fill than the light-blue text tint in Dark Mode.
    static let budgetAction = Color(
        uiColor: UIColor { traits in
            if traits.accessibilityContrast == .high {
                return UIColor(red: 18 / 255, green: 58 / 255, blue: 156 / 255, alpha: 1)
            }
            return UIColor(red: 32 / 255, green: 86 / 255, blue: 217 / 255, alpha: 1)
        })
    static let budgetCanvas = Color(
        uiColor: UIColor { traits in
            if traits.userInterfaceStyle == .dark { return UIColor(white: 0.055, alpha: 1) }
            return UIColor(red: 244 / 255, green: 242 / 255, blue: 241 / 255, alpha: 1)
        })
    static let budgetCard = Color(uiColor: .secondarySystemGroupedBackground)
    static let budgetInk = Color("PrimaryAmount")
    static let budgetMuted = Color("SupportingText")
    static let budgetNegative = Color("OverBudget")
    static let budgetPositive = Color(
        uiColor: UIColor { traits in
            if traits.userInterfaceStyle == .dark {
                return traits.accessibilityContrast == .high
                    ? UIColor(red: 0.69, green: 1, blue: 0.85, alpha: 1)
                    : UIColor(red: 0.4, green: 0.88, blue: 0.67, alpha: 1)
            }
            return traits.accessibilityContrast == .high
                ? UIColor(red: 0, green: 0.31, blue: 0.18, alpha: 1)
                : UIColor(red: 16 / 255, green: 116 / 255, blue: 82 / 255, alpha: 1)
        })
}

// Form labels can tint their icon to match a prominent button’s background.
// Keep the symbol and title together using the button’s foreground color.
struct BudgetActionLabel: View {
    let title: LocalizedStringKey
    let systemImage: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage).accessibilityHidden(true)
            Text(title)
        }
    }
}

private struct BudgetSurface: ViewModifier {
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var opaque
    let padding: CGFloat
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        content.padding(padding).background {
            shape.fill(Color.budgetCard)
                .shadow(color: .black.opacity(opaque ? 0 : scheme == .light ? 0.065 : 0.2), radius: 14, y: 4)
                .shadow(color: .black.opacity(opaque ? 0 : 0.06), radius: 1, y: 1)
            if contrast == .increased { shape.strokeBorder(Color.budgetMuted, lineWidth: 1) }
        }
    }
}

// A hidden system tab bar can swallow the outer TabView inset. Apply the measured
// custom bar clearance to the actual scroll content, including pushed directories.
private struct BudgetScrollClearance: ViewModifier {
    @Environment(\.budgetTabBarHeight) private var height
    let spacing: CGFloat
    func body(content: Content) -> some View {
        content.contentMargins(.bottom, height + spacing, for: .scrollContent)
    }
}

extension View {
    func budgetScrollClearance(_ spacing: CGFloat = 0) -> some View {
        modifier(BudgetScrollClearance(spacing: spacing))
    }

    /// Shared chrome for secondary lists and forms presented in a sheet or a navigation stack.
    func budgetPanel() -> some View {
        scrollContentBackground(.hidden)
            .tint(Color.accentColor)
            .background(Color.budgetCanvas)
            .listSectionSpacing(12)
            .contentMargins(.top, 10, for: .scrollContent)
            .budgetScrollClearance(24)
            .navigationBarTitleDisplayMode(.inline)
    }

    func budgetSurface(padding: CGFloat = 16) -> some View { modifier(BudgetSurface(padding: padding)) }

    @ViewBuilder func budgetGlass<S: Shape>(_ shape: S) -> some View {
        if #available(iOS 26, *) {
            glassEffect(.regular, in: shape)
        } else {
            background(.regularMaterial, in: shape)
                .overlay(shape.stroke(Color.budgetMuted.opacity(0.18)))
                .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
        }
    }
}

struct CardHeading: View {
    var title: String
    var icon: String
    var linked = false
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon).foregroundStyle(Color.budgetMuted).accessibilityHidden(true)
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
            Spacer(minLength: 0)
            if linked { CardControl(icon: "arrow.up.right") }
        }
        .frame(minHeight: 44).contentShape(Rectangle())
    }
}

struct CardControl: View {
    let icon: String
    var body: some View {
        Image(systemName: icon).font(.callout.weight(.medium)).foregroundStyle(Color.budgetMuted)
            .frame(width: 32, height: 32)
            .background(Color.budgetMuted.opacity(0.11), in: Circle())
            .accessibilityHidden(true)
    }
}

struct MenuDestination<Destination: View>: View {
    let title: String
    let detail: String
    let icon: String
    var tile: Color? = nil
    @ViewBuilder var destination: () -> Destination
    var body: some View {
        NavigationLink(destination: destination) {
            DestinationRow(title: title, detail: detail, icon: icon, tile: tile)
        }
        .buttonStyle(.plain).accessibilityLabel(title).accessibilityHint(detail)
    }
}

struct DestinationRow: View {
    let title: String
    let detail: String
    let icon: String
    var tile: Color? = nil

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: icon).font(.title3)
                .foregroundStyle(tile ?? Color.accentColor)
                .frame(width: 36, height: 36)
                .background((tile ?? .clear).opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(tile == nil ? .medium : .semibold)).foregroundStyle(.primary)
                Text(detail).font(.footnote).foregroundStyle(Color.budgetMuted)
            }.fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Image(systemName: "chevron.forward").font(.subheadline.bold()).foregroundStyle(.tertiary)
                .accessibilityHidden(true)
        }
        .padding(.vertical, 10).padding(.horizontal, 14).contentShape(Rectangle())
        .accessibilityElement(children: .ignore).accessibilityLabel(title).accessibilityHint(detail)
    }
}

/// Use the currency formatter's components so localized separators and
/// currencies with zero or three decimal places keep their usual meaning.
struct BalanceAmount: View {
    @Environment(BudgetStore.self) private var store
    let amount: Int
    let currency: String

    private var formatted: AttributedString {
        let language = preferenceValue(store, "language")
        let style = Decimal.FormatStyle.Currency(
            code: currency, locale: language.isEmpty ? .current : Locale(identifier: language))
        let format = preferenceValue(store, "currency") == "code" ? style.presentation(.isoCode) : style
        var value = units(amount, currency).formatted(format.attributed)
        for run in value.runs where run.numberPart == .fraction || run.numberSymbol == .decimalSeparator {
            value[run.range].font = Font.title3.bold()
            value[run.range].foregroundColor = Color.budgetMuted
        }
        return value
    }

    var body: some View {
        Text(formatted).font(.title.bold()).monospacedDigit().minimumScaleFactor(0.75).lineLimit(2)
    }
}
