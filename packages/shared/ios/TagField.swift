import SwiftUI

enum TagNames {
    static func unique(_ names: [String]) -> [String] {
        var seen = Set<String>()
        return names.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
    }

    // A nil catalog is still loading. Defer ambiguous pasted lists until we can
    // tell whether the entire input is a single tag already stored in the ledger.
    static func additions(_ text: String, selected: [String], suggestions: [String]?) -> [String]? {
        let existing = Set(selected.map { $0.lowercased() })
        if existing.contains(text.lowercased()) { return [] }
        let separators = CharacterSet(charactersIn: ",\n\r")
        if suggestions == nil && text.rangeOfCharacter(from: separators) != nil { return nil }
        let suggestions = suggestions ?? []
        if let exact = suggestions.first(where: { $0.lowercased() == text.lowercased() }) { return [exact] }
        let names = unique(text.components(separatedBy: separators))
        return names.filter { !existing.contains($0.lowercased()) }.map { name in
            suggestions.first { $0.lowercased() == name.lowercased() } ?? name
        }
    }
}

struct TagField: View {
    var title = "Tags"
    @Binding var selection: [String]
    let source: TagSource
    @State private var choosing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { choosing = true } label: {
                HStack {
                    Text(title).foregroundStyle(.primary)
                    Spacer(minLength: 8)
                    HStack(spacing: 5) {
                        Image(systemName: "plus")
                        Text("Add")
                    }.foregroundStyle(.tint)
                }
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Choose \(title.lowercased())")
            TagChips(names: selection) { name in selection.removeAll { $0 == name } }
        }
        .sheet(isPresented: $choosing) { TagPicker(selection: $selection, source: source) }
    }
}

struct TagSource {
    let limit: Int
    let length: Int
    let load: @MainActor () async -> [String]
}

struct TagPicker: View {
    @Environment(\.dismiss) private var dismiss
    @Binding var selection: [String]
    let source: TagSource
    @State private var suggestions: [String]?
    @State private var query = ""
    @FocusState private var typing: Bool

    var body: some View {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let selected = Set(selection.map { $0.lowercased() })
        let matches = (suggestions ?? []).filter {
            !selected.contains($0.lowercased()) && (search.isEmpty || $0.localizedStandardContains(search))
        }
        let candidates = TagNames.additions(search, selected: selection, suggestions: suggestions)
        let additions = candidates ?? []
        let tooLong = additions.contains { $0.utf16.count > source.length }
        let full = selection.count >= source.limit
        let tooMany = selection.count + additions.count > source.limit
        let canAdd = !additions.isEmpty && !tooLong && !tooMany
        NavigationStack {
            List {
                Section {
                    HStack {
                        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                        TextField("Find or create a tag", text: $query)
                            .accessibilityIdentifier("tags.input")
                            .focused($typing).autocorrectionDisabled().textInputAutocapitalization(.never)
                            .submitLabel(.done)
                            .onSubmit { if canAdd { add(additions) } }
                        if !query.isEmpty {
                            Button { query = "" } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).accessibilityLabel("Clear")
                        }
                    }.frame(minHeight: 44)
                    if canAdd && !(additions.count == 1 && matches.contains(additions[0])) {
                        Button {
                            add(additions)
                        } label: {
                            Label(additions.count == 1 ? "Add “\(additions[0])”" : "Add \(additions.count) tags",
                                  systemImage: "plus.circle.fill")
                                .multilineTextAlignment(.leading)
                        }
                    }
                } footer: {
                    if full || tooMany { Text("Choose up to \(source.limit) tags.") }
                    else if tooLong { Text("Use up to \(source.length) characters per tag.") }
                    else if candidates == nil { Text("Checking saved tags…") }
                    else if !search.isEmpty && additions.isEmpty { Text("Already selected") }
                }
                if !selection.isEmpty {
                    Section("Selected") {
                        TagChips(names: selection) { name in selection.removeAll { $0 == name } }
                    }
                }
                if !matches.isEmpty {
                    Section("Suggestions") {
                        ForEach(matches, id: \.self) { name in
                            Button { add([name]) } label: {
                                HStack {
                                    Image(systemName: "tag").foregroundStyle(.secondary)
                                    Text(verbatim: name).foregroundStyle(.primary)
                                    Spacer()
                                    Image(systemName: "plus").foregroundStyle(.tint)
                                }
                                .frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).disabled(full)
                            .accessibilityLabel("Add \(name)")
                        }
                    }
                }
            }
            .listSectionSpacing(16)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Tags").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("tags.done")
                }
            }
            .task {
                let initial = selection
                let loaded = await source.load()
                let names = TagNames.unique(initial + selection + loaded)
                    .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
                suggestions = names
                if names.isEmpty { typing = true }
            }
        }
    }

    private func add(_ names: [String]) {
        selection += names
        if let suggestions { self.suggestions = TagNames.unique(suggestions + names) }
        query = ""
    }
}

extension View {
    func tagChipStyle(removable: Bool = false) -> some View {
        font(removable ? .subheadline.weight(.medium) : .footnote.weight(.medium))
            .foregroundStyle(.primary)
            .padding(.horizontal, removable ? 12 : 9).padding(.vertical, removable ? 7 : 4)
            .background(.tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

struct TagChips: View {
    let names: [String]
    var remove: ((String) -> Void)?

    var body: some View {
        if !names.isEmpty {
            TagFlow {
                ForEach(names, id: \.self) { name in
                    let chip = HStack(spacing: 6) {
                        Text(verbatim: name).lineLimit(nil).multilineTextAlignment(.leading)
                        if remove != nil {
                            Image(systemName: "xmark").font(.caption.bold()).foregroundStyle(.tint)
                        }
                    }
                    .tagChipStyle(removable: remove != nil)
                    .fixedSize(horizontal: false, vertical: true)
                    if let remove {
                        Button { remove(name) } label: {
                            chip.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Remove \(name)")
                    } else {
                        chip
                    }
                }
            }
        }
    }
}

// Keep whole tags together, allowing an unusually long name to wrap within its chip.
private struct TagFlow: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        layout(width: proposal.width ?? .infinity, subviews: subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let frames = layout(width: bounds.width, subviews: subviews).frames
        for (view, frame) in zip(subviews, frames) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                       proposal: ProposedViewSize(frame.size))
        }
    }

    private func layout(width: CGFloat, subviews: Subviews) -> (size: CGSize, frames: [CGRect]) {
        var frames = [CGRect]()
        var size = CGSize.zero
        var origin = CGPoint.zero
        for view in subviews {
            var item = view.sizeThatFits(.unspecified)
            if item.width > width { item = view.sizeThatFits(.init(width: width, height: nil)) }
            if origin.x > 0 && origin.x + item.width > width {
                origin = CGPoint(x: 0, y: size.height + 6)
            }
            let frame = CGRect(origin: origin, size: item)
            frames.append(frame)
            size.width = max(size.width, frame.maxX)
            size.height = max(size.height, frame.maxY)
            origin.x = frame.maxX + 8
        }
        return (size, frames)
    }
}
