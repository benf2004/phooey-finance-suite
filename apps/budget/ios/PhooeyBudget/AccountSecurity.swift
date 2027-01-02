import AuthenticationServices
import StoreKit
import SwiftUI

struct MyAccount: View {
    @Environment(BudgetStore.self) private var store
    @State private var status: JSON = .null
    @State private var security = false
    @State private var deleting = false
    @State private var error: String?

    var body: some View {
        let personal = store.session["budgetOnly"].bool
        List {
            Section {
                HStack(spacing: 12) {
                    let name = store.session["name"].string
                    LedgerSymbol(icon: "person.fill", color: .accentColor, initials: String(name.prefix(1)).uppercased())
                    VStack(alignment: .leading, spacing: 3) {
                        Text(name).font(.headline)
                        if !store.session["email"].string.isEmpty {
                            Text(store.session["email"].string).font(.subheadline).foregroundStyle(Color.budgetMuted)
                        }
                    }
                }.padding(.vertical, 6)
                if personal && status["canManageProfile"].bool {
                    Button("Sign-in & Security", systemImage: "lock") {
                        deleting = false
                        security = true
                    }
                }
            } footer: {
                if personal || status["sponsored"].bool { Text("Your plan owner manages billing.") }
            }
            if let error {
                Text(error).foregroundStyle(.secondary)
                Button("Try Again") { Task { await load() } }
            }
            if personal ? status["canClose"].bool : status["canClose"] != false {
                Button(personal ? "Delete Budget Sign-In" : "Delete Phooey Account", role: .destructive) {
                    deleting = true
                    security = true
                }
            }
        }
        .budgetPanel().navigationTitle("My Account")
        .task(id: store.online) { await load() }
        .sheet(isPresented: $security) {
            AccountSecurity(deletionOnly: deleting)
        }
    }

    private func load() async {
        error = nil
        do { status = try await store.plan() }
        catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

struct DeviceSecurity: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    enum Destination: String, Identifiable {
        case methods = "Login methods", devices = "Active sessions", factor = "Two-factor authentication"
        case profile = "Profile & recovery", danger = "Delete account"
        var id: Self { self }
    }
    @State private var destination: Destination?
    @State private var legacy = false

    private func link(_ target: Destination, _ icon: String) -> some View {
        Button { destination = target } label: {
            HStack {
                Label {
                    Text(target.rawValue).foregroundStyle(target == .danger ? Color.budgetNegative : Color.budgetInk)
                } icon: {
                    Image(systemName: icon).symbolRenderingMode(.monochrome)
                        .foregroundStyle(target == .danger ? Color.budgetNegative : Color.accentColor)
                }
                Spacer()
                Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.tertiary)
            }.contentShape(Rectangle()).frame(minHeight: 36)
        }.buttonStyle(.plain).accessibilityIdentifier("security." + String(describing: target))
    }

    var body: some View {
        NavigationStack {
            List {
                if store.supportsDeviceMethods {
                    Section {
                        link(.methods, "key.fill")
                        link(.factor, "lock.fill")
                        link(.profile, "person.crop.circle.fill")
                        link(.devices, "laptopcomputer.and.iphone")
                    } header: { Text("Account") }
                    .disabled(!store.online)
                } else if store.server.isHosted && !store.session["budgetOnly"].bool {
                    Section {
                        Button("Sign-in & Security", systemImage: "key.fill") { legacy = true }
                            .disabled(!store.online)
                    }
                }
                AppLockPreference()
                if store.supportsDeviceMethods {
                    Section { link(.danger, "trash") }.disabled(!store.online)
                }
            }
            .budgetPanel()
            .sheet(isPresented: $legacy) { AccountSecurity() }
            .accessibilityHidden(destination != nil)
            .navigationTitle("Security").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.buttonStyle(.borderedProminent)
                }
            }
            .sheet(item: $destination) { target in
                AccountSecurity(deletionOnly: target == .danger,
                                destination: target)
            }
        }
    }
}

