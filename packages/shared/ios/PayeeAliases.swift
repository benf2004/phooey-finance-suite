import SwiftUI

// Existing aliases omit a mode and keep the product's original matching behavior.
struct PayeeAlias: Identifiable, Equatable {
    let id = UUID()
    var text: String
    var mode: String? = "contains"
    var label: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var key: String { label.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased() }
}

extension Array where Element == PayeeAlias {
    var labels: [String] { map(\.label).filter { !$0.isEmpty } }
    var modes: [String: String] {
        var values = [String: String]()
        for alias in self where !alias.label.isEmpty { values[alias.label] = alias.mode }
        return values
    }
    var hasDuplicate: Bool {
        var seen = Set<String>()
        return contains { !$0.key.isEmpty && !seen.insert($0.key).inserted }
    }
    mutating func addNames(_ names: [String], excluding: String) {
        var known = Set(map(\.key) + [PayeeAlias(text: excluding).key])
        for name in names {
            let row = PayeeAlias(text: name)
            if !row.key.isEmpty && known.insert(row.key).inserted { append(row) }
        }
    }
}

struct PayeeExample: View {
    let original: String
    let name: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(original).foregroundStyle(.secondary)
            Label(name, systemImage: "arrow.turn.down.right").fontWeight(.medium)
        }
        .font(.subheadline)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Bank name \(original) appears as \(name)")
    }
}

struct AliasEditor: View {
    let name: String
    @Binding var aliases: [PayeeAlias]
    let legacy: String
    let limit: Int
    @FocusState private var focus: UUID?
    var body: some View {
        let payee = name.trimmingCharacters(in: .whitespacesAndNewlines)
        Section {
            ForEach($aliases) { $alias in
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Picker("Match", selection: $alias.mode) {
                            Text("Contains").tag(String?.some("contains"))
                            Text("Starts with").tag(String?.some("starts"))
                            Text("Exact match").tag(String?.some("exact"))
                            if alias.mode == nil { Text(legacy).tag(String?.none) }
                        }
                        .pickerStyle(.menu).labelsHidden().frame(minHeight: 44)
                        Spacer()
                        Button("Remove \(alias.label.isEmpty ? "alias" : alias.label)", systemImage: "minus.circle", role: .destructive) {
                            aliases.removeAll { $0.id == alias.id }
                        }
                        .labelStyle(.iconOnly).buttonStyle(.borderless)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    TextField("Name on statement", text: $alias.text, axis: .vertical)
                        .focused($focus, equals: alias.id)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().frame(minHeight: 44)
                    if !alias.label.isEmpty && !payee.isEmpty && alias.label != payee {
                        Label(payee, systemImage: "arrow.turn.down.right")
                            .font(.subheadline.weight(.medium))
                            .accessibilityLabel("Appears as \(payee)")
                    }
                    if alias.mode != "exact", alias.mode != nil, !alias.key.isEmpty, alias.key.count < 4 {
                        Label("Short aliases can match unrelated payees.", systemImage: "exclamationmark.triangle")
                            .font(.footnote)
                    }
                }
            }
            if aliases.hasDuplicate { Text("Remove the duplicate alias.").foregroundStyle(.red) }
            Button("Add Alias", systemImage: "plus.circle") {
                let row = PayeeAlias(text: "")
                aliases.append(row)
                focus = row.id
            }
            .disabled(aliases.count >= limit)
        } header: {
            HStack(spacing: 4) {
                Text("Aliases")
                AliasHelp(legacy: aliases.contains(where: { $0.mode == nil }) ? legacy : nil)
            }
        }
    }
}

private struct AliasHelp: View {
    let legacy: String?
    @Environment(\.dynamicTypeSize) private var size
    @State private var open = false

    var body: some View {
        Button("How aliases work", systemImage: "info.circle") { open = true }
            .labelStyle(.iconOnly)
            .font(.body)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
            .popover(isPresented: $open) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack {
                            Text("How aliases work").font(.headline)
                            Spacer()
                            Button("Done") { open = false }.foregroundStyle(.tint).frame(minHeight: 44)
                        }
                        Text("An alias is a name your bank uses for a payee. The original stays on the transaction.")
                        Text("These examples all show as **Sample Café**.")
                        example("Contains", prefix: "ACH ", suffix: " 123")
                        example("Starts with", prefix: "", suffix: " 123")
                        example("Exact match", prefix: "", suffix: "")
                        if let legacy {
                            Text(legacy == "Bank prefix" ? "Bank prefix keeps the original whole-word prefix match." : "Bank match keeps the original match after bank name cleanup.")
                        }
                        Text("Case and extra spaces don’t matter. Exact wins, then starts with, then contains. Longer aliases break ties. Rules run next.")
                            .foregroundStyle(.secondary)
                    }
                    .font(.subheadline)
                    .textCase(nil)
                    .foregroundStyle(Color.primary, Color.secondary)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 12)
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(idealWidth: 335, idealHeight: 470)
                .presentationCompactAdaptation(size.isAccessibilitySize ? .sheet : .popover)
            }
    }

    private func example(_ mode: String, prefix: String, suffix: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(mode).fontWeight(.medium)
            Text("\(prefix)\(Text("SAMPLE CAFE").bold().foregroundStyle(Color.accentColor))\(suffix)")
        }.accessibilityElement(children: .combine)
    }
}

