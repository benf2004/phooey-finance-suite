import AuthenticationServices
import SwiftUI

struct FinanceSignInView: View {
  var cancellation = SignInCancellation.signOut
  @EnvironmentObject private var session: WorkspaceSession
  @Environment(\.authorizationController) private var controller
  @ViewState private var flow = FinanceSignIn()
  @ViewState private var step = FinanceSignIn.Step.choices
  @ViewState private var email = ""
  @ViewState private var password = ""
  @ViewState private var code = ""
  @ViewState private var reveal = false
  @ViewState private var notice: String?
  @ViewState private var resendAfter = Date.distantPast
  @ViewState private var task: Task<Void, Never>?
  private enum Field { case email, password, code }
  @FocusState private var focus: Field?

  var body: some View {
    GeometryReader { geometry in
      ScrollView {
        VStack(spacing: 16) {
          HStack(spacing: 8) {
            Image("PhooeyMark").resizable().scaledToFit().frame(maxWidth: 138)
            Text("finance").font(.system(.largeTitle, design: .rounded, weight: .bold))
              .foregroundStyle(Color.financeAction)
          }
          .dynamicTypeSize(...DynamicTypeSize.xLarge)
          .accessibilityElement(children: .ignore).accessibilityLabel("Phooey Finance")
          .padding(.bottom, 8)
          Text(title).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
          Text(instructions).foregroundStyle(.secondary).frame(maxWidth: 330)
          if let message = session.message ?? notice {
            Label(
              message,
              systemImage: session.message == nil ? "checkmark.circle" : "exclamationmark.circle"
            )
            .id(message)
            .onAppear { UIAccessibility.post(notification: .announcement, argument: message) }
          }
          if session.busy { ProgressView("Please wait…") }
          if step == .choices { choices } else { form }
        }
        .disabled(session.busy).multilineTextAlignment(.center)
        .frame(maxWidth: 440).padding(24)
        .frame(maxWidth: .infinity, minHeight: geometry.size.height)
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .background(Color(uiColor: .systemGroupedBackground).ignoresSafeArea())
    .onDisappear { task?.cancel() }
    .onChange(of: step) {
      switch step {
      case .password: focus = email.isEmpty ? .email : .password
      case .recover: focus = .email
      case .newPassword: focus = .password
      case .emailCode, .recoveryCode, .factor(true, _): focus = .code
      default: focus = nil
      }
    }
  }

  private var title: String {
    switch step {
    case .choices: session.expired ? "Sign in again" : "Your business at a glance"
    case .password: "Sign in with email"
    case .recover: "Reset your password"
    case .emailCode, .recoveryCode: "Check your email"
    case .newPassword: "Choose a password"
    case .factor: "Verify your sign-in"
    case .approve: "Open workspace?"
    }
  }

  private var instructions: String {
    switch step {
    case .choices:
      session.expired
        ? "Your session expired." : "Review cash flow, organize transactions and send invoices."
    case .password: "Use your Phooey Account email and password."
    case .recover: "Enter your email to request a reset code."
    case .emailCode, .recoveryCode: "Enter the six-digit code sent to " + email + "."
    case .newPassword:
      "Use at least 8 characters, including upper and lowercase letters, a number and a symbol."
    case .factor(true, true): "Enter a code from your authenticator app or use an enrolled key."
    case .factor(true, false): "Enter the six-digit code from your authenticator app."
    case .factor(false, _): "Use your enrolled passkey or security key."
    case .approve: "Allow Phooey Finance to access your business workspace on this device."
    }
  }

  @ViewBuilder private var choices: some View {
    VStack(spacing: 12) {
      ForEach([FinanceMethod.apple, .google, .email, .passkey], id: \.self) { method in
        Button {
          choose(method)
        } label: {
          HStack(spacing: 8) {
            if method == .google {
              Image("GoogleMark").resizable().scaledToFit().frame(width: 22, height: 22)
            } else {
              Image(
                systemName: method == .apple
                  ? "apple.logo" : method == .email ? "envelope" : "person.badge.key"
              )
              .font(.title3)
            }
            Text(method.title).font(.headline).fixedSize(horizontal: false, vertical: true)
          }
          .padding(.horizontal, 16).padding(.vertical, 8)
          .frame(maxWidth: .infinity, minHeight: 52)
          .foregroundStyle(method == .apple ? Color(uiColor: .systemBackground) : .primary)
          .background(
            method == .apple ? Color.primary : Color(uiColor: .secondarySystemGroupedBackground),
            in: Capsule()
          )
          .overlay { Capsule().strokeBorder(Color.secondary.opacity(0.28)) }
          .contentShape(Capsule())
        }
        .buttonStyle(.plain).accessibilityLabel(method.title)
        .accessibilityIdentifier("finance.signIn." + method.rawValue)
      }
    }
    if session.expired {
      Button(cancellation.label, role: .cancel) {
        cancellation.perform(clearSession: session.clearLocalSession)
      }
    } else {
      Button("Create an Account") { session.browserSignIn(.signup) }
        .font(.headline).frame(minHeight: 44)
    }
    Button("Sign in with Browser") { session.browserSignIn() }.frame(minHeight: 44)
  }

  @ViewBuilder private var form: some View {
    switch step {
    case .password, .recover, .newPassword:
      VStack(alignment: .leading, spacing: 10) {
        if step != .newPassword {
          Text("Email").font(.subheadline.weight(.medium))
          TextField("you@example.com", text: $email)
            .textContentType(.username).keyboardType(.emailAddress)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .accessibilityLabel("Email").focused($focus, equals: .email)
            .submitLabel(step == .recover ? .send : .next)
            .onSubmit { if step == .recover { submit() } else { focus = .password } }
            .padding().background(.background, in: RoundedRectangle(cornerRadius: 14))
        }
        if step != .recover {
          let label = step == .newPassword ? "New password" : "Password"
          Text(label).font(.subheadline.weight(.medium))
          HStack {
            Group {
              if reveal {
                TextField(label, text: $password)
              } else {
                SecureField(label, text: $password)
              }
            }
            .textContentType(step == .newPassword ? .newPassword : .password)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .accessibilityLabel(label).focused($focus, equals: .password)
            .submitLabel(.go).onSubmit(submit)
            Button {
              reveal.toggle()
              focus = .password
            } label: {
              Image(systemName: reveal ? "eye.slash" : "eye").frame(width: 44, height: 44)
            }.accessibilityLabel(reveal ? "Hide password" : "Show password")
          }.padding(.leading, 16).padding(.trailing, 6).padding(.vertical, 5)
            .background(.background, in: RoundedRectangle(cornerRadius: 14))
        }
      }.multilineTextAlignment(.leading)
      primary(
        step == .recover ? "Send Code" : step == .newPassword ? "Reset Password" : "Sign In", submit
      )
      if step == .password {
        Button("Forgot password?") { restart(.recover) }.frame(minHeight: 44)
      }
    case .emailCode, .recoveryCode, .factor:
      if step.needsCode {
        TextField("Six-digit code", text: $code)
          .keyboardType(.numberPad).textContentType(.oneTimeCode)
          .font(.title3.monospacedDigit()).focused($focus, equals: .code)
          .padding().background(.background, in: RoundedRectangle(cornerRadius: 14))
          .onSubmit(submit)
        primary("Verify Code", submit)
      }
      if case .factor(_, true) = step {
        Button("Use a Passkey or Security Key") { provider(.passkey, second: true) }.frame(
          minHeight: 44)
      }
      if step == .emailCode || step == .recoveryCode {
        TimelineView(.periodic(from: .now, by: 1)) { context in
          let wait = Int(ceil(resendAfter.timeIntervalSince(context.date)))
          Button(wait > 0 ? "Resend in \(wait)s" : "Resend Code") { resend() }
            .frame(minHeight: 44).disabled(wait > 0)
        }
      }
    case .approve:
      primary("Open Workspace", submit)
    case .choices: EmptyView()
    }
    if step == .recover || step == .recoveryCode || step == .newPassword {
      Button("Back to Sign In") { restart(.password) }.frame(minHeight: 44)
    } else {
      Button("Use Another Sign-In Method") { restart(.choices) }
        .frame(minHeight: 44)
    }
  }

  private func primary(_ title: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).font(.headline).frame(maxWidth: .infinity, minHeight: 36)
    }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
  }

