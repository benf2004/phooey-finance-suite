import AuthenticationServices
import SwiftUI

extension HostedSignIn.Step {
    fileprivate var providers: [BudgetProvider] {
        switch self {
        case .signIn: BudgetProvider.allCases
        case .signUp: [.apple, .google]
        default: []
        }
    }

    fileprivate var heading: String {
        switch self {
        case .signIn: "Welcome back"
        case .signUp: "Create an account"
        case .verifySignup, .verifyReset, .verifyEmail: "Check your email"
        case .create, .providerProfile: "Your details"
        case .recover: "Forgot password?"
        case .reset: "Reset password"
        case .authenticator: "Authenticator code"
        }
    }
    fileprivate var action: String {
        switch self {
        case .signIn: "Sign In"
        case .signUp: "Continue"
        case .recover: "Send Code"
        case .verifyReset, .verifySignup, .verifyEmail, .authenticator: "Verify Code"
        case .create, .providerProfile: "Create Account"
        case .reset: "Reset Password"
        }
    }
}

struct Welcome: View {
    var confirmAccount: ((String) async throws -> Void)? = nil
    @State private var restoring = false
    @State private var emailForm = false
    private var choosingMethod: Bool { stage == .signIn && !emailForm }
    private var allowsSignup: Bool { confirmAccount == nil && !restoring }
    private var landing: Bool { allowsSignup && choosingMethod }

    @Environment(\.authorizationController) private var controller
    @Environment(\.colorScheme) private var scheme
    private var keyOnly: Bool { stage == .authenticator && auth?.allowsCode == false }
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(BudgetStore.self) private var store
    @State private var activeProvider: BudgetProvider?
    @State private var preparedGoogle: HostedSignIn?
    @State private var providerIssue: ProviderIssue?
    private struct ProviderIssue: Identifiable {
        let id: BudgetProvider
        let message: String
        var requiresLink = false
    }
    @State private var stage: HostedSignIn.Step = .signIn
    @State private var email = ""
    @State private var password = ""
    @State private var name = ""
    @State private var code = ""
    @State private var auth: HostedSignIn?
    @State private var serverSheet = false
    @State private var request: Task<Void, Never>?
    @State private var issue: String?
    @State private var notice: String?
    @FocusState private var field: Field?
    private enum Field { case email, password, code, name }
    private var busy: Bool { request != nil || store.busy }

