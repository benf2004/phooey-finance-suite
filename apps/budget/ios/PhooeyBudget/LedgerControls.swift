import SwiftUI

extension JSON {
    static func strings(_ values: String...) -> JSON { .array(values.map(JSON.string)) }

    var valuedAccount: Bool { ["real_asset", "vehicle"].contains(self["kind"].string) }
    var cashAccount: Bool { ["general", "cash", "checking", "savings"].contains(self["kind"].string) }
    var creditAccount: Bool { ["credit", "overdraft"].contains(self["kind"].string) }
    var budgetAccount: Bool {
        !valuedAccount && !["bonus", "insurance", "investment", "crypto"].contains(self["kind"].string)
    }
}

enum Ledger {
    static let accountGroups = [
        ("Everyday money", ["general", "cash", "checking", "savings"]),
        ("Credit", ["credit", "overdraft"]),
        ("Other holdings", ["bonus", "insurance", "investment", "crypto"]),
        ("Things you own", ["real_asset", "vehicle"]),
        ("Loans", ["loan"])
    ]
    static let kinds = [
        "general": "General", "cash": "Cash", "checking": "Checking account", "savings": "Saving account",
        "credit": "Credit card", "overdraft": "Overdraft", "bonus": "Bonus", "insurance": "Insurance",
        "investment": "Investment", "crypto": "Crypto", "real_asset": "Asset", "vehicle": "Vehicle",
        "asset": "Other asset", "loan": "Loan"
    ]
    static let accountSymbols = [
        "general": "wallet.bifold.fill", "checking": "building.columns.fill", "savings": "banknote.fill",
        "overdraft": "creditcard.fill", "bonus": "gift.fill", "insurance": "shield.fill",
        "investment": "chart.line.uptrend.xyaxis", "crypto": "bitcoinsign.circle.fill",
        "real_asset": "house.fill", "vehicle": "car.fill",
        "cash": "wallet.bifold.fill", "credit": "creditcard.fill", "asset": "building.columns.fill", "loan": "percent",
    ]
    static let accountColors: [String: Color] = ["cash": .blue, "credit": .purple, "asset": .teal, "loan": .orange]
    static func color(_ hex: String) -> Color? {
        guard hex.count == 7, let rgb = Int(hex.dropFirst(), radix: 16) else { return nil }
        return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }
    static func hex(_ color: Color) -> String {
        var r: CGFloat = 0
        var g: CGFloat = 0
        var b: CGFloat = 0
        var a: CGFloat = 0
        UIColor(color).getRed(&r, green: &g, blue: &b, alpha: &a)
        return "#" + [r, g, b].map { String(format: "%02X", Int((min(1, max(0, $0)) * 255).rounded())) }.joined()
    }
}

extension String {
    var ledgerTrim: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct LedgerSymbol: View {
    var icon: String
    var color: Color
    var initials = ""
    @Environment(\.colorSchemeContrast) private var contrast
    var compact = false
    @ScaledMetric private var regularSize = 36.0
    var body: some View {
        let size = compact ? 26.0 : regularSize
        Group {
            if initials.isEmpty {
                LedgerGlyph(symbol: icon, size: size * 0.56).font(compact ? .footnote.weight(.medium) : .body.weight(.medium))
            } else {
                Text(initials.prefix(3)).font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.6)
            }
        }
        .frame(width: size, height: size)
        .foregroundStyle(contrast == .increased ? Color.primary : color)
        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: size * 0.31))
        .accessibilityHidden(true)
    }
}

struct LedgerFieldLabel: View {
    let title: String
    var symbol: String = ""
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        HStack(spacing: 10) {
            if !symbol.isEmpty && !size.isAccessibilitySize {
                Image(systemName: symbol)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.tint)
                    .frame(width: 32, height: 32)
                    .background(Color.accentColor.opacity(0.11), in: RoundedRectangle(cornerRadius: 9))
                    .accessibilityHidden(true)
            }
            Text(title).foregroundStyle(Color.budgetInk)
        }
    }
}

