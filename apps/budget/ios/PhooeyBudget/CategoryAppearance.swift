import SwiftUI

/// A saved choice takes precedence over name-based suggestions, even when
/// the saved choice comes from a parent. Color inherits independently.
struct CategoryAppearance {
    let id: String
    private let color: String?
    private let family: String
    private let automatic: Bool

    init(_ category: JSON, ancestors: [JSON] = []) {
        let chain = [category] + ancestors
        let saved = chain.lazy.map { $0["icon"].string }.first { !$0.isEmpty }
        let suggested = chain.lazy.compactMap { CategoryIcons.inferred[$0["name"].string.lowercased()] }.first
        id = saved ?? suggested ?? "other"
        automatic = saved == nil
        color = chain.lazy.map { $0["color"].string }.first { !$0.isEmpty }
        family = chain.last?["name"].string ?? ""
    }

    func tint(for option: String? = nil) -> Color {
        if let color, let tint = Ledger.color(color) { return tint }
        let key = option ?? id
        let useFamily = (key == "other" && option == nil && automatic)
            || CategoryIcons.byID[key]?.symbol.unicodeScalars.first?.properties.generalCategory == .privateUse
        let hex = useFamily && !family.isEmpty ? CategoryIcons.familyColor(family) : CategoryIcons.colors[key]
        return Ledger.color(hex ?? CategoryIcons.colors["other"] ?? "") ?? .accentColor
    }
}

extension BudgetStore {
    func categoryAppearance(_ item: JSON, on date: String? = nil, draft: Bool = false) -> CategoryAppearance {
        let day = date ?? planStart
        // The editor's draft parent can differ from its saved move history.
        var parent = draft ? item["parentId"].string : item.parent(on: day)
        var ancestors = [JSON]()
        while !parent.isEmpty && ancestors.count < 3 {
            let row = category(parent)
            guard !row.isNull else { break }
            ancestors.append(row)
            parent = row.parent(on: day)
        }
        return CategoryAppearance(item, ancestors: ancestors)
    }
}

struct CategoryIcon: View {
    @Environment(BudgetStore.self) private var store
    let category: JSON
    var size: CGFloat = 36
    var date: String? = nil

    var body: some View {
        CategoryBadge(appearance: store.categoryAppearance(category, on: date), size: size)
    }
}

struct CategoryBadge: View {
    var id: String? = nil
    let appearance: CategoryAppearance
    let size: CGFloat
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        let symbol = CategoryIcons.byID[id ?? appearance.id]?.symbol ?? CategoryIcons.byID["other"]?.symbol ?? "tag"
        let color = appearance.tint(for: id)
        let dark = scheme == .dark
        let ink = dark ? color.mix(with: .white, by: 0.55) : color
        LedgerGlyph(symbol: symbol, size: size * (symbol.hasPrefix("lucide:") ? 0.62 : 0.86))
            .frame(width: size, height: size)
            .foregroundStyle(contrast == .increased ? Color.primary : ink)
            .background(color.opacity(dark ? 0.26 : 0.13), in: RoundedRectangle(cornerRadius: size * 0.28))
            .accessibilityHidden(true)
    }
}
