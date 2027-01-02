import Foundation
import SwiftUI

@MainActor
func preferenceKey(_ store: BudgetStore, _ field: String) -> String {
    "prefs.\(store.scope).\(field)"
}

@MainActor
func preferenceValue(_ store: BudgetStore, _ field: String) -> String {
    UserDefaults.standard.string(forKey: preferenceKey(store, field)) ?? ""
}

@MainActor
func hostedAccountURL(_ store: BudgetStore) -> URL? {
    guard store.session["hosted"].bool else { return nil }
    let configured = store.session["accountUrl"].string
    let legacy = store.session["portal"].string
    let suffix = store.session["budgetOnly"].bool ? "/cloud/signup/budget-email" : "/cloud/account"
    let raw = configured.isEmpty ? (legacy.isEmpty ? BudgetServer.hostedAccountOrigin : legacy) + suffix : configured
    guard let url = URL(string: raw), url.scheme == "https",
        ["account.phooey.foo", "finance.phooey.foo"].contains(url.host ?? ""),
        url.user == nil, url.password == nil, url.port == nil
    else { return nil }
    return url
}

struct HouseholdSettings: View {
    @State private var leaving = false
    @State private var securing = false
    @Environment(\.budgetPreferenceRevision) private var revision
    @Environment(BudgetStore.self) private var store