struct LedgerField: View {
    @Environment(\.dynamicTypeSize) private var size
    let title: String
    @Binding var value: String
    var hint = ""
    var keyboard: UIKeyboardType = .default
    var symbol: String
    init(
        _ title: String, _ value: Binding<String>, hint: String = "", keyboard: UIKeyboardType = .default,
        symbol: String = ""
    ) {
        self.title = title
        _value = value
        self.hint = hint
        self.keyboard = keyboard
        self.symbol = symbol
    }
    var body: some View {
        let layout = size >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: 8))
        layout {
            LedgerFieldLabel(title: title, symbol: symbol)
                .layoutPriority(1)
                .accessibilityHidden(true)
            TextField(title, text: $value, prompt: Text(hint).foregroundColor(Color.budgetMuted))
                .accessibilityLabel(title)
                .multilineTextAlignment(size >= .xxLarge ? .leading : .trailing)
                .frame(minWidth: 44, minHeight: 44)
                .keyboardType(keyboard)
                .autocorrectionDisabled()
                .textInputAutocapitalization(keyboard == .URL ? .never : .sentences)
        }
    }
}

struct LedgerOption: Identifiable {
    let id: String
    let title: String
    var subtitle = ""
    var icon = ""
    var tint = Color.accentColor
    init(_ id: String, _ title: String, _ subtitle: String = "", icon: String = "", tint: Color = .accentColor) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.icon = icon
        self.tint = tint
    }
}

struct LedgerChooser: View {
    @Environment(\.dynamicTypeSize) private var size
    var title: String
    @Binding var selection: String
    var choices: [LedgerOption]
    var empty = "None"
    var allowEmpty = true
    var symbol = ""
    var create: ((String) -> Void)?
    var alwaysSearch = false
    var badge = ""
    @State private var expanded = false

    private var selected: String {
        choices.first { $0.id == selection }?.title ?? (selection.isEmpty ? empty : "Unavailable")
    }