    var body: some View {
        GeometryReader { geometry in
            welcome(compact: geometry.size.width < 390 || geometry.size.height < 730)
        }
        .background(Color.budgetCanvas)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                if !choosingMethod {
                    Button("Back", systemImage: "chevron.left", action: back)
                        .disabled(busy)
                } else if restoring {
                    Button("Cancel") {
                        cancel()
                        restoring = false
                    }.disabled(store.busy)
                }
            }
        }
        .alert(item: $providerIssue) { issue in
            if issue.requiresLink {
                return Alert(
                    title: Text("This email already has a Phooey account"),
                    message: Text(issue.message),
                    primaryButton: .default(Text("Sign In")) { showPassword() },
                    secondaryButton: .cancel(Text("Cancel")))
            }
            return Alert(title: Text(issue.id.failureTitle), message: Text(issue.message), dismissButton: .default(Text("OK")))
        }
        .sheet(isPresented: $serverSheet) { ServerSignIn() }
        .onAppear {
            guard store.server.isHosted, preparedGoogle == nil, !busy else { return }
            let client = HostedSignIn(http: store.http, accountOnly: confirmAccount != nil)
            client.prepareGoogle()
            preparedGoogle = client
        }
        .onDisappear {
            preparedGoogle?.discardGoogle()
            preparedGoogle = nil
            if !store.authenticated { cancel() }
        }
    }

    private func welcome(compact: Bool) -> some View {
        ScrollView {
            VStack(spacing: compact ? 10 : 20) {
                if landing {
                    introduction
                } else {
                    header
                }
                if choosingMethod {
                    methods
                } else {
                    form(compact: compact)
                }
            }
            .frame(maxWidth: 440).padding(.horizontal, 24).padding(.vertical, compact ? 8 : 24)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollDismissesKeyboard(.interactively)
        .clipped()
        .id(textSize)
        .id(stage)
        .id(emailForm)
    }

    private var introduction: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Image("PhooeyMark").resizable().scaledToFit().frame(maxWidth: 138)
                Text("budget").font(.system(.largeTitle, design: .rounded, weight: .bold))
                    .foregroundStyle(Color.budgetAction)
            }
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .accessibilityElement(children: .ignore).accessibilityLabel("Phooey Budget")
            .padding(.bottom, 8)
            Text("Plan your spending.").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
            Text("Track expenses and see what’s left in each category.")
                .foregroundStyle(Color.budgetMuted).frame(maxWidth: 330)
        }
        .multilineTextAlignment(.center)
    }

    private var methods: some View {
        VStack(spacing: 12) {
            ForEach(stage.providers.filter { $0 != .passkey }, id: \.self) { method in
                providerButton(method)
            }
            let shape = methodShape
            Button {
                reset(to: allowsSignup ? .signUp : .signIn)
                emailForm = true
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: "envelope").font(.title3).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .frame(minWidth: 24).accessibilityHidden(true)
                    Text("Continue with Email").font(.headline).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16).padding(.vertical, textSize.isAccessibilitySize ? 12 : 6)
                .frame(maxWidth: .infinity, minHeight: 52)
                .foregroundStyle(Color.budgetInk)
                .background(Color.budgetCard, in: shape)
                .overlay { shape.strokeBorder(Color.secondary.opacity(0.28)) }
                .contentShape(shape)
            }
            .buttonStyle(.plain).disabled(busy)
            if stage.providers.contains(.passkey) {
                providerButton(.passkey)
            }
            if let notice { authMessage(notice) }
            if landing {
                VStack(spacing: 4) {
                    Text("New accounts get 30 days free.").font(.subheadline.weight(.semibold))
                    Text("Includes Budget, Finance and Invoicer. No card required.")
                        .font(.footnote).foregroundStyle(Color.budgetMuted)
                }.multilineTextAlignment(.center).padding(.top, 6)
            }
            if allowsSignup {
                Text("By continuing, you confirm you’re at least 18 and agree to the [Terms](https://legal.phooey.foo/terms/). Read our [Privacy Policy](https://legal.phooey.foo/privacy/).")
                    .font(.footnote).multilineTextAlignment(.center)
                    .foregroundStyle(Color.budgetMuted)
            }
            if landing {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 18) { otherOptions }.fixedSize(horizontal: true, vertical: false)
                    VStack(spacing: 0) { otherOptions }
                }
                .font(.footnote).tint(Color.budgetMuted).disabled(busy)
            }
        }
    }

    @ViewBuilder private var otherOptions: some View {
        Button {
            reset(to: .signIn)
            restoring = true
        } label: {
            Text("Restore Purchases").frame(minHeight: 44).contentShape(Rectangle())
        }
        Button { serverSheet = true } label: {
            Text("Connect to your server").frame(minHeight: 44).contentShape(Rectangle())
        }.accessibilityIdentifier("connectServer")
    }

    private var submitLabel: String {
        if stage.needsName { return "Create Account & Start Trial" }
        return stage.action
    }

    private func form(compact: Bool) -> some View {
        VStack(spacing: compact ? 8 : 12) {
            if !keyOnly { fields.disabled(busy) }
            if let issue { authMessage(issue, error: true) }
            if let notice { authMessage(notice) }
            if stage == .create || stage == .reset {
                Text("8+ characters, upper and lowercase, a number and a symbol.")
                    .font(.subheadline).foregroundStyle(Color.budgetMuted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if busy && activeProvider == nil {
                HStack {
                    ProgressView()
                    Button("Cancel") { cancel() }.frame(minHeight: 44)
                }
            } else {
                if !keyOnly {
                    authPrimary(
                        submitLabel,
                        id: "signInSubmit", disabled: stage.needsCode && !completeCode
                    ) { submit(stage) }
                }
                if stage == .authenticator, let auth, auth.allowsKey {
                    Button("Use a security key") {
                        run { try await apply(auth.verifyKey(authorize: authorize)) }
                    }.frame(minHeight: 44)
                }
                secondaryActions
            }
        }
        .disabled(activeProvider != nil)
    }

    private var heading: String {
        if keyOnly { return "Verify with a security key" }
        if choosingMethod {
            if restoring { return "Restore purchases" }
            return "Sign in to Budget"
        }
        switch stage {
        case .signIn: return "Sign in with email"
        case .signUp: return "Enter your email"
        case .providerProfile: return "What’s your name?"
        case .create: return "Finish signing up"
        default: return stage.heading
        }
    }

    private var header: some View {
        VStack(spacing: 8) {
            if !choosingMethod {
                Image("PhooeyMark").resizable().scaledToFit().frame(width: 122)
                    .accessibilityLabel("Phooey!")
                    .accessibilityIdentifier("authWordmark")
                    .padding(.bottom, 8)
            }
            Text(heading).font(.title.bold()).foregroundStyle(Color.budgetInk)
                .accessibilityAddTraits(.isHeader)
            if stage == .providerProfile {
                if let address = auth?.providerEmail { Text(address) }
                Text("This is the name your household will see.")
            } else if stage.needsCode {
                if stage == .authenticator {
                    Text("Enter the 6-digit code from your authenticator app.")
                } else {
                    Text("Enter the 6-digit code sent to")
                    Text(email).fontWeight(.semibold)
                }
            } else if stage == .create || stage == .reset {
                Text(email)
            } else if restoring && stage == .signIn {
                Text("Sign in with the Phooey account you used to subscribe.")
            }
        }
        .foregroundStyle(Color.budgetMuted).multilineTextAlignment(.center)
    }

    @ViewBuilder private var fields: some View {
        if stage.needsCode {
            VerificationCodeField(code: $code, focused: field == .code) { submit(stage) }
                .focused($field, equals: .code)
                .onTapGesture { field = .code }
                .onSubmit { submit(stage) }
        } else {
            accountFields
        }
    }

    private var accountFields: some View {
        VStack(alignment: .leading, spacing: 0) {
            if stage.needsEmail {
                AuthField("Email", icon: "envelope") {
                    let prompt = Text(verbatim: textSize.isAccessibilitySize ? "Required" : "Email")
                        .foregroundColor(.budgetMuted)
                    TextField("Email", text: $email, prompt: prompt)
                        .textContentType(.username).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().focused($field, equals: .email)
                        .submitLabel(stage == .recover ? .send : .next)
                        .onSubmit { if stage == .signIn { field = .password } else { submit(stage) } }
                        .accessibilityIdentifier("signInEmail")
                        .accessibilityHint("Use your Phooey account email.")
                }
            }
            if stage.needsName {
                AuthField("Name", icon: "person") {
                    let prompt = Text(verbatim: textSize.isAccessibilitySize ? "Required" : "Name")
                        .foregroundColor(.budgetMuted)
                    TextField("Name", text: $name, prompt: prompt)
                        .textContentType(.name)
                        .focused($field, equals: .name).submitLabel(stage.needsPassword ? .next : .done)
                        .onSubmit { field = stage.needsPassword ? .password : nil }
                        .accessibilityIdentifier("signupName")
                }
            }
            if stage.needsPassword {
                if stage != .reset { Divider() }
                AuthField(stage == .signIn ? "Password" : "New Password", icon: "lock") {
                    SecretInput(
                        value: $password, title: stage == .signIn ? "Password" : "New password",
                        id: "signInPassword", type: stage == .signIn ? .password : .newPassword
                    )
                    .focused($field, equals: .password).onSubmit { submit(stage) }
                }
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 4)
        .background(Color.budgetCard, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    @ViewBuilder private var secondaryActions: some View {
        if stage == .signIn {
            Button { reset(to: .recover) } label: {
                Text("Forgot Password?").frame(minHeight: 44).contentShape(Rectangle())
            }
        } else if stage.needsCode && stage != .authenticator {
            Button {
                if stage == .verifyEmail {
                    run {
                        try await auth?.resendEmail()
                        code = ""
                        notice = "New code sent."
                    }
                } else {
                    submit(stage == .verifyReset ? .recover : .signUp)
                }
            } label: {
                Text("Resend Code").frame(minHeight: 44).contentShape(Rectangle())
            }
        }
    }

    private func showPassword() {
        reset(to: .signIn)
        emailForm = true
    }

    private func back() {
        switch stage {
        case .signUp, .providerProfile: reset(to: .signIn)
        case .signIn where allowsSignup, .verifySignup, .create:
            reset(to: .signUp)
            emailForm = true
        case .recover: showPassword()
        case .verifyReset, .reset: reset(to: .recover)
        default: reset(to: .signIn)
        }
    }

    private func reset(to step: HostedSignIn.Step) {
        field = nil
        password = ""
        code = ""
        name = ""
        issue = nil
        notice = nil
        auth = nil
        emailForm = false
        stage = step
    }

    private func cancel(returningTo step: HostedSignIn.Step = .signIn) {
        request?.cancel()
        request = nil
        activeProvider = nil
        reset(to: step)
    }

    private func authorize(_ method: BudgetProvider, _ options: JSON, _ second: Bool) async throws -> JSON {
        #if BUDGET_UI_TESTS
            if ProcessInfo.processInfo.arguments.contains("-holdProvider") {
                try await Task.sleep(for: .seconds(30))
            }
            if ProcessInfo.processInfo.arguments.contains("-existingProvider")
                || ProcessInfo.processInfo.arguments.contains("-linkRequired")
                || (allowsSignup && ProcessInfo.processInfo.arguments.contains("-newProvider")) {
                if ProcessInfo.processInfo.arguments.contains("-providerName") { name = "Rain" }
                return ["identityToken": "testToken"]
            }
            throw CancellationError()
        #else
            let receiveName: ((String) -> Void)? = allowsSignup && !second && method != .passkey ? { name = $0 } : nil
            return try await NativeAuthorization.authorize(
                method, options, second, controller: controller, signupName: receiveName)
        #endif
    }

    private func provider(_ method: BudgetProvider) {
        guard !busy else { return }
        let client: HostedSignIn
        if method == .google, let preparedGoogle {
            client = preparedGoogle
            self.preparedGoogle = nil
        } else {
            client = HostedSignIn(http: store.http, accountOnly: confirmAccount != nil)
        }
        auth = client
        let signup = allowsSignup && method != .passkey
        name = ""
        run(provider: method) {
            let result = try await client.provider(method, signup: signup, authorize: authorize)
            try Task.checkCancellation()
            // The verified provider challenge is the only authority for identity.
            // A supplied name is used only to finish a new account's profile.
            if case .next(.providerProfile) = result, let display = HostedSignIn.displayName(name) {
                try await apply(client.submit(.providerProfile, address: "", name: display))
            } else {
                try await apply(result)
            }
        }
    }

    private var completeCode: Bool {
        code.count == 6 && code.allSatisfy { $0.isASCII && $0.isNumber }
    }

    private func submit(_ step: HostedSignIn.Step) {
        guard !busy, !step.needsCode || completeCode else { return }
        let client = auth ?? HostedSignIn(http: store.http, accountOnly: confirmAccount != nil)
        auth = client
        run {
            try await apply(client.submit(step, address: email, password: password, code: code, name: name))
        }
    }

    private func apply(_ response: HostedSignIn.Result) async throws {
        try Task.checkCancellation()
        password = ""
        code = ""
        switch response {
        case .next(let next):
            if stage == next { notice = "New code sent." }
            stage = next
            if next == .signIn { field = .password }
        case .confirmedAccount(let cookie): try await confirmAccount?(cookie)
        case .session(let value):
            let entry: BudgetEntry = restoring ? .restore
                : auth?.createdAccount == true ? .newAccount : .signIn
            try await store.signIn(value, entry: entry)
        case .returnToLogin(let text):
            showPassword()
            notice = text
        }
    }

    private func run(provider: BudgetProvider? = nil, _ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        field = nil
        issue = nil
        notice = nil
        activeProvider = provider
        request = Task {
            defer {
                if !Task.isCancelled {
                    activeProvider = nil
                    request = nil
                }
            }
            do { try await operation() }
            catch is CancellationError {}
            catch let error as ASAuthorizationError where error.code == .canceled {}
            catch let conflict as HostedSignIn.LinkRequired {
                guard !Task.isCancelled else { return }
                let method = conflict.provider
                // The provider challenge is spent, including a conflict at profile completion.
                reset(to: .signIn)
                providerIssue = ProviderIssue(
                    id: method,
                    message: "Sign in with your usual method. Then open Profile and Security and choose Link "
                        + method.rawValue.capitalized + ".",
                    requiresLink: true)
            }
            catch {
                guard !Task.isCancelled else { return }
                if let provider {
                    providerIssue = ProviderIssue(id: provider, message: provider.failureMessage(error))
                } else if stage == .authenticator, error is ASAuthorizationError {
                    issue = "Couldn’t verify the security key. Try again."
                } else {
                    issue = error.localizedDescription
                }
            }
        }
    }
}

private struct ServerSignIn: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var address = ""
    @State private var key = ""
    @State private var checked: BudgetServer?
    @State private var request: Task<Void, Never>?
    @State private var issue: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if !textSize.isAccessibilitySize {
                        Image(systemName: "server.rack").font(.largeTitle).foregroundStyle(.tint).accessibilityHidden(
                            true)
                    }
                    Text("Connect to server").font(.largeTitle.bold()).foregroundStyle(Color.budgetInk)
                        .accessibilityAddTraits(.isHeader)
                    if let server = checked {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("Self-hosted Budget", systemImage: "lock.fill").font(.subheadline)
                            Text(server.base).font(.headline).foregroundStyle(Color.budgetInk)
                                .textSelection(.enabled).accessibilityIdentifier("checkedServer")
                        }
                        AuthField("Access Key", icon: "key", showsLabel: true) {
                            SecretInput(value: $key, title: "Owner or member key", id: "serverKey", type: .password)
                                .onSubmit { connect() }
                        }.budgetSurface().disabled(request != nil)
                        Text("Use a key issued by this server only.")
                    } else {
                        Text("Use HTTPS. Include /budget for the Phooey suite.")
                        AuthField("Server Address", icon: "globe", showsLabel: true) {
                            let prompt = Text(
                                verbatim: textSize.isAccessibilitySize ? "https://" : "https://budget.example.com"
                            )
                            .foregroundColor(.budgetMuted)
                            TextField("Server Address", text: $address, prompt: prompt).keyboardType(.URL)
                                .textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                                .submitLabel(.go).onSubmit { connect() }.accessibilityIdentifier("serverAddress")
                        }.budgetSurface().disabled(request != nil)
                    }
                    if let issue { authMessage(issue, error: true) }
                    if request != nil {
                        ProgressView(checked == nil ? "Checking server…" : "Signing in…")
                            .frame(maxWidth: .infinity)
                    } else {
                        authPrimary(
                            checked == nil ? "Check Server" : "Sign In",
                            id: checked == nil ? "checkServer" : "submitServer", perform: connect)
                        if checked != nil {
                            Button("Change Server") {
                                checked = nil
                                key = ""
                                issue = nil
                            }.frame(maxWidth: .infinity, minHeight: 44)
                        }
                    }
                }
                .foregroundStyle(Color.budgetMuted)
                .frame(maxWidth: 440).padding(24).frame(maxWidth: .infinity)
            }
            .background(Color.budgetCanvas)
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        cancel()
                        dismiss()
                    }
                }
            }
        }
        .onDisappear { if !store.authenticated { cancel() } }
    }

    private func cancel() {
        request?.cancel()
        key = ""
    }

    private func connect() {
        guard request == nil else { return }
        issue = nil
        request = Task {
            defer { request = nil }
            do {
                if let server = checked {
                    let value = try await store.http.connect(server, key: key)
                    key = ""
                    try await store.signIn(value)
                } else {
                    checked = try await store.http.discover(address)
                }
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }
}

struct VerificationCodeField: View {
    @Binding var code: String
    let focused: Bool
    let onComplete: () -> Void
    @State private var selection: TextSelection?
    @State private var lastAttempt: String?
    private let length = 6

    var body: some View {
        let digits = Array(code.prefix(length))
        HStack(spacing: 8) {
            ForEach(0..<length, id: \.self) { index in
                let active = focused && index == activeIndex
                let box = RoundedRectangle(cornerRadius: 14, style: .continuous)
                Text(index < digits.count ? String(digits[index]) : " ")
                    .font(.title.bold().monospacedDigit())
                    .foregroundStyle(Color.budgetInk)
                    .lineLimit(1).minimumScaleFactor(0.5)
                    .frame(maxWidth: .infinity, minHeight: 60)
                    .background(Color.budgetCard, in: box)
                    .overlay {
                        box.strokeBorder(
                            active ? Color.accentColor : Color.budgetMuted.opacity(0.24),
                            lineWidth: active ? 2 : 1)
                    }
            }
        }
        .accessibilityHidden(true)
        .overlay {
            // Keep one native input for Paste, one-time-code AutoFill and VoiceOver.
            GeometryReader { geometry in
                TextField("", text: $code, selection: $selection)
                    .keyboardType(.numberPad).textContentType(.oneTimeCode)
                    .foregroundStyle(.clear).tint(.clear)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Six-digit code")
                    .accessibilityIdentifier("verificationCode")
                    .simultaneousGesture(SpatialTapGesture().onEnded { tap in
                        selectDigit(at: tap.location.x, width: geometry.size.width)
                    })
                    .onChange(of: code, handleCodeChange)
            }
        }
        .environment(\.layoutDirection, .leftToRight)
    }

    private func selectDigit(at x: CGFloat, width: CGFloat) {
        guard width > 0, !code.isEmpty else { return }
        let index = Int(x / width * CGFloat(length))
        let start = code.index(code.startIndex, offsetBy: min(max(index, 0), code.count))
        selection = start == code.endIndex
            ? TextSelection(insertionPoint: start)
            : TextSelection(range: start..<code.index(after: start))
    }

    private func handleCodeChange(_ old: String, _ value: String) {
        let digits = value.filter { $0.isASCII && $0.isNumber }
        // A complete pasted code replaces a partially typed prefix.
        let replacesCode = digits.hasPrefix(old) && digits.count == old.count + length
        let cleaned = String(replacesCode ? digits.suffix(length) : digits.prefix(length))
        if cleaned != value {
            code = cleaned
            selection = TextSelection(insertionPoint: cleaned.endIndex)
            return
        }
        // Only submit a new, complete code, including after paste normalization.
        guard value.count == length else {
            lastAttempt = nil
            return
        }
        guard value != lastAttempt else { return }
        lastAttempt = value
        onComplete()
    }

    private var activeIndex: Int {
        if case .selection(let range) = selection?.indices, range.lowerBound < code.endIndex {
            return code.distance(from: code.startIndex, to: range.lowerBound)
        }
        return min(code.count, length - 1)
    }
}

struct SecretInput: View {
    @Binding var value: String
    let title: String
    let id: String
    let type: UITextContentType
    @State private var visible = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: 4) {
            Group {
                let placeholder = Text(verbatim: textSize.isAccessibilitySize ? "Required" : title).foregroundColor(
                    .budgetMuted)
                if visible {
                    TextField(title, text: $value, prompt: placeholder)
                } else {
                    SecureField(title, text: $value, prompt: placeholder)
                }
            }
            .textContentType(type).textInputAutocapitalization(.never).autocorrectionDisabled()
            .submitLabel(.go).privacySensitive().accessibilityIdentifier(id)
            Button {
                visible.toggle()
            } label: {
                Image(systemName: visible ? "eye.slash" : "eye")
                    .imageScale(textSize.isAccessibilitySize ? .small : .medium)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(Color.budgetMuted)
            .accessibilityLabel(visible ? "Hide \(title)" : "Show \(title)")
        }
        .onChange(of: phase) { if phase != .active { visible = false } }
        .onChange(of: enabled) { if !enabled { visible = false } }
    }
}