// Device commands are scoped to settings. Deletion requires a freshly authenticated portal session.
struct AccountSecurity: View {
    var deletionOnly = false
    var destination: DeviceSecurity.Destination?
    private var deviceMethods: Bool { destination == .methods }
    private var signedSettings: Bool { destination != nil && !deletionOnly }
    private var settingsTitle: String { destination?.rawValue ?? "Sign-in & Security" }
    @State private var deviceFailure: String?
    @State private var retry = 0
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.authorizationController) private var controller
    @State private var session = ""
    @State private var ceremony = ""
    @State private var info: JSON = .null
    @State private var pending: JSON = .null
    @State private var review: JSON = .null
    @State private var confirmation = ""
    @State private var confirmRetirement = false
    @State private var profileDraft = ""
    @State private var email = ""
    @State private var pass = ""
    @State private var code = ""
    @State private var secret = ""
    @State private var otpCode = ""
    @State private var label = "iCloud Keychain"
    @State private var manage = false
    @State private var busy = false
    @State private var notice: String?
    @State private var issue: String?
    @State private var remove: JSON = .null

    private enum Page: String, Hashable {
        case name = "Display Name", backup = "Backup Email", phone = "Backup Phone"
        case email = "Sign-in email", login = "Budget Sign-In", credentials = "Email & Password", providers = "Login methods"
        case keys = "Passkeys", factor = "Two-Factor Authentication", devices = "Devices"
        case delete = "Delete Account"

        var profileKey: String? {
            switch self {
            case .name: "name"
            case .backup: "backupEmail"
            case .phone: "backupPhone"
            default: nil
            }
        }

        var symbol: String {
            switch self {
            case .name: "person.crop.circle"
            case .backup: "envelope"
            case .phone: "phone"
            case .email: "envelope"
            case .login, .credentials: "lock"
            case .providers: "link"
            case .keys: "person.badge.key.fill"
            case .factor: "checkmark.shield"
            case .devices: "laptopcomputer.and.iphone"
            case .delete: "trash"
            }
        }
    }

    @State private var path: [Page] = []
    @State private var signingOut: JSON = .null
    @State private var changingEmail = false
    @State private var addingKey = false
    @FocusState private var codeFocused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title2) private var avatarSize = 50.0

    private var closing: Bool { deletionOnly || info["closureOnly"].bool }
    private var secondKeys: [JSON] { info["keys"].array.filter { $0["role"] == "second" } }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if signedSettings && info.isNull {
                    Group {
                        if let deviceFailure {
                            ContentUnavailableView {
                                Label(settingsTitle + " unavailable", systemImage: "lock")
                            } description: { Text(deviceFailure) } actions: {
                                Button("Try again") { retry += 1 }
                                let page = destination == .profile ? "/cloud/account"
                                    : deviceMethods ? "/cloud/account#social-accounts" : "/cloud/security"
                                if let url = URL(string: BudgetServer.hostedAccountOrigin + page) {
                                    Link(destination: url) {
                                        Label("Open account on the web", systemImage: "arrow.up.right.square")
                                    }
                                }
                            }
                        } else { ProgressView("Loading settings") }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.budgetCanvas)
                    .task(id: retry) {
                        deviceFailure = nil
                        do { try await reload() }
                        catch { if !Task.isCancelled { deviceFailure = error.localizedDescription } }
                    }
                } else if info.isNull {
                    Welcome(
                        confirmAccount: { cookie in
                            session = cookie
                            try await reload()
                        })
                } else {
                    securityForm {
                        if deviceMethods {
                            providers
                        } else if destination == .devices && !closing {
                            devices
                        } else if destination == .factor && !closing {
                            secondFactor
                        } else if closing {
                            if info["canClose"] != false { deletion }
                            else { Text("Account deletion is unavailable for this account.") }
                        } else {
                            overview
                        }
                    }
                }
            }
            .navigationTitle(signedSettings ? settingsTitle : info.isNull ? "Confirm Your Identity" : (closing ? "Delete Account" : settingsTitle))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    if signedSettings {
                        Button("Done", systemImage: "checkmark") { dismiss() }.buttonStyle(.borderedProminent).disabled(busy)
                    } else { Button("Done") { dismiss() }.disabled(busy) }
                }
            }
            .navigationDestination(for: Page.self) { page in
                securityForm {
                    switch page {
                    case .name, .backup, .phone: profileEditor(page)
                    case .email, .credentials, .login: credentials
                    case .providers: providers
                    case .keys: keys
                    case .factor: secondFactor
                    case .devices: devices
                    case .delete: deletion
                    }
                }
                .navigationTitle(page == .credentials ? "Password" : page.rawValue)
                .navigationBarTitleDisplayMode(.inline)
            }
        }
        .onChange(of: path) {
            resetCredentials()
            profileDraft = path.last?.profileKey.map { info[$0].string } ?? ""
            label = "iCloud Keychain"
            addingKey = false
            secret = ""
            otpCode = ""
            cancelDeletion()
        }
        .confirmationDialog(
            "Sign out of this session?",
            isPresented: Binding(get: { !signingOut.isNull }, set: { if !$0 { signingOut = .null } }),
            presenting: signingOut
        ) { device in
            Button("Sign Out", role: .destructive) {
                perform {
                    if signedSettings { _ = try await call("sessions/revoke", ["id": device["id"]]) }
                    else { _ = try await call("sessions", form: "revoke=" + device.id) }
                    try await reload()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { device in
            Text("Signing out of \(device["audience"].string) may sign you out on this device.")
        }
        .id(info.id)
        .overlay { if busy { ProgressView() } }
        .alert(
            "Account", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(issue ?? "")
        }
        .confirmationDialog(
            "Remove this sign-in method?",
            isPresented: Binding(get: { !remove.isNull }, set: { if !$0 { remove = .null } }),
            presenting: remove
        ) { item in
            Button("Remove", role: .destructive) {
                perform {
                    let path = item["path"].string
                    _ = try await call(path, ["id": item["id"]])
                    await changed()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(signedSettings ? "Your other devices and browsers will be signed out." : "You’ll need to sign in again.")
        }
        .manageSubscriptionsSheet(isPresented: $manage)
        .task(id: session) {
            guard !session.isEmpty else { return }
            do { try await Task.sleep(for: .seconds(600)) } catch { return }
            session = ""
            dismiss()
        }
    }

    private func securityForm<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        Form {
            if let notice {
                Label(notice, systemImage: "checkmark.circle.fill").foregroundStyle(Color.budgetPositive)
            }
            content()
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .listSectionSpacing(deviceMethods ? 10 : 16)
        .contentMargins(.top, deviceMethods ? 4 : 16, for: .scrollContent)
        .scrollDismissesKeyboard(.interactively)
        .disabled(busy)
    }

    private var overview: some View {
        let displayName = info["name"].string.ledgerTrim
        let address = info["email"].string
        let methods = info["providers"].array.map { $0["provider"].string.capitalized }
        let keyCount = info["keys"].array.count
        let sessions = info["sessions"].array.count
        let protected = info["otp"].bool || !secondKeys.isEmpty
        return Group {
            Section {
                NavigationLink(value: Page.name) {
                    HStack(spacing: 14) {
                        if !typeSize.isAccessibilitySize {
                            let initials = displayName.split(whereSeparator: \.isWhitespace).prefix(2).compactMap(\.first)
                            ZStack {
                                Circle().fill(Color.budgetAction)
                                if initials.isEmpty { Image(systemName: "person.fill") }
                                else { Text(String(initials).uppercased()).lineLimit(1).minimumScaleFactor(0.6) }
                            }
                            .foregroundStyle(.white).font(.title3.weight(.semibold))
                            .frame(width: avatarSize, height: avatarSize)
                            .accessibilityHidden(true)
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(displayName.isEmpty ? "Set Display Name" : displayName)
                                .font(.title3.weight(.semibold)).foregroundStyle(Color.budgetInk)
                            if !address.isEmpty { detail(address) }
                        }
                    }
                    .padding(.vertical, 6)
                }
                .accessibilityLabel("Display Name")
                .accessibilityValue([displayName, address].filter { !$0.isEmpty }.joined(separator: ", "))
            }
            if destination == .profile {
                Section { row(.email, address) }
            } else {
                Section {
                    if info["personal"].bool {
                        row(.login)
                        row(.keys, keyCount == 0 ? "Set Up" : String(keyCount))
                    } else {
                        row(.email, address)
                        row(.providers, methods.isEmpty ? "None linked" : methods.joined(separator: ", "))
                    }
                    row(.factor, protected ? "On" : "Off")
                    row(.devices, sessions == 1 ? "1 session" : "\(sessions) sessions")
                } header: { Text("Sign-in").foregroundStyle(Color.budgetMuted) }
            }
            Section {
                row(.backup, info["backupEmail"].string, empty: "Add")
                row(.phone, info["backupPhone"].string, empty: "Add")
            } header: { Text("Backup contacts").foregroundStyle(Color.budgetMuted) } footer: {
                if info["backupEmail"].string.isEmpty && info["backupPhone"].string.isEmpty {
                    Text("Add an email or phone number as a backup if you lose access to your account.")
                        .foregroundStyle(Color.budgetMuted)
                } else {
                    Text("Backup contacts are unverified.").foregroundStyle(Color.budgetMuted)
                }
            }
            if destination == nil && info["canClose"] != false {
                row(.delete)
            }
        }
    }

    private func row(_ page: Page, _ value: String = "", empty: String = "") -> some View {
        let summary = value.isEmpty ? empty : value
        let destructive = page == .delete
        return NavigationLink(value: page) {
            Label {
                let title = Text(page.rawValue).foregroundStyle(destructive ? Color.budgetNegative : Color.budgetInk)
                if summary.isEmpty {
                    title
                } else {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) {
                            title.fixedSize()
                            Spacer(minLength: 0)
                            detail(summary).fixedSize()
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            title
                            detail(summary)
                        }
                    }
                }
            } icon: {
                Image(systemName: page.symbol)
                    .foregroundStyle(destructive ? Color.budgetNegative : Color.accentColor)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityLabel(page.rawValue)
        .accessibilityValue(summary)
    }

    private func detail(_ text: String) -> some View {
        Text(verbatim: text).font(.subheadline).foregroundStyle(Color.budgetMuted)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func introduction(_ page: Page, _ text: String) -> some View {
        VStack(spacing: 12) {
            if !typeSize.isAccessibilitySize {
                Image(systemName: page.symbol).font(.largeTitle.weight(.medium))
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(page == .delete ? Color.budgetNegative : Color.accentColor)
                    .accessibilityHidden(true)
            }
            Text(verbatim: text).foregroundStyle(Color.budgetInk)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity).padding(.vertical, 4)
        .listRowBackground(Color.clear)
    }

    private func primary(_ title: String, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.headline).frame(maxWidth: .infinity).padding(.vertical, 4)
        }
        .buttonStyle(.borderedProminent).controlSize(.large).tint(Color.budgetAction)
        .disabled(!enabled)
        .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
    }

    @ViewBuilder private func profileEditor(_ page: Page) -> some View {
        let isName = page == .name
        let isPhone = page == .phone
        let original = page.profileKey.map { info[$0].string } ?? ""
        let trimmed = profileDraft.ledgerTrim
        let hint = isName ? "Your name" : isPhone ? "Phone number" : "name@example.com"
        let issue = profileIssue(page, trimmed)
        let removing = trimmed.isEmpty && !original.isEmpty
        introduction(page, isName ? "Choose the name other members of your household see."
                     : isPhone ? "Include the country code for an international number."
                     : "Choose an address other than the one you sign in with.")
        Section {
            TextField(page.rawValue, text: $profileDraft, prompt: Text(hint).foregroundColor(.budgetMuted))
                .accessibilityLabel(page.rawValue)
                .accessibilityIdentifier("security.profile")
                .keyboardType(isName ? .default : isPhone ? .phonePad : .emailAddress)
                .textContentType(isName ? .name : isPhone ? .telephoneNumber : .emailAddress)
                .textInputAutocapitalization(isName ? .words : .never).autocorrectionDisabled()
                .frame(minHeight: 44)
        } header: { Text(page.rawValue).foregroundStyle(Color.budgetMuted) } footer: {
            if let issue { Label(issue, systemImage: "exclamationmark.circle").foregroundStyle(Color.budgetNegative) }
            else if !isName { Text("Phooey doesn’t verify backup contacts.").foregroundStyle(Color.budgetMuted) }
        }
        Section {
            primary(removing ? "Remove " + page.rawValue : "Save " + page.rawValue,
                    enabled: issue == nil && trimmed != original) {
                perform {
                    let field = isName ? "name" : isPhone ? "backup-phone" : "backup-email"
                    _ = try await call("account/" + field, [isName ? "displayName" : "value": .string(trimmed)])
                    try await reload()
                    if path.last == page { path.removeLast() }
                }
            }
        }
    }

    private func profileIssue(_ page: Page, _ value: String) -> String? {
        guard !value.isEmpty else { return nil }
        if page == .name {
            return HostedSignIn.displayName(value) == nil ? "Use one line with up to 80 characters." : nil
        }
        if page == .phone {
            let digits = value.filter { $0.isASCII && $0.isNumber }
            return (7...15).contains(digits.count) && value.wholeMatch(of: #/^\+?[0-9 ().-]{7,32}$/#) != nil
                ? nil : "Enter a phone number with 7 to 15 digits."
        }
        if value.lowercased() == info["email"].string.lowercased() {
            return "Enter a different email address."
        }
        return value.utf8.count <= 254 && value.wholeMatch(of: #/^[^\s@]+@[^\s@]+\.[^\s@]+$/#) != nil ? nil : "Enter a complete email address."
    }

    private func resetCredentials() {
        pending = .null
        notice = nil
        email = ""
        pass = ""
        code = ""
        changingEmail = false
    }

    private func verificationField(_ digits: Binding<String>) -> some View {
        VerificationCodeField(code: digits, focused: codeFocused) { codeFocused = false }
            .focused($codeFocused)
            .onTapGesture { codeFocused = true }
            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
    }

    @ViewBuilder private var credentials: some View {
        let personal = info["personal"].bool
        if !pending.isNull {
            if pending["step"] == "password" {
                introduction(.credentials, "Choose a new password for \(pending["email"].string).")
                Section {
                    SecretInput(value: $pass, title: "New password", id: "accountPassword", type: .newPassword)
                } header: { Text("New password") } footer: {
                    Text("Use at least 8 characters with uppercase and lowercase letters, a number and a symbol.")
                        .foregroundStyle(Color.budgetMuted)
                }
                Section { primary("Save Password", enabled: pass.count >= 8) { credential("save") } }
            } else {
                introduction(.backup, "Enter the six-digit code sent to \(pending["email"].string).")
                Section { verificationField($code) }
                Section { primary("Verify Code", enabled: code.count == 6) { credential("verify") } }
                Button("Resend Code") { credential("resend") }
            }
            Button("Cancel", role: .cancel) { resetCredentials() }
        } else {
            introduction(personal ? .login : .credentials,
                         personal ? "Only you can change your Budget sign-in. Your sponsor manages billing."
                                  : "We’ll send a code to your current email before you change your sign-in.")
            Section("Sign-in email") {
                Text(verbatim: info["email"].string).textSelection(.enabled)
                if personal && !info["emailChange"].isNull {
                    Label("Waiting for verification", systemImage: "clock")
                    detail(info["emailChange"]["new_email"].string)
                    Button("Cancel Email Change", role: .destructive) {
                        perform {
                            _ = try await call("signup/budget-email",
                                form: "action=cancel&flow=" + info["emailChange"]["digest"].string)
                            try await reload()
                        }
                    }
                } else if !deviceMethods && !changingEmail && path.last != .credentials {
                    Button("Change Email", systemImage: "envelope") { changingEmail = true }
                }
            }
            if changingEmail {
                let address = email.ledgerTrim
                let issue = profileIssue(.credentials, address)
                Section {
                    TextField("New email", text: $email, prompt: Text("name@example.com").foregroundColor(.budgetMuted))
                        .accessibilityLabel("New email")
                        .textContentType(.emailAddress).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .frame(minHeight: 44)
                } header: { Text("New email") } footer: {
                    if let issue { Label(issue, systemImage: "exclamationmark.circle").foregroundStyle(Color.budgetNegative) }
                    else if !personal { Text("You’ll verify both addresses before your email changes.").foregroundStyle(Color.budgetMuted) }
                }
                Section {
                    primary(personal ? "Send Verification Link" : "Send Verification Code",
                            enabled: !address.isEmpty && issue == nil) {
                        if personal {
                            perform {
                                let encoded = address.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
                                _ = try await call("signup/budget-email", form: "email=" + encoded + "&own=1")
                                try await reload()
                                notice = "Open the link in your email to verify the new address."
                            }
                        } else { credential("email") }
                    }
                }
                Button("Cancel", role: .cancel) { resetCredentials() }
            } else if !personal && path.last != .email {
                Section("Password") {
                    Button("Set or Change Password", systemImage: "key") { credential("password") }
                }
            }
        }
    }

    private func credential(_ action: String) {
        perform {
            let data: JSON = [
                "action": .string(action), "ticket": pending["ticket"], "email": .string(email),
                "code": .string(code), "password": .string(pass),
            ]
            let reply = try await call("account/credentials", data)
            code = ""
            pass = ""
            if !reply["saved"].isNull {
                await changed()
            } else {
                pending = reply
                if action == "resend" { notice = "A new code is on its way." }
            }
        }
    }

    @ViewBuilder private func loginIcon(_ symbol: String) -> some View {
        Group {
            if symbol == "google" {
                Image("GoogleMark").resizable().scaledToFit().frame(width: 20, height: 20)
            } else {
                Image(systemName: symbol).font(.headline)
            }
        }.foregroundStyle(Color.budgetInk)
            .frame(width: 38, height: 38).background(Color.budgetMuted.opacity(0.10), in: RoundedRectangle(cornerRadius: 11))
            .accessibilityHidden(true)
    }

    private func loginRow(_ title: String, _ detail: String, icon: String, action: String,
                          performAction: @escaping () -> Void) -> some View {
        let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
        return layout {
            HStack(spacing: 12) {
                loginIcon(icon)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.body.weight(.semibold))
                    Text(detail).font(.caption).foregroundStyle(Color.budgetMuted)
                }
            }
            if typeSize < .xxLarge { Spacer(minLength: 2) }
            Button(action, action: performAction)
                .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(Color.budgetInk)
                .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                .accessibilityLabel(action == "Add passkey" ? action : action + " " + title)
        }
    }

    @ViewBuilder private var providers: some View {
        let linked = info["providers"].array
        let registered = info["keys"].array
        Text("Manage how you sign in to your account.").font(.subheadline).foregroundStyle(Color.budgetMuted)
            .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        Section {
            ForEach([BudgetProvider.google, .apple], id: \.rawValue) { method in
                let items = linked.filter { $0["provider"].string == method.rawValue }
                let icon = method == .apple ? "apple.logo" : "google"
                if items.isEmpty {
                    loginRow(method.rawValue.capitalized, "Not connected", icon: icon, action: "Connect") {
                        perform { try await link(method) }
                    }
                } else {
                    ForEach(items) { item in
                        loginRow(method.rawValue.capitalized, items.count > 1 ? item["email"].string : "Connected",
                                 icon: icon, action: "Disconnect") {
                            remove = ["path": .string("security/unlink?provider=" + item["provider"].string + "&identity=" + item.id)]
                        }
                    }
                }
            }
        }
        Section {
            NavigationLink(value: Page.credentials) {
                HStack(spacing: 12) {
                    loginIcon("lock")
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Password").fontWeight(.semibold)
                        if !info["hasPassword"].isNull {
                            Text(info["hasPassword"].bool ? "Password is set" : "Not set")
                                .font(.caption).foregroundStyle(Color.budgetMuted)
                        }
                    }
                    Spacer()
                    Text("Manage").font(.subheadline).foregroundStyle(Color.budgetMuted)
                }
            }.accessibilityLabel("Password")
        }
        Section {
            loginRow("Passkeys", registered.count == 1 ? "1 passkey registered" : "\(registered.count) passkeys registered",
                     icon: "key", action: "Add passkey") {
                path.append(.keys)
            }
            ForEach(registered) { key in
                HStack {
                    Image(systemName: "person.badge.key").foregroundStyle(Color.budgetMuted)
                    VStack(alignment: .leading) {
                        Text(key["label"].string).fontWeight(.medium)
                        detail(key["role"] == "primary" ? "Sign-in" : "Second factor")
                    }
                    Spacer()
                    Menu("Manage passkey", systemImage: "ellipsis") {
                        Button("Remove passkey", role: .destructive) {
                            remove = ["path": "security/remove-key", "id": key["id"]]
                        }
                    }.labelStyle(.iconOnly).frame(width: 44, height: 44)
                }
            }
        }
    }

    @ViewBuilder private var keys: some View {
        let registered = info["keys"].array
        introduction(.keys, secondKeys.isEmpty
                     ? "Sign in with Face ID, Touch ID or your device passcode."
                     : "Use a passkey as a second step when you sign in.")
        if info["personal"].bool && !registered.isEmpty {
            Section("Your passkeys") {
                ForEach(registered) { key in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(key["label"].string).font(.headline)
                        detail(key["role"] == "primary" ? "Sign-in" : "Second factor")
                    }
                    Button("Remove " + key["label"].string, role: .destructive) {
                        remove = ["path": "security/remove-key", "id": key["id"]]
                    }
                }
            }
        }
        if !info["personal"].bool || addingKey || registered.isEmpty {
            Section {
                TextField("Passkey name", text: $label).accessibilityLabel("Passkey name")
                    .autocorrectionDisabled().frame(minHeight: 44)
            } header: { Text("Passkey name") } footer: {
                Text("Choose a name you’ll recognize later.").foregroundStyle(Color.budgetMuted)
            }
            Section {
                primary("Add Passkey", enabled: !label.ledgerTrim.isEmpty) { perform { try await register() } }
            }
        } else {
            Section { primary("Add Passkey") { addingKey = true } }
        }
    }

    @ViewBuilder private var secondFactor: some View {
        if info["otp"].bool || !secret.isEmpty {
            introduction(.factor, "Add a second step to confirm it’s you when you sign in.")
        }
        if !secondKeys.isEmpty {
            Section("Second-factor passkeys") {
                ForEach(secondKeys) { key in Label(key["label"].string, systemImage: "key") }
            }
        }
        if info["otp"].bool {
            Section {
                Label("Authenticator is on", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(Color.budgetPositive)
                Button("Remove Authenticator", role: .destructive) {
                    remove = ["path": "security/remove-code"]
                }
            }
        } else if secret.isEmpty {
            introduction(.factor, "Have an authenticator app ready. You’ll use its six-digit codes when you sign in.")
            Section {
                primary("Set Up Authenticator") {
                    perform { secret = try await call("security/setup-code")["secret"].string }
                }
            }
        } else {
            Section {
                Text(verbatim: secret)
                    .font(.subheadline.monospaced()).foregroundStyle(Color.budgetInk)
                    .environment(\.layoutDirection, .leftToRight)
                    .textSelection(.enabled).privacySensitive()
            } header: { Text("Enter this key in your authenticator app").foregroundStyle(Color.budgetMuted) }
            Section {
                verificationField($otpCode)
            } header: { Text("Enter the six-digit code from the app").foregroundStyle(Color.budgetMuted) }
            Section {
                primary("Enable Authenticator", enabled: otpCode.count == 6) {
                    perform {
                        _ = try await call("security/confirm-code", ["code": .string(otpCode)])
                        await changed()
                    }
                }
            }
        }
    }

    @ViewBuilder private var devices: some View {
        introduction(.devices, "Each Phooey app has its own session. Signing out of Budget may also sign you out on this device.")
        Section("Active sessions") {
            if info["sessions"].array.isEmpty { Text("No active sessions.") }
            ForEach(info["sessions"].array) { device in
                let current = device["current"].bool
                let layout = typeSize >= .xxLarge
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                    : AnyLayout(HStackLayout(spacing: 12))
                layout {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(device["audience"].string).font(.headline)
                        if current { detail("Current account session") }
                        if device["expires"].int > 0 && device["expires"].int < 253402300799 { detail("Expires " + planDate(device["expires"])) }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    if !current {
                        Button("Sign Out", role: .destructive) { signingOut = device }
                            .buttonStyle(.borderless).frame(minHeight: 44).fixedSize()
                            .accessibilityLabel("Sign out of " + device["audience"].string)
                    }
                }.padding(.vertical, 4)
            }
        }
    }

    private func cancelDeletion() {
        review = .null
        confirmation = ""
        confirmRetirement = false
    }

    @ViewBuilder private var deletion: some View {
        if review.isNull {
            introduction(.delete, "Review which data and households you’ll lose before you decide. Deletion is permanent.")
            Section {
                Button("Review Account Deletion", role: .destructive) {
                    perform { review = try await call("native/closure", get: true) }
                }
            }
        } else {
            let retiring = review["retiring"].array.map(\.string)
            introduction(.delete, review["personal"].bool
                ? "This permanently deletes your Budget sign-in and owned household. The sponsor’s account and billing stay unchanged."
                : "This permanently deletes your Phooey account and owned data in Budget, Finance and Invoicer. Save a copy first.")
            if !review["household"].isNull || !retiring.isEmpty || review["others"].int > 0 {
                Section("Households") {
                    if !review["household"].isNull {
                        Text("Household: " + review["household"].string + " · " + String(review["people"].int)
                            + " other members lose access.")
                    }
                    if !retiring.isEmpty {
                        Text("You’re the last member of these households. Closing your account permanently deletes their financial history and files.")
                        Text(verbatim: retiring.joined(separator: "\n")).fontWeight(.medium)
                        Toggle("Permanently delete these households", isOn: $confirmRetirement)
                    }
                    if review["others"].int > 0 {
                        Text("You’ll also leave \(review["others"].int) other households. Their data stays intact.")
                    }
                }
            }
            if review["apple"].bool {
                Section("Apple subscription") {
                    Text("Deleting your account won’t cancel your Apple subscription. Cancel it separately with Apple. You can’t restore purchases to another Phooey account.")
                    Button("Manage Apple Subscription") { manage = true }
                }
            }
            if info["providers"].array.contains(where: { $0["provider"].string == "apple" }) {
                Section("Sign in with Apple") {
                    Text("After deletion, remove Phooey from Sign in with Apple in Settings under your name.")
                    Link("How to remove Sign in with Apple", destination: URL(string: "https://support.apple.com/102571")!)
                }
            }
            Section {
                TextField("Confirmation", text: $confirmation, prompt: Text("Confirmation").foregroundColor(.budgetMuted))
                    .autocorrectionDisabled()
                    .accessibilityLabel("Type CLOSE MY ACCOUNT to confirm")
                    .textInputAutocapitalization(.characters).frame(minHeight: 44)
            } header: { Text("Type CLOSE MY ACCOUNT to confirm").textCase(nil).foregroundStyle(Color.budgetInk) } footer: {
                Text("You’ll be signed out immediately. Phooey will finish deleting your data in the background.")
                    .foregroundStyle(Color.budgetMuted)
            }
            Section {
                Button("Permanently Delete Account", role: .destructive) {
                    perform {
                        let retire = confirmRetirement && !retiring.isEmpty ? "&retire=yes" : ""
                        let user = info.id
                        let result = try await call(
                            "native/closure",
                            form: "confirmation=CLOSE+MY+ACCOUNT&ticket=" + review["ticket"].string + retire)
                        guard result["closing"].bool else {
                            throw BudgetFailure("Couldn’t confirm account deletion. Check your account before trying again.")
                        }
                        store.accountDeleted(user: user)
                        dismiss()
                    }
                }.disabled(confirmation != "CLOSE MY ACCOUNT" || (!retiring.isEmpty && !confirmRetirement))
                Button("Cancel", role: .cancel) { cancelDeletion() }
            }
        }
    }

    private func reload() async throws {
        let next = try await call(signedSettings && !deviceMethods ? "native/settings" : "native/profile", ["action": "profile"])
        guard !next.id.isEmpty, next.id == store.session["userId"].string else {
            session = ""
            throw BudgetFailure("Confirm with the same Phooey account you use in Budget.")
        }
        info = next
        if !next["emailChange"].isNull { changingEmail = false }
    }
    private func perform(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            do { try await work() } catch { issue = error.localizedDescription }
        }
    }
    private func changed() async {
        session = ""
        dismiss()
        await store.refresh()
    }
    private func call(_ path: String, _ body: JSON = [:], form: String? = nil, get: Bool = false)
        async throws -> JSON
    {
        if signedSettings {
            let result = try await store.loginMethods(path, body: body, ceremony: ceremony)
            if let next = try? result.cookie("__Host-phooey_ceremony") { ceremony = next.value }
            guard (200..<300).contains(result.status) else {
                if !result.json["ticket"].isNull { pending["ticket"] = result.json["ticket"] }
                if (300..<400).contains(result.status) || (result.status == 404 && info.isNull) {
                    throw BudgetFailure("The Account service doesn’t support these iOS settings yet.")
                }
                let reason = [result.json["error"].string, result.json["error"]["message"].string].first { !$0.isEmpty }
                throw BudgetFailure(reason ?? "Account couldn’t load these settings (HTTP \(result.status)).")
            }
            return result.json
        }
        guard !session.isEmpty else { throw BudgetFailure("Confirm your identity again.") }
        let extra = ceremony.isEmpty ? "" : "; __Host-phooey_ceremony=" + ceremony
        let data: Data? = get ? nil : try (form.map { Data($0.utf8) } ?? body.encoded())
        let scopedPath =
            info["personal"].bool && (path.hasPrefix("account/") || path == "sessions")
            ? "native/personal/" + String(path.split(separator: "/").last!) : path
        let result = try await store.http.request(
            BudgetServer.hostedAccountOrigin + "/cloud/" + scopedPath, method: get ? "GET" : "POST",
            body: data,
            cookie: session + extra, form: form != nil)
        if let next = try? result.cookie("__Host-phooey_ceremony") { ceremony = next.value }
        if path == "signup/budget-email", result.status == 303 {
            if result.http.value(forHTTPHeaderField: "Location")?.contains("failed=1") == true {
                try await reload()
                throw BudgetFailure("Delivery failed. Cancel this change and try again.")
            }
            return [:]
        }
        let redirected =
            result.status == 303 && (path == "sessions" || path.hasPrefix("security/unlink?"))
        guard (200..<300).contains(result.status) || redirected else {
            if !result.json["ticket"].isNull { pending["ticket"] = result.json["ticket"] }
            if result.status == 401 {
                session = ""
                self.path = []
                info = .null
            }
            let reason = result.json["error"].string
            throw BudgetFailure(
                reason.isEmpty ? "Close settings and confirm your identity again." : reason)
        }
        return result.json
    }
    private func link(_ method: BudgetProvider) async throws {
        #if !BUDGET_UI_TESTS
            let path = "security/budget-link/" + method.rawValue
            let options = try await call(path + "/options")
            let token = try await NativeAuthorization.authorize(
                method, options, false, controller: controller)
            _ = try await call(path + "/finish", token)
            await changed()
        #endif
    }
    private func register() async throws {
        #if !BUDGET_UI_TESTS
            let options = try await call(
                "security/register/options",
                ["role": info["keys"].array.first?["role"] ?? "primary", "label": .string(label)])
            let value = try await NativeAuthorization.register(options, controller: controller)
            _ = try await call("security/register/finish", value)
            await changed()
        #endif
    }
}