  private func restart(_ next: FinanceSignIn.Step) {
    flow = FinanceSignIn()
    if next == .choices { email = "" }
    code = ""
    password = ""
    reveal = false
    session.message = nil
    notice = nil
    step = next
  }

  private func choose(_ method: FinanceMethod) {
    restart(.choices)
    switch method {
    case .email: step = .password
    case .google where !FinanceAuthorization.googleConfigured: session.browserSignIn(.google)
    default: provider(method)
    }
  }

  private func provider(_ method: FinanceMethod, second: Bool = false) {
    run {
      try await flow.provider(method, second: second) { method, options, second in
        try await FinanceAuthorization.authorize(
          method, options: options, second: second, controller: controller)
      }
    }
  }

  private func resend() {
    run {
      if step == .emailCode {
        try await flow.sendEmailCode()
      } else {
        _ = try await flow.recover(email)
      }
      notice = "A new code was requested."
      return step
    }
  }

  private func submit() {
    run {
      switch step {
      case .password: return try await flow.password(email: email, password: password)
      case .recover: return try await flow.recover(email)
      case .newPassword:
        let next = try await flow.reset(password)
        notice = "Password reset. Sign in with your new password."
        return next
      case .emailCode, .recoveryCode, .factor: return try await flow.verify(code, step: step)
      case .approve:
        let grant = try await flow.approve()
        try await session.redeem(grant.code, grant.verifier)
        return .choices
      case .choices: return .choices
      }
    }
  }

  private func run(_ action: @escaping @MainActor () async throws -> FinanceSignIn.Step) {
    guard !session.busy else { return }
    session.busy = true
    session.message = nil
    notice = nil
    focus = nil
    task = Task { @MainActor in
      defer {
        session.busy = false
        task = nil
      }
      do {
        let next = try await action()
        try Task.checkCancellation()
        password = ""
        reveal = false
        code = ""
        if next == .emailCode || next == .recoveryCode {
          resendAfter = Date().addingTimeInterval(30)
        }
        step = next
      } catch is CancellationError {
      } catch let error as ASAuthorizationError where error.code == .canceled {
      } catch is ASAuthorizationError {
        session.message = "Couldn’t verify your sign-in. Try again or use your browser."
      } catch {
        guard !Task.isCancelled else { return }
        if step == .approve { restart(.choices) }
        if step.needsCode { code = "" }
        session.message = error.localizedDescription
      }
    }
  }
}