struct PayeeHistoryItem: Identifiable {
    var id: String
    var before: String
    var after: String
    var detail: String
    var tags = [String]()
}

// Track the user's choices independently of the current result set. A name can
// stop matching while typing, then return on the next preview.
struct HistorySelection {
    let limit: Int
    private(set) var ids = Set<String>()
    private var includeNew = true
    private var included = Set<String>()
    private var excluded = Set<String>()

    init(limit: Int) { self.limit = limit }

    mutating func refresh(_ candidates: [String]) {
        ids = Set(candidates.lazy.filter(included.contains).prefix(limit))
        if includeNew {
            for id in candidates {
                if ids.count == limit { break }
                if !excluded.contains(id) { ids.insert(id) }
            }
        }
    }

    mutating func selectAll(_ candidates: [String]) {
        self = HistorySelection(limit: limit)
        refresh(candidates)
    }

    mutating func clear() {
        self = HistorySelection(limit: limit)
        includeNew = false
    }

    mutating func toggle(_ id: String) {
        if ids.remove(id) != nil {
            included.remove(id)
            excluded.insert(id)
            if ids.isEmpty { includeNew = false }
        } else if ids.count < limit {
            excluded.remove(id)
            included.insert(id)
            ids.insert(id)
        }
    }
}

struct PayeeHistory: View {
    var matches: [PayeeHistoryItem]
    @Binding var selection: HistorySelection
    var applyingRule = false
    private var selected: Set<String> { selection.ids }
    var body: some View {
        Section {
            if matches.isEmpty {
                Text("No past transactions to update.").foregroundStyle(.secondary)
            } else {
                NavigationLink {
                    List {
                        Button(selected.isEmpty ? "Select \(min(matches.count, selection.limit))" : "Deselect All") {
                            if selected.isEmpty { selection.selectAll(matches.map(\.id)) }
                            else { selection.clear() }
                        }
                        if matches.count > selection.limit { Text("Choose up to \(selection.limit) transactions.") }
                        ForEach(matches) { row in
                            Button {
                                selection.toggle(row.id)
                            } label: {
                                HStack {
                                    Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 5) {
                                        if row.after.isEmpty {
                                            Text(row.before).font(.subheadline)
                                        } else {
                                            PayeeExample(original: row.before, name: row.after)
                                        }
                                        TagChips(names: row.tags)
                                        Text(row.detail).font(.footnote).foregroundStyle(.secondary)
                                    }.foregroundStyle(.primary)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }.accessibilityAddTraits(selected.contains(row.id) ? .isSelected : [])
                                .disabled(!selected.contains(row.id) && selected.count >= selection.limit)
                        }
                    }
                    .navigationTitle("Selected (\(selected.count))").navigationBarTitleDisplayMode(.inline)
                } label: {
                    LabeledContent("Review Matches", value: "\(selected.count) of \(matches.count)")
                }
                if !applyingRule {
                    Toggle("Future Only", isOn: Binding(
                        get: { selected.isEmpty },
                        set: { future in
                            if future { selection.clear() }
                            else { selection.selectAll(matches.map(\.id)) }
                        }))
                }
            }
        } header: {
            Text("Past transactions")
        } footer: {
            if matches.count > selection.limit {
                Text("Up to \(selection.limit) of the \(matches.count) matches can change at once.")
            } else if applyingRule { Text("Only the selected transactions will change.") }
            else if !matches.isEmpty {
                Text(selected.isEmpty ? "Past transactions will stay as they are." : "Saving updates the selected transactions too.")
            }
        }
    }
}


struct PayeeRecord: Identifiable {
    var id: String
    var name: String
    var aliases: [String] = []
    var defaults = ""
    var tags = [String]()
    var uses = 0
    var last = ""
    var lastUsedLabel = ""
    var saved = false
    var ignored = false
    var transactionNames: [String] = []
    var transactionIDs: [String] = []
    var transferOnly = false

    func matchedName(_ search: String) -> String? {
        guard !search.isEmpty, !name.localizedStandardContains(search) else { return nil }
        return aliases.first { $0.localizedStandardContains(search) }
            ?? transactionNames.first { $0.localizedStandardContains(search) }
    }

    var detail: String {
        var parts = [String]()
        if !saved { parts.append(ignored ? "Ignored" : "Unrecognized") }
        if uses > 0 { parts.append(uses == 1 ? "1 use" : "\(uses) uses") }
        if !last.isEmpty { parts.append(last) }
        if !aliases.isEmpty { parts.append(aliases.count == 1 ? "1 alias" : "\(aliases.count) aliases") }
        return parts.joined(separator: " · ")
    }
}