    var body: some View {
        if !alwaysSearch && create == nil && choices.count <= 4 {
            if (choices.isEmpty && selection.isEmpty) ||
                (!allowEmpty && choices.count == 1 && choices.first?.id == selection) {
                summary.accessibilityElement(children: .combine)
            } else {
                Button { expanded.toggle() } label: {
                    HStack {
                        summary
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            .font(.footnote.weight(.semibold)).foregroundStyle(Color.budgetMuted)
                    }.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(title)
                .accessibilityValue(selected)
                .accessibilityHint(expanded ? "Collapse choices" : "Show choices")
                if expanded {
                    options(search: "") { expanded = false }
                }
            }
        } else {
            NavigationLink {
                ChoiceList(chooser: self)
            } label: {
                summary
            }.accessibilityLabel(title).accessibilityValue(selected)
        }
    }

    private var summary: some View {
        HStack(spacing: 12) {
            if !symbol.isEmpty && !size.isAccessibilitySize {
                LedgerSymbol(icon: symbol, color: .accentColor)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.caption.weight(.medium)).foregroundStyle(Color.budgetMuted)
                Text(selected)
                    .foregroundStyle(selection.isEmpty ? Color.budgetMuted : Color.budgetInk)
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }
            if !badge.isEmpty && !size.isAccessibilitySize {
                Spacer(minLength: 0)
                Text(badge).font(.caption2.bold()).foregroundStyle(Color.budgetMuted)
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Color.budgetMuted.opacity(0.35)))
            }
        }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    }

    private struct ChoiceList: View {
        @Environment(\.dismiss) private var dismiss
        let chooser: LedgerChooser
        @State private var search = ""

        var body: some View {
            List {
                chooser.options(search: search.ledgerTrim) { dismiss() }
            }
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .navigationTitle(chooser.title)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always))
        }
    }

    @ViewBuilder private func options(search: String, finish: @escaping () -> Void) -> some View {
        let visible = search.isEmpty ? choices : choices.filter {
            ($0.title + " " + $0.subtitle).localizedCaseInsensitiveContains(search)
        }
        if allowEmpty && search.isEmpty { option(LedgerOption("", empty), finish: finish) }
        if let create, !search.isEmpty, !choices.contains(where: { $0.title.lowercased() == search.lowercased() }) {
            Button {
                create(search)
                finish()
            } label: {
                Label("Add “\(search)”", systemImage: "plus.circle.fill")
            }
        } else if visible.isEmpty && !search.isEmpty {
            ContentUnavailableView.search(text: search)
        }
        ForEach(visible) { option($0, finish: finish) }
    }

    private func option(_ choice: LedgerOption, finish: @escaping () -> Void) -> some View {
        Button {
            selection = choice.id
            finish()
        } label: {
            HStack(spacing: 12) {
                if !choice.icon.isEmpty { LedgerSymbol(icon: choice.icon, color: choice.tint) }
                VStack(alignment: .leading) {
                    Text(choice.title)
                    if !choice.subtitle.isEmpty {
                        Text(choice.subtitle).font(.subheadline).foregroundStyle(.secondary)
                            .lineLimit(alwaysSearch ? 2 : nil)
                    }
                }
                Spacer()
                if selection == choice.id { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selection == choice.id ? .isSelected : [])
    }
}

extension JSON {
    var ledgerText: String { array.map(\.string).joined(separator: ", ") }
    var ledgerType: String {
        self["type"].string == "expense" && self["amount"].int > 0 ? "refund" : self["type"].string
    }
    var bankEntry: Bool {
        !self["providerId"].string.isEmpty || self["source"].string == "simplefin"
    }
    func canPostDetached(in account: JSON) -> Bool {
        bankEntry && self["pending"].bool && self["paymentId"].isNull && self["transferId"].isNull
            && !account.id.isEmpty && account.id == self["accountId"].string
            && account["providerId"].string.isEmpty && !account["archived"].bool
    }
    var ledgerOption: LedgerOption {
        let kind = self["kind"].string
        return LedgerOption(
            id, self["name"].string, self["currency"].string,
            icon: Ledger.accountSymbols[kind] ?? "wallet.bifold.fill",
            tint: Ledger.accountColors[kind] ?? .accentColor)
    }
    mutating func ledgerSet(_ key: String, _ text: String) {
        if text.ledgerTrim.isEmpty { remove(key) } else { self[key] = .string(text.ledgerTrim) }
    }
    func parent(on date: String) -> String {
        let moves = self["moves"].array
        guard !moves.isEmpty else { return self["parentId"].string }
        return moves.last(where: { $0["from"].string <= date })?["parentId"].string ?? ""
    }
}

extension Ledger {
    static func categories(_ list: [JSON], date: String, except: String = "") -> [LedgerOption] {
        var byID = [String: JSON]()
        for c in list { byID[c.id] = c }
        return list.compactMap { category -> LedgerOption? in
            guard !category["archived"].bool && category.id != except else { return nil }
            let name = category["name"].string
            var ancestors = [JSON]()
            var current = category
            for _ in 0..<3 {
                guard let parent = byID[current.parent(on: date)] else { break }
                if parent.id == except { return nil }
                ancestors.append(parent)
                current = parent
            }
            let path = ancestors.reversed().map { $0["name"].string }.joined(separator: " › ")
            let appearance = CategoryAppearance(category, ancestors: ancestors)
            let icon = CategoryIcons.byID[appearance.id]?.symbol ?? "tag.fill"
            return LedgerOption(category.id, name, path, icon: icon, tint: appearance.tint())
        }.sorted { ($0.subtitle + $0.title).localizedStandardCompare($1.subtitle + $1.title) == .orderedAscending }
    }
    static let currencies: [LedgerOption] = Locale.Currency.isoCurrencies.map {
        LedgerOption($0.identifier, $0.identifier, Locale.current.localizedString(forCurrencyCode: $0.identifier) ?? "")
    }.sorted { $0.id < $1.id }
    static func amount(_ value: String, currency: String, signed: Bool = false) throws -> Int {
        guard let units = minorUnits(value.ledgerTrim, currency),
            (-1_000_000_000_000...1_000_000_000_000).contains(units),
            signed || units > 0
        else {
            throw BudgetFailure(
                signed ? "Enter a valid amount in \(currency)." : "Enter a positive amount in \(currency).")
        }
        return units
    }
}

extension Binding where Value == JSON {
    func ledgerTags(_ key: String = "tags") -> Binding<[String]> {
        Binding<[String]>(
            get: { wrappedValue[key].array.map(\.string) },
            set: { wrappedValue[key] = .array($0.map(JSON.string)) })
    }
    func ledgerString(_ key: String) -> Binding<String> {
        Binding<String>(
            get: { wrappedValue[key].string },
            set: {
                if $0.isEmpty { wrappedValue.remove(key) } else { wrappedValue[key] = .string($0) }
            })
    }
    func ledgerBool(_ key: String) -> Binding<Bool> {
        Binding<Bool>(get: { wrappedValue[key].bool }, set: { wrappedValue[key] = .bool($0) })
    }
    func ledgerDate(_ key: String, fallback: String) -> Binding<Date> {
        Binding<Date>(
            get: {
                dayDate(wrappedValue[key].string.isEmpty ? fallback : wrappedValue[key].string)
            }, set: { wrappedValue[key] = .string(isoDay($0)) })
    }
}

/// Only allow a draft to advance to a newer revision when the inputs it
/// depends on are unchanged. Acknowledging the review never submits a command.
struct DraftSnapshot {
    let scope: String
    let revision: JSON
    let dependencies: JSON
    let summary: String

    func canResume(with latest: DraftSnapshot) -> Bool {
        scope == latest.scope && !dependencies.isNull && dependencies == latest.dependencies
    }
}

struct DraftReview: View {
    @Environment(BudgetStore.self) private var store
    let original: DraftSnapshot
    let latest: DraftSnapshot
    let resume: () -> Void

    var body: some View {
        Section {
            Label("Budget changed", systemImage: "exclamationmark.triangle")
            DisclosureGroup("Review Changes") {
                LabeledContent("When opened", value: original.summary)
                LabeledContent("Now", value: latest.summary)
                if original.canResume(with: latest) {
                    Text("The records this draft uses are unchanged. Check the amounts again before saving.")
                    Button("Keep Draft and Review", action: resume).disabled(!store.planWritable)
                } else {
                    Text("The underlying records changed. Copy any details you need before closing and reopening this form.")
                }
            }
        }
    }
}

/// Present from the form, not a transient toolbar host. The host can be
/// replaced when a keyboard or a compact navigation bar changes the layout.
private struct DraftCancellation: ViewModifier {
    let modified: Bool
    let saving: Bool
    let discard: () -> Void
    @State private var confirming = false

    func body(content: Content) -> some View {
        content
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        if modified { confirming = true } else { discard() }
                    }.disabled(saving)
                }
            }
            .alert("Discard your changes?", isPresented: $confirming) {
                Button("Discard Changes", role: .destructive, action: discard)
                Button("Keep Editing", role: .cancel) {}
            }
    }
}

