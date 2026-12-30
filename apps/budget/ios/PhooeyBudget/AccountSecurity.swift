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
                Label(store.session["name"].string, systemImage: "person.crop.circle.fill")
                    .font(.headline)
                if !personal || status["canManageProfile"].bool {
                    Button("Sign-in & Security", systemImage: "lock") {
                        deleting = false
                        security = true
                    }
                }
                if !personal && !status["sponsored"].bool {
                    NavigationLink {
                        PhooeyAccount(subscriptionOnly: true)
                    } label: {
                        Label("Subscription", systemImage: "creditcard")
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
        .navigationTitle("My Account")
        .task(id: store.online) { await load() }
        .sheet(isPresented: $security) {
            AccountSecurity(cancelStripe: false, deletionOnly: deleting)
        }
    }

    private func load() async {
        error = nil
        do { status = try await store.plan() }
        catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

// A fresh, in-memory portal session is confined to this sheet and this origin.
// Never use a Budget device credential for portal operations.
struct AccountSecurity: View {
    let cancelStripe: Bool
    var deletionOnly = false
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
    @State private var name = ""
    @State private var email = ""
    @State private var phone = ""
    @State private var backup = ""
    @State private var pass = ""
    @State private var code = ""
    @State private var secret = ""
    @State private var label = "iCloud Keychain"
    @State private var manage = false
    @State private var busy = false
    @State private var notice: String?
    @State private var issue: String?
    @State private var remove: JSON = .null
    @State private var cancelDone = false

    var body: some View {
        NavigationStack {
            Group {
                if info.isNull {
                    Welcome(
                        confirmAccount: { cookie in
                            session = cookie
                            try await reload()
                        })
                } else {
                    Form {
                        if let notice { Text(notice) }
                        if cancelStripe {
                            Section("Subscription") {
                                if !cancelDone {
                                    Button("Confirm Turn Off Renewal", role: .destructive) {
                                        perform {
                                            let reply = try await call("native/profile", ["action": "cancel-stripe"])
                                            notice = "Renewal is off. Access ends " + planDate(reply["end"]) + "."
                                            cancelDone = true
                                        }
                                    }
                                }
                            }
                        } else if deletionOnly || info["closureOnly"].bool {
                            if info["canClose"] != false { deletion }
                            else { Text("Account deletion is unavailable for this account.") }
                        } else {
                            profile
                            Section {
                                NavigationLink(info["personal"].bool ? "Budget Sign-In" : "Email & Password") {
                                    securityForm("Sign-In") {
                                        if info["personal"].bool { separateLogin } else { credentials }
                                    }
                                }
                                if !info["personal"].bool {
                                    NavigationLink("Sign-in Methods") { securityForm("Sign-in Methods") { providers } }
                                }
                                NavigationLink("Passkeys") { securityForm("Passkeys") { keys } }
                                NavigationLink("Two-Factor Authentication") { securityForm("Two-Factor Authentication") { secondFactor } }
                                NavigationLink("Devices") { securityForm("Devices") { devices } }
                            }
                            if info["canClose"] != false {
                                NavigationLink("Delete Account") { securityForm("Delete Account") { deletion } }
                            }
                        }
                    }.disabled(busy)
                }
            }
            .navigationTitle(info.isNull ? "Confirm Your Identity" : (deletionOnly ? "Delete Account" : cancelStripe ? "Subscription" : "Sign-in & Security"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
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
            Text("You’ll need to sign in again.")
        }
        .manageSubscriptionsSheet(isPresented: $manage)
        .task(id: session) {
            guard !session.isEmpty else { return }
            do { try await Task.sleep(for: .seconds(600)) } catch { return }
            session = ""
            dismiss()
        }
    }

    private func securityForm<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        Form {
            if let notice { Text(notice) }
            content()
        }
        .disabled(busy)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var profile: some View {
        Section {
            NavigationLink {
                securityForm("Display Name") {
                    TextField("Display name", text: $name)
                    Button("Save") {
                        perform {
                            _ = try await call("account/name", ["displayName": .string(name)])
                            try await reload()
                            notice = "Name saved."
                        }
                    }
                }
            } label: { LabeledContent("Name", value: info["name"].string) }
            contact("Backup Email", "backup-email", "backupEmail", $backup, .emailAddress)
            contact("Backup Phone", "backup-phone", "backupPhone", $phone, .phonePad)
        }
    }

    private func contact(_ title: String, _ field: String, _ key: String, _ value: Binding<String>, _ keyboard: UIKeyboardType) -> some View {
        NavigationLink {
            securityForm(title) {
                Section {
                    TextField(title, text: value).keyboardType(keyboard).textInputAutocapitalization(.never)
                    Button("Save") {
                        perform {
                            _ = try await call("account/" + field, ["value": .string(value.wrappedValue)])
                            try await reload()
                            notice = "Saved."
                        }
                    }
                } footer: { Text("Backup contacts are unverified.") }
            }
        } label: {
            LabeledContent(title, value: info[key].string.isEmpty ? "Add" : info[key].string)
        }
    }

    private var separateLogin: some View {
        Section("Separate Budget sign-in") {
            Text(info["email"].string)
            Text("The sponsor manages billing separately. Only you can change this sign-in.")
            if info["emailChange"].isNull {
                DisclosureGroup("Change Email") {
                    TextField("New email", text: $email).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Send Verification") {
                        perform {
                            let address = email.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
                            _ = try await call("signup/budget-email", form: "email=" + address + "&own=1")
                            try await reload()
                            notice = "Open the link in your email to verify the new address."
                        }
                    }.disabled(email.isEmpty)
                }
            } else {
                Text("Pending verification: " + info["emailChange"]["new_email"].string)
                Button("Cancel Email Change") {
                    perform {
                        _ = try await call(
                            "signup/budget-email",
                            form: "action=cancel&flow=" + info["emailChange"]["digest"].string)
                        try await reload()
                    }
                }
            }
        }
    }

    private var credentials: some View {
        Section("Email and password") {
            LabeledContent("Current email", value: info["email"].string)
            if pending.isNull {
                DisclosureGroup("Change Email") {
                    TextField("New email", text: $email).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Send Verification") { credential("email") }.disabled(email.isEmpty)
                }
                Button("Set or Change Password") { credential("password") }
            } else {
                if pending["step"].string == "password" {
                    SecureField("New password", text: $pass).textContentType(.newPassword)
                    Text("Use at least 8 characters, uppercase and lowercase letters, a number and a symbol.")
                    Button("Save Password") { credential("save") }
                } else {
                    Text("Enter the code sent to " + pending["email"].string)
                    TextField("Six-digit code", text: $code).textContentType(.oneTimeCode).keyboardType(
                        .numberPad)
                    Button("Verify") { credential("verify") }
                    Button("Resend Code") { credential("resend") }
                }
                Button("Cancel", role: .cancel) {
                    pending = .null
                    code = ""
                    pass = ""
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
            if !reply["saved"].isNull { await changed() } else { pending = reply }
        }
    }

    @State private var otpCode = ""
    private var providers: some View {
        Section("Sign-in methods") {
            ForEach(info["providers"].array) { item in
                Button("Unlink " + item["provider"].string.capitalized, role: .destructive) {
                    remove = [
                        "path": .string(
                            "security/unlink?provider=" + item["provider"].string + "&identity=" + item.id)
                    ]
                }
            }
            ForEach([BudgetProvider.apple, .google], id: \.self) { method in
                if !info["providers"].array.contains(where: { $0["provider"].string == method.rawValue }) {
                    Button("Link " + method.rawValue.capitalized) { perform { try await link(method) } }
                }
            }
        }
    }
    private var keys: some View {
        Section {
            ForEach(info["keys"].array) { key in
                LabeledContent(
                    key["label"].string, value: key["role"].string == "primary" ? "Sign-in" : "Second factor")
                Button("Remove " + key["label"].string, role: .destructive) {
                    remove = ["path": "security/remove-key", "id": key["id"]]
                }
            }
            DisclosureGroup("Add Passkey") {
                TextField("Passkey name", text: $label)
                Button("Continue") { perform { try await register() } }.disabled(label.isEmpty)
            }
        }
    }
    private var secondFactor: some View {
        Section {
            if info["otp"].bool {
                Button("Remove Authenticator", role: .destructive) {
                    remove = ["path": "security/remove-code"]
                }
            } else if secret.isEmpty {
                Button("Set Up Authenticator") {
                    perform { secret = try await call("security/setup-code")["secret"].string }
                }
            } else {
                Text("Enter this setup key in your authenticator app.")
                Text(secret).monospaced().textSelection(.enabled)
                TextField("Six-digit code", text: $otpCode).keyboardType(.numberPad).textContentType(
                    .oneTimeCode)
                Button("Enable Authenticator") {
                    perform {
                        _ = try await call("security/confirm-code", ["code": .string(otpCode)])
                        await changed()
                    }
                }
            }
        }
    }

    private var devices: some View {
        Section("Active sessions") {
            ForEach(info["sessions"].array) { device in
                VStack(alignment: .leading) {
                    Text(device["audience"].string)
                    if device["current"].bool {
                        Text("Current account session").font(.caption)
                    } else {
                        Button("Sign Out", role: .destructive) {
                            perform {
                                _ = try await call("sessions", form: "revoke=" + device.id)
                                try await reload()
                            }
                        }
                    }
                }
            }
            Text(
                "Each product has its own session. Signing out a Budget session may also sign out this device."
            ).font(.footnote)
        }
    }
    private var deletion: some View {
        Section("Delete account") {
            if review.isNull {
                Button("Review Account Deletion", role: .destructive) {
                    perform { review = try await call("native/closure", get: true) }
                }
            } else {
                Text(
                    review["personal"].bool
                        ? "This permanently deletes your Budget sign-in and owned household. The sponsor’s account and billing stay unchanged."
                        : "This permanently deletes your Phooey account and owned data in Budget, Finance and Invoicer. Save a copy first."
                )
                if !review["household"].isNull {
                    Text(
                        "Household: " + review["household"].string + " · " + String(review["people"].int)
                            + " other members lose access.")
                }
                let retiring = review["retiring"].array.map(\.string)
                if !retiring.isEmpty {
                    Text("You’re the last member of these households. Closing your account permanently deletes their financial history and files.")
                    Text(verbatim: retiring.joined(separator: "\n")).fontWeight(.medium)
                    Toggle("Permanently delete these households", isOn: $confirmRetirement)
                }
                if review["others"].int > 0 {
                    Text("You’ll also leave \(review["others"].int) other households. Their data stays intact.")
                }
                Text("You’ll be signed out immediately. Phooey will finish deleting your data in the background.")
                if review["apple"].bool {
                    Text("Deleting your account won’t cancel your Apple subscription. Cancel it separately with Apple. You can’t restore purchases to another Phooey account.")
                    Button("Manage Apple Subscription") { manage = true }
                }
                if info["providers"].array.contains(where: { $0["provider"].string == "apple" }) {
                    Text("After deletion, remove Phooey from Sign in with Apple in Settings under your name.")
                    Link("How to remove Sign in with Apple", destination: URL(string: "https://support.apple.com/102571")!)
                }
                TextField("Type CLOSE MY ACCOUNT", text: $confirmation).autocorrectionDisabled()
                    .textInputAutocapitalization(.characters)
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
                Button("Cancel", role: .cancel) {
                    review = .null
                    confirmation = ""
                    confirmRetirement = false
                }
            }
        }
    }
    private func reload() async throws {
        let next = try await call("native/profile", ["action": "profile"])
        guard !next.id.isEmpty, next.id == store.session["userId"].string else {
            session = ""
            throw BudgetFailure("Confirm with the same Phooey account you use in Budget.")
        }
        info = next
        name = next["name"].string
        backup = next["backupEmail"].string
        phone = next["backupPhone"].string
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