struct PayeeDirectory<Header: View, Icon: View>: View {
    let records: [PayeeRecord]
    let editable: Bool
    var showsTransactions = false
    @ViewBuilder let header: () -> Header
    @ViewBuilder let icon: (PayeeRecord) -> Icon
    let open: ([PayeeRecord]) -> Void
    let ignore: (PayeeRecord) -> Void
    @State private var search = ""
    @State private var choosing = false
    @State private var selection = Set<String>()
    @State private var selectedFilter: Filter?
    private var filter: Filter { selectedFilter ?? (showsTransactions ? .all : .saved) }
    @Environment(\.dynamicTypeSize) private var size
    private enum Filter: String, CaseIterable {
        case saved = "Saved", new = "Unrecognized", all = "All", ignored = "Ignored"
        func accepts(_ row: PayeeRecord) -> Bool {
            switch self {
            case .saved: return row.saved
            case .new: return !row.saved && !row.ignored
            case .all: return !row.ignored
            case .ignored: return row.ignored
            }
        }
    }

    var body: some View {
        let query = showsTransactions ? search.trimmingCharacters(in: .whitespacesAndNewlines) : search
        let includeIgnored = showsTransactions && filter == .all && !query.isEmpty
        let visible = records.filter { row in
            (includeIgnored || filter.accepts(row)) && (query.isEmpty || row.name.localizedStandardContains(query)
                || row.matchedName(query) != nil)
        }
        List {
            header()
            Picker("Show", selection: Binding(get: { filter }, set: { selectedFilter = $0 })) {
                ForEach(Filter.allCases, id: \.self) { option in
                    let count = option == .all && includeIgnored ? records.count : records.filter(option.accepts).count
                    Text("\(option.rawValue) (\(count))").tag(option)
                }
            }.pickerStyle(.menu).disabled(choosing)
            if filter == .saved && !choosing && search.isEmpty {
                let count = records.filter(Filter.new.accepts).count
                if count > 0 {
                    Button { selectedFilter = .new } label: {
                        Label("Review Unrecognized", systemImage: "person.crop.circle.badge.questionmark")
                    }.badge(count)
                }
            }
            if visible.isEmpty {
                if !search.isEmpty {
                    ContentUnavailableView.search(text: search)
                } else {
                    ContentUnavailableView(
                        filter == .new ? "No Unrecognized Names" : "No \(filter == .all ? "" : filter.rawValue + " ")Payees",
                        systemImage: "person.crop.circle",
                        description: Text(filter == .saved ? "Add a payee or choose Unrecognized to find names from transactions." : "Choose another filter to see more names."))
                }
            }
            ForEach(visible) { row in
                HStack(spacing: 12) {
                    Button {
                        if choosing {
                            if !selection.insert(row.id).inserted { selection.remove(row.id) }
                        } else { open([row]) }
                    } label: {
                        HStack(spacing: 12) {
                            if choosing {
                                Image(systemName: selection.contains(row.id) ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(.tint).accessibilityHidden(true)
                            } else if !size.isAccessibilitySize {
                                icon(row).accessibilityHidden(true)
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                Text(row.name).fontWeight(.medium)
                                if showsTransactions, let match = row.matchedName(query) {
                                    Text("Matched “\(match)”").font(.subheadline).foregroundStyle(.secondary)
                                }
                                let detail = showsTransactions && filter == .all && row.saved
                                    ? ["Saved", row.detail].filter { !$0.isEmpty }.joined(separator: " · ") : row.detail
                                if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(.secondary) }
                                if !row.lastUsedLabel.isEmpty {
                                    Text(row.lastUsedLabel).font(.footnote).foregroundStyle(.secondary)
                                }
                                if !row.defaults.isEmpty { Text(row.defaults).font(.footnote).foregroundStyle(.secondary) }
                                TagChips(names: row.tags)
                            }
                        }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(selection.contains(row.id) ? .isSelected : [])
                        .disabled(!showsTransactions && (!editable && !row.saved || row.ignored))
                    if !row.saved && editable && !choosing {
                        Menu {
                            if !row.ignored { Button("Set Up or Link", systemImage: "link") { open([row]) } }
                            Button(row.ignored ? "Restore" : "Ignore", systemImage: row.ignored ? "eye" : "eye.slash") {
                                ignore(row)
                            }
                        } label: {
                            Label("Options for \(row.name)", systemImage: "ellipsis.circle")
                                .labelStyle(.iconOnly).frame(width: 44, height: 44)
                        }
                    }
                }
            }
        }
        .searchable(text: $search,
                    placement: showsTransactions ? .navigationBarDrawer(displayMode: .always) : .automatic,
                    prompt: showsTransactions ? "Payee, alias or bank name" : "Payee or alias")
        .toolbar {
            if editable {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if filter == .new || filter == .saved {
                        Button(choosing ? "Cancel" : "Select") {
                            choosing.toggle()
                            selection = []
                        }.disabled(!choosing && visible.isEmpty)
                    }
                    if !choosing { Button("Add Payee", systemImage: "plus") { open([]) } }
                }
                if choosing {
                    ToolbarItem(placement: .bottomBar) {
                        Button(filter == .new ? "Link Names (\(selection.count))" : "Merge Payees (\(selection.count))") {
                            open(records.filter { selection.contains($0.id) })
                            choosing = false
                            selection = []
                        }.disabled(selection.count < (filter == .new ? 1 : 2))
                    }
                }
            }
        }
    }
}