extension View {
    func draftCancellation(modified: Bool, saving: Bool = false, discard: @escaping () -> Void) -> some View {
        modifier(DraftCancellation(modified: modified, saving: saving, discard: discard))
    }
}

struct LedgerForm<Content: View>: View {
    @Environment(\.verticalSizeClass) private var height
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var saving = false
    @State private var originalRevision: JSON?
    @State private var originalScope: String?
    @State private var snapshot: DraftSnapshot?
    let title: String
    var label = "Save"
    var bottomConfirmation = false
    var disabled = false
    var onlineOnly = true
    var checkRevision = true
    @State private var keyboardVisible = false
    var keyboardDone = false
    var embedded = false
    var headerTint = Color.clear
    var review: (() -> DraftSnapshot)? = nil
    var modified = false
    var draft: JSON? = nil
    @State private var baseline: JSON?
    private var hasChanges: Bool { modified || (baseline != nil && baseline != draft) }
    private var stale: Bool {
        checkRevision && !saving && originalRevision != nil && originalRevision != store.data["revision"]
    }
    let action: @MainActor () async throws -> Void
    @ViewBuilder let content: () -> Content
    var body: some View {
        Group {
            if embedded { form } else { NavigationStack { form } }
        }.interactiveDismissDisabled(saving || hasChanges)
    }

