import SwiftUI

// Token entry remains available even where paid signup is unavailable.
private struct SimpleFINSetupLink: View {
    var body: some View {
        StorefrontPurchase(.simpleFIN) { url in
            if let url {
                Link("Create Setup Token", destination: url)
            } else {
                Text("Enter a setup token from your existing SimpleFIN account.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }
}

struct BankConnections: View {
    @Environment(BudgetStore.self) private var store
    @State private var revision = 0

    var body: some View {
        List {
            if !store.online {
                ContentUnavailableView(
                    "You’re Offline", systemImage: "wifi.slash", description: Text("Reconnect to check for updates."))
            } else {
                SimpleFINConnection(statusVersion: revision)
            }
        }
        .budgetPanel().navigationTitle("Bank Connections")
        .refreshable { revision += 1 }
    }
}

private struct ProviderHistory: View {
    @Environment(BudgetStore.self) private var store
    let status: String
    let connectionError: String
    let revision: Int
    let updateStatus: () async -> Void
    @State private var jobs: [JSON] = []
    @State private var refresh = 0
    @State private var issue: String?
    @State private var resuming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            LabeledContent("Status", value: status)
            if let latest = jobs.first {
                Divider()
                jobRow(latest, latest: true)
            }
            if let issue {
                Text(issue).foregroundStyle(.secondary)
                Button("Retry History") { refresh += 1 }
            }
        }.task(id: "\(store.scope)-\(revision)-\(refresh)") { await monitor() }
    }

    private func jobRow(_ job: JSON, latest: Bool) -> some View {
        let error = job["error"].string
        let status = job["status"].string
        let waiting = job["retryAt"].int > 0
        let label = waiting ? "Waiting" : (status == "complete" && !error.isEmpty ? "Partial" : status.capitalized)
        return VStack(alignment: .leading, spacing: 6) {
            LabeledContent(latest ? "Latest Sync" : "Sync", value: label)
            Text(settingsDate(job["updated"])).font(.subheadline).foregroundStyle(Color("SupportingText"))
            if status == "syncing" || status == "running" {
                let batches = job["totalBatches"].int > 1
                let total = job[batches ? "totalBatches" : "total"].int
                let done = job[batches ? "completedBatches" : "processed"].int
                if total > 0 {
                    ProgressView(value: Double(min(total, max(0, done))), total: Double(total))
                        .accessibilityLabel("Sync progress")
                }
            }
            if (status == "running" || status == "syncing") && job["totalBatches"].int > 1 {
                Text("\(job["completedBatches"].int) of \(job["totalBatches"].int) batches complete · \(job["processed"].int) rows processed")
                    .font(.subheadline).monospacedDigit()
            } else if (status == "running" || status == "syncing") && job["total"].int > 0 {
                Text("\(job["processed"].int) of \(job["total"].int) records").font(.subheadline).monospacedDigit()
            }
            if !error.isEmpty && (!latest || error != connectionError) { Label(error, systemImage: "exclamationmark.triangle").font(.subheadline) }
            if waiting {
                Text("Budget will retry automatically at \(settingsDate(job["retryAt"])).").font(.subheadline)
            }
            if store.isOwner && ["paused", "failed"].contains(status) {
                Button("Resume Sync") { Task { await resume(job.id) } }.buttonStyle(.bordered).controlSize(.large).disabled(resuming)
            }
        }.padding(.vertical, 4)
    }

    private func monitor() async {
        guard store.online else { return }
        issue = nil
        do {
            repeat {
                let updated = try await store.request("/jobs?kind=sync")["jobs"].array
                try Task.checkCancellation()
                let changed = jobs != updated
                let running = updated.contains { ["running", "queued"].contains($0["status"].string) }
                jobs = updated
                if changed {
                    if !running { await updateStatus() }
                    await store.refresh()
                }
                if !running { return }
                let wait = (updated.first?["retryAt"].double ?? 0) - Date().timeIntervalSince1970
                try await Task.sleep(for: .seconds(max(3, min(wait, 60))))
            } while !Task.isCancelled
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    private func resume(_ id: String) async {
        resuming = true
        defer { resuming = false }
        do {
            _ = try await store.request("/jobs/\(id)/resume", method: "POST", body: [:])
            await updateStatus()
            refresh += 1
        } catch { issue = error.localizedDescription }
    }
}

private struct SimpleFINConnection: View {
    @Environment(BudgetStore.self) private var store
    let statusVersion: Int
    @State private var revision = 0
    @State private var current: JSON = .null
    @State private var token = ""
    @State private var revealToken = false
    @State private var issue: String?
    @State private var busy = false
    @State private var managing = false
    @State private var disconnecting = false

    var body: some View {
        connection
        if current["connected"].bool && store.isOwner {
            syncControls.disabled(busy || !store.online)
        }
    }

    private var connection: some View {
        Section {
            if current.isNull {
                if issue == nil { ProgressView("Checking connection") }
            } else if current["connected"].bool {
                ProviderHistory(
                    status: current["status"].string.capitalized, connectionError: current["error"].string,
                    revision: revision + statusVersion, updateStatus: load
                )
                .id(current["generation"])
                if let last = lastSync {
                    LabeledContent("Last Sync", value: last.formatted(date: .abbreviated, time: .shortened))
                }
                if !current["error"].string.isEmpty { Label(current["error"].string, systemImage: "exclamationmark.triangle").foregroundStyle(Color.budgetNegative) }
            } else if !store.isOwner {
                Text("Ask the owner to connect SimpleFIN.").foregroundStyle(.secondary)
            } else {
                SimpleFINSetupLink()
                if !store.server.isHosted {
                    Text("Budget sends your SimpleFIN credentials to \(store.server.base).")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                HStack {
                    Group {
                        if revealToken { TextField("SimpleFIN Setup Token", text: $token) }
                        else { SecureField("SimpleFIN Setup Token", text: $token) }
                    }.textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button(revealToken ? "Hide token" : "Show token", systemImage: revealToken ? "eye.slash" : "eye") {
                        revealToken.toggle()
                    }.labelStyle(.iconOnly).buttonStyle(.borderless).frame(width: 44, height: 44)
                }
                Button("Connect SimpleFIN") {
                    let secret = token.trimmingCharacters(in: .whitespacesAndNewlines)
                    token = ""
                    revealToken = false
                    Task { await mutate("", payload: ["token": .string(secret)], manage: true) }
                }.disabled(token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || token.count > 8000)
            }
            if busy { ProgressView() }
            if let issue {
                Label(issue, systemImage: "exclamationmark.triangle").foregroundStyle(Color.budgetNegative)
                Button("Check Status", systemImage: "arrow.clockwise") { Task { await load() } }
            }
        } header: {
            Label("SimpleFIN", systemImage: "building.columns")
        } footer: {
            if !current.isNull && !current["connected"].bool && store.isOwner {
                VStack(alignment: .leading, spacing: 4) {
                    Text("SimpleFIN bills separately. Choose which accounts to sync after connecting.")
                    Link(destination: URL(string: "https://docs.phooey.foo/simplefin/#3-create-a-setup-token")!) {
                        Label("How to get a setup token", systemImage: "arrow.up.right.square")
                            .font(.subheadline).frame(minHeight: 44)
                    }.accessibilityIdentifier("bank.tokenHelp")
                }
            }
        }
        .disabled(busy || !store.online)
        .task(id: statusVersion) { await load() }
        .sheet(isPresented: $managing) {
            BankSelection(initial: current, store: store) {
                Task {
                    await load()
                    revision += 1
                }
            }
        }
        .alert("Disconnect SimpleFIN?", isPresented: $disconnecting) {
            Button("Disconnect", role: .destructive) { Task { await mutate("", payload: nil) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Imports stay in Budget. Also disconnect in SimpleFIN to revoke access.")
        }
    }

    @ViewBuilder private var syncControls: some View {
        let selected = !current["selected"].array.isEmpty
        let hours = current["syncHoursUtc"].array.map(\.int)
        if selected && hours.count == 2 {
            Section("Sync Schedule") {
                let twice = hours[0] != hours[1]
                Picker("Sync", selection: Binding(
                    get: { twice },
                    set: { value in saveSchedule([hours[0], value ? (hours[0] + 12) % 24 : hours[0]]) }
                )) {
                    Text("Once daily").tag(false)
                    Text("Twice daily").tag(true)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("bank.frequency")
                schedulePicker(0, hours, twice).id(twice)
                if twice { schedulePicker(1, hours, twice) }
            }
        }
        Section {
            if selected {
                Button("Sync Now", systemImage: "arrow.clockwise") {
                    Task { await mutate("/refresh", payload: [:]) }
                }.disabled(current["status"].string == "syncing")
            }
            Button(selected ? "Manage Accounts" : "Choose Accounts", systemImage: "checklist") {
                managing = true
            }
            Link(destination: store.webPage("connections")) {
                Label("Sync history on the web", systemImage: "arrow.up.right.square")
            }
        }
        Section {
            Button("Disconnect SimpleFIN", systemImage: "bolt.slash", role: .destructive) {
                disconnecting = true
            }
        }
    }

    private func saveSchedule(_ hours: [Int]) {
        let payload: JSON = ["generation": current["generation"], "syncHoursUtc": .array(hours.map(JSON.int))]
        Task { await mutate("/schedule", payload: payload) }
    }

    private func schedulePicker(_ index: Int, _ hours: [Int], _ twice: Bool) -> some View {
        let midnight = floor(Date().timeIntervalSince1970 / 86400) * 86400
        return Picker(twice ? (index == 0 ? "First Sync" : "Second Sync") : "Sync Time", selection: Binding(
            get: { hours[index] },
            set: { value in
                var next = hours
                next[index] = value
                saveSchedule(twice ? next : [value, value])
            }
        )) {
            ForEach(0..<24, id: \.self) { hour in
                if !twice || hour != hours[1 - index] {
                    Text(Date(timeIntervalSince1970: midnight + Double(hour * 3600)), style: .time).tag(hour)
                }
            }
        }
        .accessibilityIdentifier(twice ? "bank.time.\(index)" : "bank.time")
    }

    private var lastSync: Date? { syncDate(current["lastSuccess"].string) }

    private func load() async {
        guard !busy else { return }
        issue = nil
        do {
            let status = try await store.request("/connection")
            if !busy && !Task.isCancelled { current = status }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    private func mutate(_ path: String, payload: JSON?, manage: Bool = false) async {
        guard !busy, store.isOwner, store.server.isHosted else { return }
        let scope = store.scope
        busy = true
        issue = nil
        defer { busy = false }
        do {
            let status = try await store.request(
                "/connection" + path, method: payload == nil ? "DELETE" : "POST", body: payload)
            if !status["jobId"].isNull { current = try await store.request("/connection") } else { current = status }
            managing = manage
            revision += 1
        } catch {
            issue = error.localizedDescription
            if scope == store.scope, let status = try? await store.request("/connection") { current = status }
        }
    }
}

private struct BankSelection: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let onSave: () -> Void
    @State private var selected: Set<String>
    @State private var links: [String: String]
    @State private var status: JSON
    @State private var start: Date
    @State private var issue: String?
    @State private var busy = false
    @State private var confirm = false

    init(initial: JSON, store: BudgetStore, onSave: @escaping () -> Void) {
        self.onSave = onSave
        _status = State(initialValue: initial)
        let options = initial["accounts"].array
        _selected = State(initialValue: Set(initial["selected"].array.map(\.string)).intersection(options.map(\.id)))
        // An unimported account has a reserved ID but no picker option yet.
        let destinations = Set(store.data["accounts"].array.map(\.id))
        var mappings = initial["mappings"].object.mapValues(\.string).filter { destinations.contains($0.value) }
        for account in store.data["accounts"].array where !account["providerId"].string.isEmpty {
            mappings[account["providerId"].string] = account.id
        }
        _links = State(initialValue: mappings)
        let first = initial["firstDay"].string
        _start = State(initialValue: dayDate(first.isEmpty ? shifted(store.today, by: -90) : first))
    }

    private var duplicates: Bool {
        let destinations = selected.compactMap { links[$0] }.filter { !$0.isEmpty }
        return Set(destinations).count < destinations.count
    }
    private var removed: Int {
        Set(status["selected"].array.map(\.string)).subtracting(selected).count
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker(
                        "Import From", selection: $start, in: dayDate("1970-01-03")...dayDate(store.today),
                        displayedComponents: .date)
                    Button("Refresh Accounts", systemImage: "arrow.clockwise") {
                        Task { await update(discover: true) }
                    }
                } footer: {
                    Text(
                        "Choose an existing account to keep its history."
                    )
                }
                Link(destination: store.webPage("connections")) {
                    Label("Map accounts on the web", systemImage: "arrow.up.right.square")
                }
                Section("SimpleFIN") {
                    if status["accounts"].array.isEmpty {
                        Text("No accounts found. Check bank permissions and refresh.").foregroundStyle(
                            .secondary)
                    }
                    ForEach(status["accounts"].array) { account in
                        choice(account)
                    }
                }
                Section {
                    if removed > 0 {
                        Text(
                            "^[\(removed) account](inflect: true) will stop syncing. Transactions stay in Budget."
                        )
                    }
                    if duplicates {
                        Text("Choose a separate destination for each account.").foregroundStyle(.red)
                    }
                    if let issue { Text(issue).foregroundStyle(.red) }
                    if busy { ProgressView() }
                }
            }
            .disabled(busy || !store.online)
            .budgetPanel().navigationTitle("Choose Accounts")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        if removed > 0 { confirm = true } else { Task { await update() } }
                    }.disabled(busy || duplicates || !store.online || !store.isOwner)
                }
            }
            .interactiveDismissDisabled(busy)
            .alert("Stop syncing deselected accounts?", isPresented: $confirm) {
                Button("Save Selection") { Task { await update() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Past transactions stay in Budget.")
            }
        }
    }

    @ViewBuilder private func choice(_ account: JSON) -> some View {
        let id = account.id
        let currency = account["currency"].string
        let known = store.data["accounts"].array.first { $0["providerId"].string == id }
        VStack(alignment: .leading, spacing: 6) {
            Toggle(
                isOn: Binding(
                    get: { selected.contains(id) },
                    set: { active in
                        if active { selected.insert(id) } else { selected.remove(id) }
                    })
            ) {
                VStack(alignment: .leading) {
                    Text(account["name"].string.isEmpty ? "Bank Account" : account["name"].string)
                    Text("\(account["institution"].string) · \(currency)").font(.subheadline).foregroundStyle(
                        .secondary)
                }
            }
            if selected.contains(id) {
                if let known {
                    LabeledContent("Linked to", value: known["name"].string)
                } else {
                    Picker("Import Into", selection: Binding(get: { links[id] ?? "" }, set: { links[id] = $0 })) {
                        Text("New Account").tag("")
                        ForEach(
                            store.data["accounts"].array.filter {
                                !$0.valuedAccount && $0["currency"].string == currency && !$0["archived"].bool
                                    && !selected.contains($0["providerId"].string)
                            }
                        ) { target in
                            Text(target["name"].string).tag(target.id)
                        }
                    }
                }
            }
        }
    }

    private func update(discover: Bool = false) async {
        guard !busy, store.isOwner else { return }
        busy = true
        issue = nil
        defer { busy = false }
        do {
            if discover {
                status = try await store.request("/connection/discover", method: "POST", body: [:])
                selected.formIntersection(status["accounts"].array.map(\.id))
                for account in store.data["accounts"].array where !account["providerId"].string.isEmpty {
                    links[account["providerId"].string] = account.id
                }
            } else {
                let mapping = links.filter { selected.contains($0.key) }.mapValues(JSON.string)
                _ = try await store.request(
                    "/connection/select", method: "POST",
                    body: [
                        "generation": status["generation"], "start": .string(isoDay(start)),
                        "accountIds": .array(selected.sorted().map(JSON.string)), "mapping": .object(mapping),
                    ])
                onSave()
                dismiss()
            }
        } catch { issue = error.localizedDescription }
    }
}


// SimpleFIN exposes job progress for the connection, not a separate success time for each account.
struct BankSyncScreen: View {
    @Environment(BudgetStore.self) private var store
    @State private var connection: JSON = .null
    @State private var job: JSON = .null
    @State private var issue: String?
    @State private var requesting = false
    @State private var reload = 0
    @State private var managing = false

    private var running: Bool {
        requesting || ["running", "queued", "syncing"].contains(job["status"].string)
            || connection["status"] == "syncing"
    }
    private var problem: String {
        if let issue { return issue }
        if !connection["error"].string.isEmpty { return connection["error"].string }
        return job["error"].string
    }
    private var accounts: [JSON] {
        let linked = store.data["accounts"].array.filter { !$0["providerId"].string.isEmpty }
        if !store.isOwner { return linked }
        return connection["selected"].array.map { id in
            linked.first { $0["providerId"] == id }
                ?? connection["accounts"].array.first { $0["id"] == id }
                ?? ["id": id, "name": "Bank account"]
        }
    }
    private var results: [JSON] { connection["syncResults"].array }
    private var missing: [JSON] { results.filter { $0["status"] == "missing" } }

    private func providerID(_ account: JSON) -> String {
        account["providerId"].string.isEmpty ? account.id : account["providerId"].string
    }
    private var title: String {
        if running { return "Syncing with SimpleFIN" }
        if let first = missing.first {
            if missing.count > 1 { return "\(missing.count) accounts didn’t sync" }
            let name = accounts.first { providerID($0) == first.id }?["name"].string ?? ""
            return name.isEmpty ? "1 account didn’t sync" : "\(name) didn’t sync"
        }
        if !problem.isEmpty { return "Sync needs attention" }
        if !connection["connected"].bool { return "Connect SimpleFIN" }
        if accounts.isEmpty { return "Choose accounts to sync" }
        return "SimpleFIN connected"
    }
    private var lastSync: Date? { syncDate(connection["lastSuccess"].string) }
    private var summary: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                let warning = !problem.isEmpty || !missing.isEmpty
                let tint: Color = running ? .accentColor : warning ? .orange : .budgetPositive
                Image(systemName: running ? "arrow.triangle.2.circlepath" : warning ? "exclamationmark.icloud" :
                        connection["connected"].bool ? "checkmark.icloud" : "icloud")
                    .font(.title2).foregroundStyle(tint)
                    .frame(width: 48, height: 48).background(tint.opacity(0.12), in: Circle())
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.headline)
                    if !running && !results.isEmpty {
                        let count = results.filter { $0["status"] == "synced" }.count
                        Text("\(count) of \(results.count) \(results.count == 1 ? "account" : "accounts") synced")
                            .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                    if let last = lastSync {
                        Text("Last successful sync \(last.formatted(.relative(presentation: .numeric)))")
                            .font(.footnote).foregroundStyle(Color.budgetMuted)
                    } else if !connection.isNull && !connection["connected"].bool {
                        Text("Import bank transactions into Budget.").font(.footnote).foregroundStyle(Color.budgetMuted)
                    }
                }
                Spacer(minLength: 0)
            }
            if running {
                let batches = job["totalBatches"].int > 1
                let total = job[batches ? "totalBatches" : "total"].int
                let done = job[batches ? "completedBatches" : "processed"].int
                if total > 0 {
                    ProgressView(value: Double(min(total, max(0, done))), total: Double(total))
                    Text("\(done) of \(total) \(batches ? "batches" : "records")").font(.footnote)
                } else { ProgressView().frame(maxWidth: .infinity) }
            }
            if !problem.isEmpty && (issue != nil || (missing.isEmpty && !running)) {
                Text(problem).font(.subheadline).foregroundStyle(Color.budgetNegative)
            }
        }.budgetSurface()
    }

    private func syncRow(_ item: JSON) -> some View {
        let id = providerID(item)
        let result = results.first { $0.id == id } ?? .null
        let missing = result["status"] == "missing"
        return HStack(spacing: 12) {
            Image(systemName: "building.columns.fill").foregroundStyle(.tint)
            VStack(alignment: .leading, spacing: 3) {
                Text(item["name"].string).lineLimit(2)
                if missing && !running {
                    Text("SimpleFIN didn’t return usable data for this account.")
                        .font(.caption).foregroundStyle(Color.budgetMuted)
                }
            }
            Spacer(minLength: 4)
            Group {
                if running {
                    ProgressView().controlSize(.small)
                    Text("Syncing…")
                } else if missing {
                    Label("Failed", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                } else if result["status"] == "synced" && result["at"].int > 0 {
                    Label {
                        Text("Synced \(Date(timeIntervalSince1970: result["at"].double), style: .time)")
                            .foregroundStyle(Color.budgetMuted)
                    } icon: { Image(systemName: "checkmark.circle").foregroundStyle(Color.budgetPositive) }
                } else {
                    Label("Linked", systemImage: "link").foregroundStyle(Color.budgetMuted)
                }
            }.font(.footnote)
        }.padding(.vertical, 6).frame(minHeight: 48)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if connection.isNull && issue == nil {
                    ProgressView("Checking SimpleFIN").frame(maxWidth: .infinity)
                } else {
                    summary
                    if !accounts.isEmpty {
                        Text("ACCOUNTS").font(.caption.weight(.semibold)).foregroundStyle(Color.budgetMuted)
                        VStack(spacing: 0) {
                            ForEach(accounts) { item in
                                syncRow(item)
                                if item.id != accounts.last?.id { Divider() }
                            }
                        }.budgetSurface()
                    }
                    if !store.entries.isEmpty {
                        NavigationLink { PendingPurchases() } label: {
                            Label("Sync Queue", systemImage: "tray.full").frame(maxWidth: .infinity, minHeight: 44)
                        }
                    }
                }
            }.padding(.horizontal, 20).padding(.vertical, 6).frame(maxWidth: 640).frame(maxWidth: .infinity)
        }
        .background(Color.budgetCanvas)
        .safeAreaInset(edge: .bottom) {
            if !connection.isNull || issue != nil {
                VStack(spacing: 10) {
                    if store.isOwner && connection["connected"].bool && !accounts.isEmpty {
                        Button { sync() } label: { Text("Sync now").frame(maxWidth: .infinity, minHeight: 28) }
                            .buttonStyle(.borderedProminent).controlSize(.large)
                            .disabled(running || !store.online || store.busy)
                    }
                    Button { managing = true } label: {
                        Text("Manage connections").frame(maxWidth: .infinity, minHeight: 28)
                    }.buttonStyle(.bordered).controlSize(.large).tint(Color.accentColor)
                }.padding(.horizontal, 20).padding(.vertical, 10)
                    .frame(maxWidth: 640).frame(maxWidth: .infinity).background(.bar)
            }
        }
        .navigationTitle("Bank sync").navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $managing) { BankConnections() }
        .onChange(of: managing) { if !managing { reload += 1 } }
        .refreshable { reload += 1 }
        .task(id: reload) {
            let scope = store.scope
            do {
                repeat {
                    let status = try await store.request("/connection")
                    let latest: JSON = status["connected"].bool
                        ? try await store.request("/jobs?kind=sync")["jobs"].array.first ?? .null : .null
                    try Task.checkCancellation()
                    guard scope == store.scope else { return }
                    let finished = running
                    connection = status
                    job = latest
                    issue = nil
                    if !running {
                        if finished || reload > 0 { await store.refresh() }
                        return
                    }
                    try await Task.sleep(for: .seconds(3))
                } while !Task.isCancelled
            } catch { if !Task.isCancelled { issue = error.localizedDescription } }
        }
    }

    private func sync() {
        guard store.isOwner, store.server.isHosted, store.online, !running else { return }
        requesting = true
        issue = nil
        Task {
            defer { requesting = false }
            do {
                _ = try await store.request("/connection/refresh", method: "POST", body: [:])
                reload += 1
            } catch { issue = error.localizedDescription }
        }
    }
}

private func syncDate(_ raw: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: raw) ?? (try? Date(raw, strategy: .iso8601))
}
