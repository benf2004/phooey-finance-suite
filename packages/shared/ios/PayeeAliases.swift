import SwiftUI

// Existing aliases omit a mode and keep the product's original matching behavior.
struct PayeeAlias: Identifiable, Equatable {
    let id = UUID()
    var text: String
    var mode: String? = "contains"
    var label: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var key: String { label.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased() }
    var example: String {
        switch mode {
        case "contains": return "ACH \(label) 123"
        case "starts": return "\(label) 123"
        default: return label
        }
    }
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
                    TextField("Bank name", text: $alias.text, axis: .vertical)
                        .focused($focus, equals: alias.id)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().frame(minHeight: 44)
                    if !alias.label.isEmpty && !name.isEmpty {
                        PayeeExample(original: alias.example, name: name)
                    }
                    if alias.mode != "exact", alias.mode != nil, !alias.key.isEmpty, alias.key.count < 4 {
                        Label("Short aliases can match unrelated payees.", systemImage: "exclamationmark.triangle")
                            .font(.footnote)
                    }
                }
            }
            if aliases.hasDuplicate { Text("Remove the duplicate alias.").foregroundStyle(.red) }
            if aliases.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Example").font(.caption).foregroundStyle(.secondary)
                    PayeeExample(original: "ROBINHOOD CCB", name: "Robinhood")
                }
            }
            Button("Add Alias", systemImage: "plus.circle") {
                let row = PayeeAlias(text: "")
                aliases.append(row)
                focus = row.id
            }
            .disabled(aliases.count >= limit)
            DisclosureGroup("How aliases work") {
                Text("“Contains” finds the words anywhere. “Starts with” checks the beginning. “Exact match” checks the whole name. Capitalization and extra spaces don’t matter.")
                Text("An exact match wins, then a prefix, then a contains match. Longer aliases win within each group. Rules run after aliases.")
                if aliases.contains(where: { $0.mode == nil }) {
                    Text(legacy == "Bank prefix" ? "Bank prefix keeps the original whole-word prefix match." : "Bank match keeps the original match after the bank name is cleaned up.")
                }
            }.font(.subheadline)
        } header: {
            Text("Aliases · Names your bank uses")
        } footer: {
            Text("The original bank name stays on the transaction.")
        }
    }
}

struct PayeeHistoryItem: Identifiable {
    var id: String
    var before: String
    var after: String
    var detail: String
}

struct PayeeHistory: View {
    var matches: [PayeeHistoryItem]
    @Binding var selected: Set<String>
    var limit: Int
    var applyingRule = false
    var body: some View {
        Section {
            if matches.isEmpty {
                Text("No past transactions to update.").foregroundStyle(.secondary)
            } else {
                NavigationLink {
                    List {
                        Button(selected.isEmpty ? "Select \(min(matches.count, limit))" : "Deselect All") {
                            selected = selected.isEmpty ? Set(matches.prefix(limit).map(\.id)) : []
                        }
                        if matches.count > limit { Text("Choose up to \(limit) transactions.") }
                        ForEach(matches) { row in
                            Button {
                                if !selected.insert(row.id).inserted { selected.remove(row.id) }
                            } label: {
                                HStack {
                                    Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 5) {
                                        PayeeExample(original: row.before, name: row.after)
                                        Text(row.detail).font(.footnote).foregroundStyle(.secondary)
                                    }.foregroundStyle(.primary)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }.accessibilityAddTraits(selected.contains(row.id) ? .isSelected : [])
                                .disabled(!selected.contains(row.id) && selected.count >= limit)
                        }
                    }
                    .navigationTitle("Selected (\(selected.count))").navigationBarTitleDisplayMode(.inline)
                } label: {
                    LabeledContent("Review Matches", value: "\(selected.count) of \(matches.count)")
                }
                if !selected.isEmpty && !applyingRule { Button("Future Only") { selected = [] } }
            }
        } header: {
            Text("Past transactions")
        } footer: {
            if applyingRule { Text("Only the selected transactions will change.") }
            else { Text(selected.isEmpty ? "Only future transactions will use these changes." : "Saving updates the selected transactions too.") }
        }
    }
}

struct PayeeRecord: Identifiable {
    var id: String
    var name: String
    var aliases: [String] = []
    var defaults = ""
    var uses = 0
    var last = ""
    var saved = false
    var ignored = false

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
    @ViewBuilder let header: () -> Header
    @ViewBuilder let icon: (PayeeRecord) -> Icon
    let open: ([PayeeRecord]) -> Void
    let ignore: (PayeeRecord) -> Void
    @State private var search = ""
    @State private var choosing = false
    @State private var selection = Set<String>()
    @State private var filter: Filter = .saved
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
        let visible = records.filter { row in
            filter.accepts(row) && (search.isEmpty || row.name.localizedStandardContains(search)
                || row.aliases.contains { $0.localizedStandardContains(search) })
        }
        List {
            header()
            Picker("Show", selection: $filter) {
                ForEach(Filter.allCases, id: \.self) { option in
                    Text("\(option.rawValue) (\(records.filter(option.accepts).count))").tag(option)
                }
            }.pickerStyle(.menu).disabled(choosing)
            if filter == .saved && !choosing && search.isEmpty {
                let count = records.filter(Filter.new.accepts).count
                if count > 0 {
                    Button { filter = .new } label: {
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
                                if !row.detail.isEmpty { Text(row.detail).font(.subheadline).foregroundStyle(.secondary) }
                                if !row.defaults.isEmpty { Text(row.defaults).font(.footnote).foregroundStyle(.secondary) }
                            }
                        }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(selection.contains(row.id) ? .isSelected : [])
                        .disabled(!editable && !row.saved || row.ignored)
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
        .searchable(text: $search, prompt: "Payee or alias")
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