    private var confirmButton: some View {
        Button {
            guard !saving, !stale, originalScope == store.scope else { return }
            let revision = store.data["revision"]
            saving = true
            Task {
                defer { saving = false }
                guard originalScope == store.scope, revision == store.data["revision"] else { return }
                do {
                    try await action()
                    dismiss()
                } catch { self.error = error.localizedDescription }
            }
        } label: {
            Text(label).frame(maxWidth: bottomConfirmation ? .infinity : nil)
        }
        .disabled(
            disabled || stale || saving || store.busy || !store.canEdit || (onlineOnly && !store.online))
    }

    private var form: some View {
        Form {
            if stale, let snapshot, let review {
                let latest = review()
                DraftReview(original: snapshot, latest: latest) {
                    guard latest.revision == store.data["revision"], snapshot.canResume(with: latest),
                          store.scope == latest.scope, store.planWritable else { return }
                    self.snapshot = latest
                    originalRevision = latest.revision
                }.id(latest.revision)
            } else if stale {
                Section {
                    Label("Budget changed. Reopen to review the latest values.", systemImage: "exclamationmark.triangle")
                }
            } else if onlineOnly && !store.online {
                Section { Label("Reconnect to save changes.", systemImage: "wifi.slash") }
            }
            content()
        }
        .onChange(of: draft, initial: true) { _, value in
            if baseline == nil { baseline = value }
        }
        .onAppear {
            if originalRevision == nil {
                originalScope = store.scope
                originalRevision = store.data["revision"]
                snapshot = review?()
            }
        }
        .onChange(of: store.scope) { dismiss() }
        .scrollContentBackground(.hidden)
        .background {
            LinearGradient(stops: [.init(color: headerTint.opacity(0.13), location: 0), .init(color: .clear, location: 0.32)],
                           startPoint: .top, endPoint: .bottom)
                .background(Color.budgetCanvas).ignoresSafeArea()
        }
        .listSectionSpacing(12)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.budgetCanvas, for: .navigationBar)
        .toolbarBackground(height == .compact ? .visible : .automatic, for: .navigationBar)
        // SwiftUI's keyboard accessory can request a non-finite frame on iOS 26.
        // Keep the dismiss action inside the form's keyboard-adjusted safe area.
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
            if note.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false { keyboardVisible = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardVisible = false
        }
        .onDisappear { keyboardVisible = false }
        .safeAreaInset(edge: .bottom, alignment: .trailing, spacing: 0) {
            if bottomConfirmation {
                confirmButton
                    .buttonStyle(.borderedProminent).controlSize(.large).tint(Color.budgetAction)
                    .frame(maxWidth: .infinity).padding(.horizontal, 16).padding(.vertical, 10)
                    .background(.bar)
            } else if keyboardDone && keyboardVisible {
                Button("Done") {
                    UIApplication.shared.sendAction(
                        #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
                .buttonStyle(.bordered).controlSize(.large)
                .accessibilityIdentifier("ledger.dismissKeyboard")
                .padding(.horizontal, 16).padding(.bottom, 4)
            }
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if !bottomConfirmation {
                    confirmButton.buttonStyle(.borderedProminent).tint(Color.budgetAction)
                }
            }
        }
        .disabled(saving)
        .draftCancellation(modified: hasChanges, saving: saving) { dismiss() }
        .ledgerError($error)
    }
}

extension View {
    func ledgerError(_ error: Binding<String?>) -> some View {
        alert(
            "Couldn’t Save",
            isPresented: Binding(
                get: { error.wrappedValue != nil },
                set: {
                    if !$0 { error.wrappedValue = nil }
                })
        ) {
            Button("OK") { error.wrappedValue = nil }
        } message: {
            Text(error.wrappedValue ?? "")
        }
    }
}
