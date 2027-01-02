import SwiftUI

private let accessNames = [
    "budget:read": "Read household records",
    "transactions:write": "Edit transactions",
    "categories:write": "Edit categories",
    "rules:write": "Edit payees and rules",
    "targets:write": "Edit budget limits",
    "schedules:write": "Edit scheduled payments",
]

struct AssistantConnections: View {
    @Environment(BudgetStore.self) private var store
    @State private var status: JSON = .null
    @State private var message: String?
    @State private var busy = false
    @State private var revoke: JSON?

    var body: some View {
        List {
            if !store.online {
                ContentUnavailableView(
                    "You’re Offline", systemImage: "wifi.slash",
                    description: Text("Reconnect to check access."))
            } else {
                if let message {
                    Section {
                        Text(message).foregroundStyle(.secondary)
                        Button("Refresh") { Task { await reload() } }
                    }
                }
                if status.isNull && busy { ProgressView("Loading connections") }
                Section {
                    ForEach(status["grants"].array) { item in
                        DisclosureGroup(item["label"].string) {
                            ForEach(item["scopes"].string.split(separator: " ").map(String.init), id: \.self) { scope in
                                Label(accessNames[scope] ?? scope, systemImage: "checkmark")
                            }
                            LabeledContent("Expires", value: settingsDate(item["expires"]))
                            if !item["last_used"].isNull {
                                LabeledContent("Last Used", value: settingsDate(item["last_used"]))
                            }
                            Button("Revoke Access", role: .destructive) { revoke = item }
                        }
                    }
                    if !status.isNull && status["grants"].array.isEmpty {
                        HStack(spacing: 12) {
                            LedgerSymbol(icon: "lock.shield.fill", color: .accentColor)
                            Text("No assistants have access.").font(.body.weight(.medium))
                        }.padding(.vertical, 6)
                    }
                } header: {
                    Text("Connections")
                } footer: {
                    Text(
                        "Access is limited to \(store.data["settings"]["name"].string)."
                    )
                }
                .disabled(busy)
                Link(destination: store.webPage("connections")) {
                    Label("Setup and activity on the web", systemImage: "arrow.up.right.square")
                }
            }
        }
        .budgetPanel().navigationTitle("Connected Assistants")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: store.online) { await reload() }
        .refreshable { await reload() }
        .alert(
            "Revoke Access?", isPresented: Binding(get: { revoke != nil }, set: { if !$0 { revoke = nil } }),
            presenting: revoke
        ) { item in
            Button("Revoke", role: .destructive) { Task { await reload(removing: item.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { item in
            Text("\(item["label"].string) loses access to this household immediately.")
        }
    }

    private func reload(removing id: String? = nil) async {
        guard !busy && store.online else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            if let id {
                _ = try await store.request(
                    "/connections", method: "POST", body: ["action": "revoke", "id": .string(id)])
            }
            status = try await store.request("/connections")
        } catch { if !Task.isCancelled { message = error.localizedDescription } }
    }
}