    var body: some View {
        List {
            if store.server.isHosted {
                Section {
                    NavigationLink { MyAccount() } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(store.session["name"].string).font(.headline)
                            if !store.session["email"].string.isEmpty {
                                Text(store.session["email"].string).font(.subheadline).foregroundStyle(Color.budgetMuted)
                            }
                        }.padding(.vertical, 4)
                    }.accessibilityLabel("My Account").accessibilityValue(store.session["name"].string)
                }
            }
            Section {
                let _ = revision
                NavigationLink { CurrentReminders() } label: {
                    Label("Notifications", systemImage: "tray.fill")
                }.badge(deviceReminders(store).count + visibleActivity(store).count)
            }
            Section("Account") {
                Button { securing = true } label: {
                    HStack {
                        Label {
                            Text("Security").foregroundStyle(Color.budgetInk)
                        } icon: {
                            Image(systemName: "checkmark.shield.fill").symbolRenderingMode(.monochrome)
                                .foregroundStyle(Color.accentColor)
                        }
                        Spacer()
                        Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.tertiary)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
                NavigationLink { ReminderPreferences() } label: { Label("Notification settings", systemImage: "bell.fill") }
                    .accessibilityIdentifier("settings.notifications")
                if store.server.isHosted && !store.session["budgetOnly"].bool {
                    NavigationLink { PhooeyAccount(subscriptionOnly: true) } label: {
                        Label("Plan & billing", systemImage: "creditcard.fill")
                    }.disabled(!store.online)
                }
            }
            .listRowSeparator(.hidden)
            Section("Preferences") {
                NavigationLink { AppearanceSettings() } label: {
                    Label("Appearance", systemImage: "circle.lefthalf.filled")
                }
                NavigationLink { PersonalPreferences(page: .region) } label: {
                    Label("Region", systemImage: "globe")
                }
                NavigationLink { PersonalPreferences(page: .transactions) } label: {
                    Label("Transactions & budgets", systemImage: "arrow.left.arrow.right.square.fill")
                }
                NavigationLink { WidgetSettings() } label: {
                    Label("Widgets", systemImage: "rectangle.3.group.fill")
                }
            }.listRowSeparator(.hidden)
            Section("Money setup") {
                MoneySetupLinks()
            }.listRowSeparator(.hidden)
            Section {
                NavigationLink { HouseholdProfile(initial: store.data["settings"]) } label: {
                    Label(store.data["settings"]["name"].string, systemImage: "house.fill")
                }.accessibilityValue(store.household["role"].string.capitalized)
                NavigationLink { HouseholdSharing() } label: { Label("Members", systemImage: "person.2.fill") }
                NavigationLink { PendingPurchases() } label: { Label("Sync Queue", systemImage: "icloud.fill") }
                    .badge(store.queuedCount)
                if store.session["households"].array.count > 1 {
                    Menu("Switch Household", systemImage: "house.fill") {
                        ForEach(store.session["households"].array) { home in
                            Button(home["name"].string, systemImage: store.household.id == home.id ? "checkmark" : "house") {
                                Task { await store.refresh(home.id) }
                            }
                        }
                    }.disabled(!store.online || store.busy)
                }
            } header: { Text("Household") } footer: {
                if !store.online { Text("Reconnect to manage your household and services.") }
            }.listRowSeparator(.hidden)
            Section {
                NavigationLink { AboutBudget() } label: { Label("About Budget", systemImage: "info.circle.fill") }
            }
            Section {
                Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    leaving = true
                }.disabled(store.busy)
            }
        }
        .budgetPanel()
        .confirmationDialog("Sign out and clear local data?", isPresented: $leaving, titleVisibility: .visible) {
            Button("Sign Out", role: .destructive) { Task { await store.signOut() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            if store.queuedCount > 0 { Text("Unsynced entries in all your households will be lost.") }
        }
        .sheet(isPresented: $securing) {
            DeviceSecurity()
        }
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct AboutBudget: View {
    @Environment(BudgetStore.self) private var store

    var body: some View {
        List {
            Section {
                HStack(spacing: 12) {
                    Image("PhooeyMark").resizable().scaledToFit().frame(width: 58)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Phooey Budget").font(.headline)
                        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
                        Text("Version \(version)").font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                }.padding(.vertical, 8)
                if !store.server.isHosted {
                    LabeledContent("Budget Server", value: store.server.base).textSelection(.enabled)
                }
            }
            Section {
                Link(destination: URL(string: "https://github.com/benf2004/phooey-finance")!) {
                    Label("Source Code", systemImage: "chevron.left.forwardslash.chevron.right")
                }
                Link(destination: URL(string: store.server.base + "/LICENSE.txt")!) {
                    Label("License", systemImage: "doc.text")
                }
            }
        }.budgetPanel().navigationTitle("About Budget")
    }
}

extension BudgetStore {
    func webPage(_ page: String) -> URL {
        var components = URLComponents(string: server.base + "/")!
        if session["householdWebLinks"].bool {
            switch page {
            case "danger", "data":
                components.fragment = "settings?household=\(household.id)&section=\(page)"
            default:
                components.fragment = "\(page)?household=\(household.id)"
            }
        } else {
            components.fragment = page
        }
        return components.url!
    }
}

struct CompactRowsToggle: View {
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0

    var body: some View {
        let _ = revision
        Toggle("Compact Rows", systemImage: "rectangle.compress.vertical", isOn: Binding {
            preferenceValue(store, "density") == "compact"
        } set: { enabled in
            UserDefaults.standard.set(enabled ? "compact" : "", forKey: preferenceKey(store, "density"))
            revision &+= 1
        })
    }
}

private struct AppearanceSettings: View {
    @AppStorage("budgetAppearance") private var appearance = "system"

    var body: some View {
        List {
            Section("Theme") {
                ForEach(["system", "light", "dark"], id: \.self) { theme in
                    Button {
                        appearance = theme
                    } label: {
                        HStack {
                            Text(theme.capitalized).foregroundStyle(Color.budgetInk)
                            Spacer()
                            if theme == appearance {
                                Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.accentColor)
                            }
                        }.frame(maxWidth: .infinity).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(appearance == theme ? .isSelected : [])
                }
            }
            Section("Lists") { CompactRowsToggle() }
        }.budgetPanel().navigationTitle("Appearance")
    }
}

private struct PersonalPreferences: View {
    enum Page: String { case region = "Region", transactions = "Transactions & budgets" }
    let page: Page
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0

    private func value(_ key: String) -> Binding<String> {
        Binding {
            _ = revision
            return preferenceValue(store, key)
        } set: { newValue in
            UserDefaults.standard.set(newValue, forKey: preferenceKey(store, key))
            revision &+= 1
        }
    }

    var body: some View {
        Form {
            if page == .region {
                Section("Format") {
                    Picker("Dates & numbers", selection: value("language")) {
                        Text("Device default").tag("")
                        ForEach(["en-US", "en-GB", "de-DE", "fr-FR", "es-ES", "ja-JP"], id: \.self) { language in
                            Text(Locale.current.localizedString(forIdentifier: language) ?? language).tag(language)
                        }
                    }
                    Picker("Currency display", selection: value("currency")) {
                        Text("Symbol").tag("")
                        Text("Currency code").tag("code")
                    }
                }
                Section {
                    let language = value("language").wrappedValue
                    let locale = language.isEmpty ? Locale.current : Locale(identifier: language)
                    LabeledContent("Date", value: dayDate(store.today).formatted(.dateTime.month(.wide).day().year().locale(locale)))
                    LabeledContent("Amount", value: store.money(minorUnits("1234", store.currency) ?? 0))
                        .monospacedDigit()
                } header: { Text("Preview") } footer: {
                    Text("These formats apply on this device. Your household’s planning currency stays the same.")
                }
            } else {
                Section {
                    Picker("Default Account", selection: value("account")) {
                        Text("First Available").tag("")
                        ForEach(store.data["accounts"].array.filter { !$0.valuedAccount && !$0["archived"].bool }) { account in
                            Text("\(account["name"].string) · \(account["currency"].string)").tag(account.id)
                        }
                        let selected = preferenceValue(store, "account")
                        if !selected.isEmpty && (store.account(selected).isNull || store.account(selected)["archived"].bool)
                        {
                            Text("Unavailable").tag(selected)
                        }
                    }
                    Picker("Payment Method", selection: value("payment")) {
                        Text("Ask Each Time").tag("")
                        Text("Cash").tag("Cash")
                        Text("Card").tag("Card")
                        Text("Direct Debit").tag("Direct debit")
                    }
                } header: { Text("New transactions") } footer: {
                    Text("Defaults are saved on this device for this household.")
                }
                if store.canEdit {
                    Section("Budget") {
                        NavigationLink { PlanConfiguration() } label: {
                            Label("Budget settings", systemImage: "calendar")
                        }
                    }
                }
            }
        }.budgetPanel().navigationTitle(page.rawValue)
    }
}

private struct HouseholdProfile: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let initial: JSON
    @State private var draft: JSON
    @State private var alert: String?
    @State private var saving = false

    init(initial: JSON) {
        self.initial = initial
        _draft = State(initialValue: initial)
    }

    private func field(_ key: String) -> Binding<String> {
        Binding(get: { draft[key].string }, set: { draft[key] = .string($0) })
    }
    private var locked: Bool {
        ["targets", "overrides", "bills", "goals", "funding", "envelopes", "projects"]
            .contains { !store.data[$0].array.isEmpty }
    }
    private var zones: [String] {
        Array(Set(TimeZone.knownTimeZoneIdentifiers + ["UTC", draft["timeZone"].string])).sorted()
    }
    private var currencies: [String] {
        Array(Set(Locale.Currency.isoCurrencies.map(\.identifier) + [draft["currency"].string])).sorted()
    }

    var body: some View {
        Form {
            Section {
                HStack(spacing: 12) {
                    LedgerSymbol(icon: "house.fill", color: .accentColor)
                    TextField("Household Name", text: field("name")).textContentType(.name)
                        .font(.body.weight(.semibold))
                }.padding(.vertical, 4)
                LedgerChooser(title: "Time Zone", selection: field("timeZone"),
                    choices: zones.map { LedgerOption($0, $0.replacingOccurrences(of: "_", with: " ")) },
                    allowEmpty: false, alwaysSearch: true)
                if locked {
                    LabeledContent("Planning Currency", value: draft["currency"].string)
                } else {
                    LedgerChooser(title: "Planning Currency", selection: field("currency"),
                        choices: currencies.map { LedgerOption($0, $0, Locale.current.localizedString(forCurrencyCode: $0) ?? "") },
                        allowEmpty: false, alwaysSearch: true)
                }
            } footer: {
                if locked { Text("Existing plans use this currency.") }
            }.disabled(!store.canEdit || saving || !store.online)
            if store.canEdit && draft != initial {
                Section {
                    Button("Save Changes") {
                        Task {
                            saving = true
                            defer { saving = false }
                            do {
                                guard initial == store.data["settings"] else {
                                    throw BudgetFailure(
                                        "Household settings changed. Reopen to review.")
                                }
                                try await store.save(["kind": "settings", "value": draft])
                                dismiss()
                            } catch { alert = error.localizedDescription }
                        }
                    }
                    .disabled(
                        saving || !store.online || draft == initial
                            || draft["name"].string.trimmingCharacters(in: .whitespaces).isEmpty
                            || draft["name"].string.count > 70)
                    if let alert { Text(alert).foregroundStyle(.red) }
                }
            }
            Section {
                NavigationLink { AssistantConnections() } label: {
                    Label("Connected Assistants", systemImage: "link")
                }
            }
            if store.isOwner {
                Section {
                    if store.session["householdWebLinks"].bool {
                        Link(destination: store.webPage("danger")) {
                            Label("Export, reset or delete on the web", systemImage: "arrow.up.right.square")
                        }
                    } else {
                        NavigationLink { HouseholdDataControls() } label: {
                            Label("Reset or Delete Household", systemImage: "exclamationmark.triangle.fill")
                                .foregroundStyle(Color.budgetNegative)
                        }
                    }
                } footer: {
                    if !store.entries.isEmpty { Text("Sync pending entries before continuing.") }
                }.disabled(!store.online || !store.entries.isEmpty || saving || draft != initial)
            }
        }
        .budgetPanel().navigationTitle("Household Details")
    }
}

struct HouseholdSharing: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var people: [JSON] = []
    @State private var invitations: [JSON] = []
    @State private var message: String?
    @State private var busy = false
    @State private var inviting = false
    @State private var change: Change?

    private struct Change: Identifiable {
        let id = UUID()
        let label: String
        let action: String
        let explanation: String
        let path: String
        let method: String
        var payload: JSON = [:]
        var destructive = true
    }

    var body: some View {
        List {
            if !store.isOwner {
                LabeledContent("Your Access", value: store.household["role"].string.capitalized)
            }
            if let message {
                Section {
                    Text(message).foregroundStyle(.secondary)
                    if store.online { Button("Try Again") { Task { await reload() } } }
                }
            }
            if store.isOwner {
                Section("Members") {
                    ForEach(people) { member in
                        HStack(spacing: 12) {
                            let name = member.id == store.session["userId"].string ? "You" : member["name"].string
                            LedgerSymbol(icon: "person.fill", color: .accentColor,
                                         initials: String(name.prefix(1)).uppercased())
                            VStack(alignment: .leading, spacing: 3) {
                                Text(name).fontWeight(.medium)
                                Text(member["role"].string.capitalized).font(.subheadline).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if member["role"].string != "owner" {
                                Menu {
                                    let next = member["role"].string == "editor" ? "viewer" : "editor"
                                    Button("Make \(next.capitalized)") {
                                        change = Change(
                                            label: "Change \(member["name"].string) to \(next.capitalized)?",
                                            action: "Change Role", explanation: next == "viewer"
                                                ? "Editing access ends immediately."
                                                : "They can edit shared records and import statements.",
                                            path: "/members/" + member.id, method: "PATCH",
                                            payload: ["role": .string(next)], destructive: false)
                                    }
                                    Button("Remove Member", role: .destructive) {
                                        change = Change(
                                            label: "Remove \(member["name"].string)?",
                                            action: "Remove Member", explanation: "Access ends. Past entries stay.",
                                            path: "/members/" + member.id, method: "DELETE")
                                    }
                                } label: {
                                    Label("Manage \(member["name"].string)", systemImage: "ellipsis.circle").labelStyle(
                                        .iconOnly
                                    ).frame(minWidth: 44, minHeight: 44)
                                }
                            }
                        }
                    }
                    if busy && people.isEmpty { ProgressView("Loading members") }
                }.disabled(busy || !store.online)
                Button("Invite Member", systemImage: "person.badge.plus") { inviting = true }
                    .disabled(busy || !store.online)
                if !invitations.isEmpty {
                    Section("Pending invitations") {
                        ForEach(invitations) { invite in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(store.server.isHosted ? invite["recipient"].string : "Private invitation link")
                                Text(
                                    "\(invite["role"].string.capitalized) · Expires \(settingsDate(invite["expires"]))"
                                )
                                .font(.subheadline).foregroundStyle(.secondary)
                                Button("Revoke Invitation", role: .destructive) {
                                    change = Change(
                                        label: "Revoke Invitation?",
                                        action: "Revoke Invitation", explanation: "The link stops working immediately.",
                                        path: "/invitations/" + invite.id, method: "DELETE")
                                }.disabled(busy || !store.online)
                            }
                        }
                    }
                }
            } else {
                Button("Leave Household", role: .destructive) {
                    Task { await reviewLeave() }
                }.disabled(!store.online || busy || !store.entries.isEmpty)
                if !store.entries.isEmpty {
                    Text("Sync or discard pending entries before leaving.").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .budgetPanel().navigationTitle("Members")
        .task(id: store.online) { await reload() }
        .refreshable { await reload() }
        .sheet(isPresented: $inviting, onDismiss: { Task { await reload() } }) { InviteMember() }
        .alert(
            change?.label ?? "", isPresented: Binding(get: { change != nil }, set: { if !$0 { change = nil } }),
            presenting: change
        ) { decision in
            Button(decision.action, role: decision.destructive ? .destructive : nil) {
                Task { await reload(decision) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { decision in
            Text(decision.explanation)
        }
    }

    private func reviewLeave() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        message = nil
        do {
            let review = try await store.request("/leave")
            let retire = review["retire"].bool
            change = Change(
                label: retire ? "Delete Household and Leave?" : "Leave Household?",
                action: retire ? "Delete Household and Leave" : "Leave Household",
                explanation: retire
                    ? "You’re the last member. Leaving permanently deletes this household, its financial history and its files. You can’t undo this."
                    : "You’ll lose access to all household records.",
                path: "/leave", method: "POST",
                payload: retire ? ["retire": .string(store.household.id)] : [:])
        } catch { message = error.localizedDescription }
    }

    private func reload(_ decision: Change? = nil) async {
        guard !busy else { return }
        guard store.online else {
            message = "Reconnect to manage household access."
            return
        }
        busy = true
        defer { busy = false }
        message = nil
        do {
            if let decision {
                _ = try await store.request(decision.path, method: decision.method, body: decision.payload)
                if decision.path == "/leave" {
                    await store.refresh()
                    dismiss()
                    return
                }
            }
            guard store.isOwner else { return }
            people = try await store.request("/members").array
            invitations = try await store.request("/invitations").array
        } catch { message = error.localizedDescription }
    }
}

private struct InviteMember: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var role = "viewer"
    @State private var send = false
    @State private var busy = false
    @State private var alert: String?
    @State private var response: JSON = .null

    var body: some View {
        NavigationStack {
            Form {
                if let url = URL(string: response["url"].string),
                    url.absoluteString.hasPrefix(store.server.base + "/#invite=")
                {
                    Section {
                        if !store.server.isHosted {
                            Text("Anyone with the link can join. Share privately with one person.")
                        } else {
                            Text(
                                response["delivery"].string == "sent"
                                    ? "Sent to \(email)."
                                    : response["delivery"].string == "failed"
                                        ? "Email failed. Share the link with \(email)."
                                        : "Share this link privately with \(email).")
                        }
                        ShareLink(item: url) { Label("Share Invitation", systemImage: "square.and.arrow.up") }
                    } footer: {
                        Text(
                            "This one-time link expires in 24 hours. Save it before closing."
                        )
                    }
                } else {
                    if store.server.isHosted {
                        Section {
                            Label {
                                TextField("Email address", text: $email)
                                    .textContentType(.emailAddress)
                                    .keyboardType(.emailAddress)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            } icon: {
                                Image(systemName: "envelope").foregroundStyle(.secondary)
                            }
                            Toggle("Send by email", isOn: $send)
                        }
                    }
                    Section("Access") {
                        accessOption("viewer", title: "Viewer", icon: "eye",
                            detail: "Can see all accounts, balances, transactions and reports. Can’t make changes.")
                        accessOption("editor", title: "Editor", icon: "square.and.pencil",
                            detail: "Can also add and edit transactions, change budgets and import statements.")
                    }
                    Section {
                        Button {
                            Task { await invite() }
                        } label: {
                            BudgetActionLabel(
                                title: send ? "Send Invitation" : "Create Link",
                                systemImage: send ? "paperplane" : "link"
                            )
                            .frame(maxWidth: .infinity, minHeight: 36)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Color.budgetAction)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                        .disabled((store.server.isHosted && !email.contains("@")) || !store.online || !store.isOwner || busy)
                        if let alert {
                            Label(alert, systemImage: "exclamationmark.triangle").foregroundStyle(.primary)
                        }
                    } footer: {
                        Text(
                            store.server.isHosted
                                ? "Only someone signed in with this email can join. This replaces any previous invite to that address."
                                : "Open the link on your server to get a member key.")
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .budgetPanel().navigationTitle("Invite Member")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(response.isNull ? "Cancel" : "Done") { dismiss() }.disabled(busy)
                }
            }.interactiveDismissDisabled(busy)
        }
    }

    private func accessOption(_ value: String, title: String, icon: String, detail: String) -> some View {
        let selected = role == value
        return Button {
            role = value
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Image(systemName: icon)
                    .frame(width: 24)
                    .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.body.weight(.semibold))
                    Text(detail).font(.subheadline).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(selected ? Color.accentColor : Color.secondary)
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(detail)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func invite() async {
        busy = true
        defer { busy = false }
        do {
            response = try await store.request(
                "/invitations", method: "POST",
                body: [
                    "email": .string(email.trimmingCharacters(in: .whitespacesAndNewlines)), "send": .bool(send),
                    "role": .string(role),
                ])
        } catch { alert = error.localizedDescription }
    }
}

func settingsDate(_ seconds: JSON) -> String {
    Date(timeIntervalSince1970: seconds.double).formatted(date: .abbreviated, time: .shortened)
}

func notificationSymbol(_ topic: String) -> String {
    switch topic {
    case "transactions": "arrow.left.arrow.right"
    case "budget": "chart.pie.fill"
    case "bills": "calendar"
    case "tags": "tag.fill"
    case "prices": "chart.line.uptrend.xyaxis"
    case "invitations": "envelope.fill"
    case "household": "person.2.fill"
    default: "bell.fill"
    }
}

let reminderTopics = [
    ("bills", "Upcoming Payments"),
    ("tags", "Tag Reminders"),
    ("prices", "Price Targets"),
    ("invitations", "Invitation Activity"),
    ("household", "Household Changes"),
]

@MainActor
func showsReminder(_ store: BudgetStore, _ topic: String) -> Bool {
    preferenceValue(store, "reminder." + topic) != "hide"
}

@MainActor
func deviceReminders(_ store: BudgetStore) -> [JSON] {
    let reminders = (try? store.evaluate("reminders", [store.data, .string(store.today)]))?.array ?? []
    return reminders.filter { showsReminder(store, $0["topic"].string) }
}

@MainActor
func visibleActivity(_ store: BudgetStore) -> [JSON] {
    store.reminderEvents.filter { showsReminder(store, $0["topic"].string) }
}

struct ReminderLink: View {
    @Environment(BudgetStore.self) private var store
    let item: JSON

    var body: some View {
        NavigationLink {
            switch item["topic"].string {
            case "tags": TagLibrary()
            case "prices": PriceBook(day: store.today)
            case "bills": PlannedBills()
            default: HouseholdSharing()
            }
        } label: {
            HStack(spacing: 12) {
                let topic = item["topic"].string
                LedgerSymbol(icon: notificationSymbol(topic), color: .accentColor)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.planText("title", or: item["text"].string)).font(.body.weight(.medium))
                        .foregroundStyle(Color.budgetInk).fixedSize(horizontal: false, vertical: true)
                    let date = item["date"].string
                    if !date.isEmpty && !item["title"].string.isEmpty {
                        let label = date == store.today ? "Today" : date == shifted(store.today, by: -1)
                            ? "Yesterday" : dayLabel(date)
                        Text(topic == "bills" ? "Due \(label)" : label)
                            .font(.footnote).foregroundStyle(Color.budgetMuted)
                    }
                }
            }.frame(minHeight: 44).padding(.vertical, 3)
        }
    }
}

struct CurrentReminders: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.budgetPreferenceRevision) private var revision

    var body: some View {
        let _ = revision
        let reminders = deviceReminders(store)
        let activity = visibleActivity(store).sorted { $0["date"].string > $1["date"].string }
        List {
            if reminders.isEmpty && activity.isEmpty {
                ContentUnavailableView("No notifications", systemImage: "bell").listRowBackground(Color.clear)
            }
            if !reminders.isEmpty {
                Section("Reminders") { ForEach(reminders) { ReminderLink(item: $0) } }
                    .listRowBackground(Color.budgetCard)
            }
            if !activity.isEmpty {
                Section("Household activity") { ForEach(activity) { ReminderLink(item: $0) } }
                    .listRowBackground(Color.budgetCard)
            }
        }
        .scrollContentBackground(.hidden).background(Color.budgetCanvas)
        .contentMargins(.top, 4, for: .scrollContent).listSectionSpacing(12)
        .budgetScrollClearance(24).navigationTitle("Notifications")
        .task(id: store.online) { if store.online { _ = try? await store.reminderPreferences() } }
    }
}

struct ReminderPreferences: View {
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0
    @State private var preferences: JSON = .null
    @State private var message: String?
    @State private var busy = false
    private var available: Bool { preferences["available"].bool }
    private var digest: Bool { preferences["weeklyDigest"].bool }

    private func onDevice(_ topic: String) -> Binding<Bool> {
        Binding {
            _ = revision
            return showsReminder(store, topic)
        } set: { enabled in
            UserDefaults.standard.set(enabled ? "" : "hide", forKey: preferenceKey(store, "reminder." + topic))
            revision &+= 1
        }
    }

    private func byMail(_ topic: String) -> Binding<Bool> {
        Binding {
            preferences["topics"].array.contains(.string(topic))
        } set: { enabled in
            var selected = preferences["topics"].array.filter { $0 != .string(topic) }
            if enabled { selected.append(.string(topic)) }
            let updated = selected
            Task { await update(topics: updated) }
        }
    }

    var body: some View {
        Form {
            let _ = revision
            let count = reminderTopics.filter { showsReminder(store, $0.0) }.count
            Section {
                NavigationLink {
                    Form {
                        Section {
                            ForEach(reminderTopics, id: \.0) { topic, label in
                                Toggle(label, systemImage: notificationSymbol(topic), isOn: onDevice(topic))
                            }
                        } footer: {
                            Text("These appear in Budget on this device. They don’t send Lock Screen alerts.")
                        }
                    }.budgetPanel().navigationTitle("In Budget")
                } label: {
                    LabeledContent { Text(summary(count)) } label: { Label("In Budget", systemImage: "tray.fill") }
                }.accessibilityIdentifier("reminders.inApp")
                if store.server.isHosted {
                    NavigationLink { PushPreferences() } label: { Label("Push Notifications", systemImage: "bell.fill") }
                        .accessibilityIdentifier("reminders.push")
                }
                if available || digest || !preferences["topics"].array.isEmpty {
                    NavigationLink {
                        Form {
                            if let message { Text(message).foregroundStyle(.secondary) }
                            Section {
                                ForEach(reminderTopics, id: \.0) { topic, label in
                                    let setting = byMail(topic)
                                    Toggle(label, systemImage: notificationSymbol(topic), isOn: setting)
                                        .disabled(busy || !store.online || (!available && !setting.wrappedValue))
                                }
                            } footer: {
                                Text("Reminder emails include names and dates, without amounts.")
                            }
                            if !preferences["weeklyDigest"].isNull && (store.server.isHosted || digest) {
                                Section {
                                    Toggle("Weekly Digest", systemImage: "calendar.badge.clock", isOn: Binding(
                                        get: { digest },
                                        set: { enabled in Task { await update(weeklyDigest: enabled) } }
                                    )).disabled(busy || !store.online || (!available && !digest))
                                } footer: {
                                    Text("Monday email with amounts, spending charts and limits.")
                                }
                            }
                        }.budgetPanel().navigationTitle("Email")
                    } label: {
                        LabeledContent {
                            Text(digest && preferences["topics"].array.isEmpty ? "Weekly Digest" : summary(preferences["topics"].array.count))
                        } label: {
                            Label("Email", systemImage: "envelope.fill")
                        }
                    }.accessibilityIdentifier("reminders.email")
                } else if busy {
                    ProgressView()
                } else if store.server.isHosted && !preferences.isNull {
                    LabeledContent("Email", value: "Unavailable")
                }
            } footer: {
                if !preferences["emailRevision"].string.isEmpty {
                    Text("You unsubscribed. Only emails you turn back on for this household will be sent.")
                }
            }
            if let message {
                Text(message).foregroundStyle(.secondary)
                Button("Try Again") { Task { await update() } }.disabled(!store.online || busy)
            }
        }
        .budgetPanel().navigationTitle("Notification settings")
        .task(id: store.online) { await update() }
        .refreshable { await update() }
    }

    private func summary(_ count: Int) -> String {
        if count == 0 { return "Off" }
        return count == reminderTopics.count ? "All topics" : "\(count) of \(reminderTopics.count)"
    }

    private func update(topics: [JSON]? = nil, weeklyDigest: Bool? = nil) async {
        guard !busy else { return }
        guard store.online else {
            message = "Reconnect to manage email reminders."
            return
        }
        busy = true
        message = nil
        defer { busy = false }
        do {
            preferences = try await store.reminderPreferences(topics: topics, weeklyDigest: weeklyDigest, emailRevision: preferences["emailRevision"].string)
        } catch is CancellationError {
        } catch {
            message = error.localizedDescription
        }
    }
}

private struct HouseholdDataControls: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var removing = false
    @State private var chosen = false
    @State private var typedName = ""
    @State private var confirmation: Bool?
    @State private var busy = false
    @State private var message: String?
    private var name: String { store.data["settings"]["name"].string }

    var body: some View {
        Form {
            Section {
                if chosen {
                    Button("Choose Another Action") { chosen = false; typedName = "" }.disabled(busy)
                } else {
                    Button("Clear Financial Data", role: .destructive) { removing = false; chosen = true }
                    Button("Delete Household", role: .destructive) { removing = true; chosen = true }
                }
            } footer: {
                if chosen {
                    Text(
                        removing
                            ? "Everyone loses access. All active records and files are deleted. Your subscription and other households stay unchanged."
                            : "Deletes everyone’s financial records, plans, bank links, imports, stored copies and history. Members and reusable categories stay."
                    )
                }
            }
            if chosen {
                Section {
                    LabeledContent("Accounts", value: "\(store.data["accounts"].array.count)")
                    LabeledContent("Transactions", value: "\(store.data["transactions"].array.count)")
                    LabeledContent("Scheduled Payments", value: "\(store.data["bills"].array.count)")
                    TextField("Household Name", text: $typedName).autocorrectionDisabled()
                    Button(removing ? "Delete Household" : "Clear Financial Data", role: .destructive) {
                        confirmation = removing
                    }.disabled(
                        typedName.isEmpty || typedName != name || !store.online || !store.isOwner || busy
                            || !store.entries.isEmpty)
                    if busy { ProgressView() }
                    if !store.entries.isEmpty {
                        Text("Resolve unsynced entries before continuing.").foregroundStyle(.secondary)
                    }
                    if let message { Text(message).foregroundStyle(.secondary) }
                } header: {
                    Text(name)
                } footer: {
                    Text("This is permanent. Type “\(name)” to continue.")
                }
            }
        }
        .budgetPanel().navigationTitle("Reset or Delete")
        .alert(
            removing ? "Permanently delete \(name)?" : "Clear financial data for \(name)?",
            isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
            presenting: confirmation
        ) { delete in
            Button(delete ? "Delete Permanently" : "Clear Data", role: .destructive) { Task { await apply(delete) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("This affects everyone and can’t be undone.")
        }
    }

    private func apply(_ delete: Bool) async {
        guard !busy, store.entries.isEmpty, store.online, store.isOwner, typedName == name, !name.isEmpty
        else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await store.request(
                delete ? "" : "/clear", method: delete ? "DELETE" : "POST",
                body: delete ? nil : ["revision": store.data["revision"], "name": .string(name)])
            typedName = ""
            await store.refresh()
            if delete {
                dismiss()
            } else {
                message =
                    result["cleanupPending"].bool
                    ? "Financial data cleared. File cleanup continues." : "Financial data cleared."
            }
        } catch { message = error.localizedDescription }
    }
}

struct WidgetSettings: View {
    @Environment(BudgetStore.self) private var store
    @State private var enabled = false
    @State private var metric: BudgetMetric = .available

    private static var sample: WidgetSnapshot {
        let now = Date.now
        return WidgetSnapshot(updated: now, expires: now.addingTimeInterval(3600), offline: false, pending: false,
            totals: .init(currency: "USD", digits: 2, month: Calendar(identifier: .gregorian).component(.month, from: now),
                          spending: 62400, income: 320000, daily: [12000, 18400, 9000, 23000],
                          cash: 245000, worth: 510000, history: [200000, 215000, 205000, 245000],
                          budget: .init(remaining: 87600, spent: 62400, capacity: 150000)))
    }

    var body: some View {
        Form {
            Section {
                Toggle("Show amounts in widgets", isOn: Binding(
                    get: { enabled },
                    set: { value in
                        store.enableWidgets(value)
                        enabled = store.widgetsEnabled
                    }))
                    .disabled(!store.widgetsAvailable)
                    .accessibilityIdentifier("widgets.enable")
            } footer: {
                if store.widgetsAvailable {
                    Text("Only for this household on this device. Amounts are hidden when locked.")
                } else {
                    Text("Widget sharing is unavailable in this installation.")
                }
            }
            Section {
                Picker("Preview", selection: $metric) {
                    Text("Budget").tag(BudgetMetric.available)
                    Text("Spending").tag(BudgetMetric.spending)
                    Text("Cash").tag(BudgetMetric.balances)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("widgets.preview")
                if enabled {
                    let sample = Self.sample
                    BudgetPanel(metric: metric, family: .systemMedium, snapshot: sample, date: sample.updated)
                        .frame(maxWidth: 346, minHeight: 132)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(metric.title, systemImage: metric.symbol).font(.subheadline.weight(.semibold))
                        let labels = metric == .available ? ["Available", "Spent"]
                            : metric == .spending ? ["Spent", "Income"] : ["Cash", "Net worth"]
                        HStack(alignment: .top, spacing: 12) {
                            ForEach(labels, id: \.self) { label in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(label).font(.caption).foregroundStyle(.secondary)
                                    Text("••••••").font(.title2.bold()).minimumScaleFactor(0.6)
                                        .lineLimit(1).accessibilityLabel("Hidden")
                                }.frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                        Label("Amounts hidden", systemImage: "lock.fill").font(.footnote).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: 346, minHeight: 132, alignment: .leading)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
            } header: { Text("Sample widget") } footer: {
                DisclosureGroup("How to add a widget") {
                    Text("Touch and hold the Home Screen, then choose Edit → Add Widget and search for Budget.")
                }.font(.subheadline)
            }
        }
        .budgetPanel().navigationTitle("Widgets")
        .onAppear { enabled = store.widgetsEnabled }
    }
}