private func authPrimary(_ title: String, id: String, disabled: Bool = false, perform: @escaping () -> Void) -> some View {
    Button(action: perform) {
        Text(title).font(.headline).foregroundStyle(disabled ? Color.budgetMuted : Color(uiColor: .systemBackground))
            .frame(maxWidth: .infinity, minHeight: 24)
    }
    .buttonStyle(.borderedProminent).controlSize(.large).buttonBorderShape(.capsule)
    .disabled(disabled)
    .accessibilityIdentifier(id)
}

extension Welcome {
    private var methodShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: textSize.isAccessibilitySize ? 24 : 32, style: .continuous)
    }

    private func providerButton(_ method: BudgetProvider) -> some View {
        let shape = methodShape
        let working = activeProvider == method
        let appleBackground = scheme == .dark ? Color.white : Color.black
        let appleLabel = scheme == .dark ? Color.black : Color.white
        return Button {
            if working { cancel(returningTo: stage) } else { provider(method) }
        } label: {
            HStack(spacing: 9) {
                Group {
                    switch method {
                    case .apple: Image(systemName: "apple.logo")
                    case .google: Image("GoogleMark").resizable().scaledToFit().frame(width: 20, height: 20)
                    case .passkey: Image(systemName: "person.badge.key.fill")
                    }
                }
                .font(.title3).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .frame(minWidth: 24).accessibilityHidden(true)
                Text(method.title).font(.headline).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Measure the normal label even while waiting so the form stays in place.
            .opacity(working ? 0 : 1)
            .overlay {
                if working {
                    HStack(spacing: 10) {
                        ProgressView().tint(method == .apple ? appleLabel : .primary)
                        Text("Cancel").font(.headline)
                    }
                }
            }
            .padding(.horizontal, 16).padding(.vertical, textSize.isAccessibilitySize ? 12 : 6)
            .frame(maxWidth: .infinity, minHeight: 52)
            .foregroundStyle(method == .apple ? appleLabel : Color.budgetInk)
            .background(method == .apple ? appleBackground : Color.budgetCard, in: shape)
            .overlay { shape.strokeBorder(Color.secondary.opacity(0.28), lineWidth: method == .apple ? 0 : 1) }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(busy && (!working || store.busy))
        .accessibilityLabel(working ? "Cancel sign-in" : method.title)
        .accessibilityIdentifier("signIn." + method.rawValue)
    }
}

private struct AuthField<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let label: String
    let icon: String
    let showsLabel: Bool
    let content: Content

    init(_ label: String, icon: String, showsLabel: Bool = false, @ViewBuilder content: () -> Content) {
        self.label = label
        self.icon = icon
        self.showsLabel = showsLabel
        self.content = content()
    }

    var body: some View {
        HStack(spacing: 12) {
            if !textSize.isAccessibilitySize {
                Image(systemName: icon).foregroundStyle(Color.budgetMuted).frame(width: 24).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 0) {
                if showsLabel || textSize.isAccessibilitySize {
                    Text(label).font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
                        .accessibilityHidden(true)
                }
                content.frame(minHeight: 44).foregroundStyle(Color.budgetInk)
            }
        }.padding(.vertical, 6)
    }
}

private func authMessage(_ text: String, error: Bool = false) -> some View {
    Label(text, systemImage: error ? "exclamationmark.circle" : "info.circle")
        .font(.subheadline).foregroundStyle(error ? Color.budgetNegative : Color.budgetMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear { AccessibilityNotification.Announcement(text).post() }
}
