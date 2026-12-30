import CryptoKit
import Foundation
import Security

func base64URL(_ data: Data) -> String {
  data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}
func randomSecret() throws -> String {
  var bytes = [UInt8](repeating: 0, count: 32)
  guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
    throw URLError(.unknown)
  }
  return base64URL(Data(bytes))
}

struct WorkspaceError: LocalizedError {
  static let sessionExpired = WorkspaceError(
    "Your session expired. Sign in to continue.", status: 401)

  let errorDescription: String?
  let status: Int?
  init(_ text: String, status: Int? = nil) {
    errorDescription = text
    self.status = status
  }
}

// A sheet opened by an editor can return there without tearing down the workspace.
enum SignInCancellation {
  case signOut
  case dismiss(String, () -> Void)

  var label: String {
    switch self {
    case .signOut: "Return to Sign In"
    case .dismiss(let label, _): label
    }
  }

  @MainActor func perform(clearSession: () -> Void) {
    switch self {
    case .signOut: clearSession()
    case .dismiss(_, let dismiss): dismiss()
    }
  }
}

struct MobileProof {
  let verifier: String
  let state: String
  var challenge: String { base64URL(Data(SHA256.hash(data: Data(verifier.utf8)))) }

  init() throws {
    verifier = try randomSecret()
    state = try randomSecret()
  }

  func code(from callback: String) throws -> String {
    let fields = try parameters(callback, endpoint: "phooeyfinance://signin")
    guard fields["state"] == state, let code = fields["code"], isToken(code) else {
      throw interrupted
    }
    return code
  }
}

private let interrupted = WorkspaceError("Sign-in expired. Start again.")
private func isToken(_ value: String) -> Bool {
  value.range(of: #"^[A-Za-z0-9_-]{43}\z"#, options: .regularExpression) != nil
}

// Only Account login states may carry a suite presentation prefix.
private func isLoginState(_ value: String) -> Bool {
  if isToken(value) { return true }
  return ["bundle.", "bundle-split."].contains { prefix in
    value.hasPrefix(prefix) && isToken(String(value.dropFirst(prefix.count)))
  }
}

private func parameters(_ target: String, endpoint: String) throws -> [String: String] {
  guard target.hasPrefix(endpoint + "?"), !target.contains("#"),
    let items = URLComponents(string: target.replacingOccurrences(of: "+", with: "%20"))?.queryItems
  else { throw interrupted }
  var fields: [String: String] = [:]
  for item in items {
    guard let value = item.value, fields[item.name] == nil else { throw interrupted }
    fields[item.name] = value
  }
  return fields
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

// This transport never shares cookies or follows a Location header, including
// during the final cross-host workspace ticket exchange.
let signInTransport: URLSession = {
  let config = URLSessionConfiguration.ephemeral
  config.httpShouldSetCookies = false
  config.httpCookieStorage = nil
  config.urlCredentialStorage = nil
  config.urlCache = nil
  config.timeoutIntervalForRequest = 25
  return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
}()

enum FinanceMethod: String {
  case apple, google, email, passkey, signup
  var title: String {
    switch self {
    case .apple: "Continue with Apple"
    case .google: "Continue with Google"
    case .email: "Continue with Email"
    case .passkey: "Use a Passkey"
    case .signup: "Create an Account"
    }
  }
}

@MainActor
final class FinanceSignIn {
  enum Step: Equatable {
    case choices, password, emailCode
    case signup, signupCode
    case profile(password: Bool)
    case setup
    case factor(code: Bool, key: Bool)
    case approve
    case recover, recoveryCode, newPassword

    var needsCode: Bool {
      switch self {
      case .emailCode, .signupCode, .recoveryCode, .factor(true, _): true
      default: false
      }
    }
  }

  struct Options: Decodable {
    struct Credential: Decodable { let id: String }
    let nonce, clientID, serverClientID, rpId, challenge: String?
    let allowCredentials: [Credential]?
  }
  typealias Authorize = @MainActor (FinanceMethod, Options, Bool) async throws -> Data
  typealias Fetch = (URLRequest) async throws -> (Data, URLResponse)
  static let account = "https://account.phooey.foo"
  private let fetch: Fetch
  private var proof: MobileProof?
  private var mobile = ""
  private var login: [String: String] = [:]
  private var verification = ""
  private var accountSession = ""
  private var pending = ""
  private var address = ""
  private var resetCode = ""
  private var signupChallenge = ""
  private var signupTicket = ""
  private var providerTicket = ""
  private var profileCookie = ""
  private(set) var verifiedEmail = ""

  init(fetch: @escaping Fetch = { try await signInTransport.data(for: $0) }) {
    self.fetch = fetch
  }

  private struct Reply {
    let data: Data
    let http: HTTPURLResponse
    var status: Int { http.statusCode }
    var location: String { http.value(forHTTPHeaderField: "Location") ?? "" }
    func decode<T: Decodable>(_ type: T.Type) throws -> T {
      guard let value = try? JSONDecoder().decode(type, from: data) else { throw interrupted }
      return value
    }

    // Account issues Max-Age cookies without Expires. Read only the requested
    // host-only token, even when Foundation combines several Set-Cookie headers.
    func cookie(_ name: String) throws -> String {
      let prefix = "__Host-phooey_" + name + "="
      let cookies = (http.value(forHTTPHeaderField: "Set-Cookie") ?? "").split(separator: ",")
        .map { $0.trimmingCharacters(in: .whitespaces) }.filter { $0.hasPrefix(prefix) }
      guard cookies.count == 1, let raw = cookies.first else { throw interrupted }
      let fields = raw.components(separatedBy: ";")
      let attributes = fields.dropFirst().map {
        $0.trimmingCharacters(in: .whitespaces).lowercased()
      }
      let value = String(fields[0].dropFirst(prefix.count))
      guard name == "login" ? isLoginState(value) : isToken(value), attributes.count == 5,
        attributes.contains("secure"), attributes.contains("httponly"),
        attributes.contains("path=/"),
        attributes.contains("samesite=lax"),
        let age = attributes.first(where: { $0.hasPrefix("max-age=") }),
        let seconds = Int(age.dropFirst(8)), (1...86400).contains(seconds)
      else { throw interrupted }
      return fields[0]
    }
  }

  private func request(
    _ path: String, cookie: String? = nil, body: Data? = nil, contentType: String = "application/json"
  ) async throws
    -> Reply
  {
    try Task.checkCancellation()
    guard path.hasPrefix("/"), let url = URL(string: Self.account + path) else { throw interrupted }
    var request = URLRequest(url: url)
    request.setValue(Self.account, forHTTPHeaderField: "Origin")
    request.setValue(cookie, forHTTPHeaderField: "Cookie")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let body {
      request.httpMethod = "POST"
      request.httpBody = body
      request.setValue(contentType, forHTTPHeaderField: "Content-Type")
    }
    let (data, response) = try await fetch(request)
    try Task.checkCancellation()
    guard let http = response as? HTTPURLResponse, http.url == url else { throw interrupted }
    if http.statusCode == 429 {
      throw WorkspaceError("Too many attempts. Try again in a few minutes.", status: 429)
    }
    if http.statusCode == 410 { throw WorkspaceError.sessionExpired }
    return Reply(data: data, http: http)
  }

  private var loginCookie: String? { login["state"].map { "__Host-phooey_login=" + $0 } }
  private func begin(_ method: FinanceMethod, signup: Bool = false) async throws {
    signupChallenge = ""
    signupTicket = ""
    providerTicket = ""
    profileCookie = ""
    verifiedEmail = ""
    accountSession = ""
    verification = ""
    pending = ""
    login = [:]
    let proof = try MobileProof()
    self.proof = proof
    let target = signup ? "/cloud/signup?next=/cloud/account" : "/cloud/account"
    let start = try await request(
      "/cloud/mobile/start?challenge=" + proof.challenge + "&state=" + proof.state
        + (signup ? "&method=signup" : ""))
    guard start.status == 303, start.location == target else { throw interrupted }
    mobile = try start.cookie("mobile")
    guard method == .email || method == .passkey else { return }
    let reply = try await request(
      signup ? target : "/cloud/start?next=/cloud/account", cookie: mobile)
    if signup && reply.status == 503 {
      throw WorkspaceError("New signups are temporarily paused. Try again later.")
    }
    guard reply.status == 303 else { throw interrupted }
    let fields = try parameters(reply.location, endpoint: Self.account + "/oauth2/v1/authorize")
    let callback = Self.account + "/cloud/callback"
    guard let state = fields["state"], isLoginState(state),
      !signup || fields["step"] == "sign_up",
      try reply.cookie("login") == "__Host-phooey_login=" + state,
      fields["redirect_uri"] == callback, fields["response_type"] == "code",
      let client = fields["client_id"], !client.isEmpty, fields["scope"] == "openid profile",
      let challenge = fields["code_challenge"], isToken(challenge),
      fields["code_challenge_method"] == "S256"
    else { throw interrupted }
    login = [
      "state": state, "clientId": client, "responseType": "code", "redirectUri": callback,
      "policy": "sign_in_or_sign_up", "codeChallenge": challenge, "codeChallengeMethod": "S256",
      "scope": "openid profile", "locale": "en", "org": "",
    ]
  }

  private struct Identity: Decodable {
    let state, redirectUri, code, nextPage: String?
    let success, signIn: Bool?
    let challenge, ticket: String?
  }
  private func identity(_ path: String, fields: [String: String], error: String) async throws
    -> Identity
  {
    let reply = try await request(
      "/identity/v1/" + path, cookie: loginCookie, body: JSONEncoder().encode(fields))
    guard reply.status == 200 else { throw WorkspaceError(error) }
    return try reply.decode(Identity.self)
  }

  private func validateEmail(_ email: String) throws -> String {
    let value = email.trimmingCharacters(in: .whitespacesAndNewlines)
    guard value.utf8.count <= 254,
      value.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil
    else { throw WorkspaceError("Enter a valid email address.") }
    return value
  }

  private func signupRequest(_ fields: [String: Any], error: String) async throws -> Identity {
    guard let loginCookie, !mobile.isEmpty else { throw interrupted }
    var body: [String: Any] = login
    body["email"] = address
    body.merge(fields) { _, new in new }
    let reply = try await request(
      "/identity/v1/authorize-account", cookie: loginCookie + "; " + mobile,
      body: JSONSerialization.data(withJSONObject: body))
    guard reply.status == 200 else { throw WorkspaceError(error) }
    return try reply.decode(Identity.self)
  }

  func signup(email: String) async throws -> Step {
    address = try validateEmail(email)
    try await begin(.email, signup: true)
    try await sendSignupCode()
    return .signupCode
  }

  // Resending on the original login invalidates the old code only after a
  // successful delivery. Keep its challenge if the mail request fails.
  func sendSignupCode() async throws {
    guard signupTicket.isEmpty, verifiedEmail.isEmpty else { throw interrupted }
    let result = try await signupRequest(
      ["action": "send"], error: "Couldn’t send a code. Check your email address and try again.")
    guard let challenge = result.challenge, !challenge.isEmpty else { throw interrupted }
    signupChallenge = challenge
  }

  func createAccount(name: String, business: String, password: String) async throws -> Step {
    let display = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let company = business.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !display.isEmpty, display.utf16.count <= 80,
      display.range(of: #"[\p{Cc}\p{Zl}\p{Zp}]"#, options: .regularExpression) == nil
    else { throw WorkspaceError("Enter your name on one line, up to 80 characters.") }
    guard company.utf16.count <= 160,
      company.range(of: #"[\p{Cc}\p{Zl}\p{Zp}]"#, options: .regularExpression) == nil
    else { throw WorkspaceError("Use one line for your business name, up to 160 characters.") }
    guard !verifiedEmail.isEmpty else { throw interrupted }
    let profile = ["displayName": display, "businessName": company]
    if !profileCookie.isEmpty {
      // A fresh password sign-in can find a verified identity whose original
      // signup callback never reached Account. Confirm only the missing profile.
      let ticket = profileCookie.dropFirst("__Host-phooey_signup=".count)
      let flow = SHA256.hash(data: Data(ticket.utf8)).map { String(format: "%02x", $0) }.joined()
      var form = URLComponents()
      form.queryItems = [
        .init(name: "flow", value: flow), .init(name: "displayName", value: display),
        .init(name: "businessName", value: company),
      ]
      guard let body = form.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
      else { throw interrupted }
      let reply = try await request(
        "/cloud/signup/profile", cookie: profileCookie, body: Data(body.utf8),
        contentType: "application/x-www-form-urlencoded")
      guard reply.status == 303 else { throw WorkspaceError.sessionExpired }
      profileCookie = ""
      return try await complete(reply, next: reply.location)
    }
    if !providerTicket.isEmpty {
      let reply = try await request(
        "/cloud/security/finance/signup", cookie: mobile + "; " + providerTicket,
        body: JSONEncoder().encode(profile))
      if reply.status == 409 { return .choices }
      if reply.status == 503,
        (try? reply.decode([String: String].self))?["code"] == "signup_paused"
      {
        throw WorkspaceError("New signups are paused. Try again shortly.")
      }
      guard reply.status == 200 else {
        throw WorkspaceError(
          "Couldn’t finish signup. Start again or sign in if you already created an account.",
          status: 401)
      }
      providerTicket = ""
      return try await complete(reply, next: reply.decode(Next.self).next)
    }
    guard !signupTicket.isEmpty, verifiedEmail == address else { throw interrupted }
    guard password.count >= 8 && password.utf8.count <= 72 else {
      throw WorkspaceError("Use at least 8 characters and at most 72 bytes.")
    }
    var fields: [String: Any] = profile
    fields["ticket"] = signupTicket
    fields["password"] = password
    // Native signup uses the same account across the suite, like Budget.
    fields["budgetSeparate"] = false
    let result = try await signupRequest(
      fields, error: "Check the password requirements or request a new code.")
    signupTicket = ""
    if result.signIn == true { return .choices }
    // The password was saved and the verification ticket is spent. A lost
    // callback requires a new login, never a second account creation attempt.
    do {
      return try await callback(result)
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      throw WorkspaceError("Sign in with your new password to finish setup.", status: 401)
    }
  }

  func password(email: String, password: String) async throws -> Step {
    address = try validateEmail(email)
    guard !password.isEmpty else { throw WorkspaceError("Enter your password.") }
    try await begin(.email)
    var fields = login
    fields["email"] = address
    fields["password"] = password
    let result = try await identity(
      "authorize-password", fields: fields, error: "Check your email and password.")
    return try await callback(result)
  }

  private func callback(_ result: Identity) async throws -> Step {
    guard let state = login["state"], result.state == state,
      result.redirectUri == Self.account + "/cloud/callback",
      let code = result.code, !code.isEmpty
    else { throw interrupted }
    if result.nextPage == "email_mfa" {
      verification = code
      try await sendEmailCode()
      return .emailCode
    }
    guard result.nextPage == nil, let loginCookie else { throw interrupted }
    var callback = URLComponents()
    callback.queryItems = [.init(name: "state", value: state), .init(name: "code", value: code)]
    guard let query = callback.percentEncodedQuery else { throw interrupted }
    let reply = try await request(
      "/cloud/callback?" + query.replacingOccurrences(of: "+", with: "%2B"), cookie: loginCookie)
    guard reply.status == 303 else { throw interrupted }
    if reply.location == "/cloud/signup/profile", !address.isEmpty {
      profileCookie = try reply.cookie("signup")
      verifiedEmail = address
      return .profile(password: false)
    }
    return try await complete(reply, next: reply.location)
  }

  func sendEmailCode() async throws {
    guard !verification.isEmpty else { throw interrupted }
    _ = try await identity(
      "send-email-mfa", fields: ["code": verification, "locale": "en", "org": ""],
      error: "Couldn’t send a code. Try again.")
  }

  func verify(_ code: String, step: Step) async throws -> Step {
    guard code.range(of: #"^[0-9]{6}\z"#, options: .regularExpression) != nil else {
      throw WorkspaceError("Enter the six-digit code.")
    }
    let error = "Check the code or try a new one."
    switch step {
    case .signupCode where !signupChallenge.isEmpty:
      let result = try await signupRequest(
        ["action": "verify", "challenge": signupChallenge, "mfaCode": code], error: error)
      if result.signIn == true { return .choices }
      guard let ticket = result.ticket, !ticket.isEmpty else { throw interrupted }
      signupChallenge = ""
      signupTicket = ticket
      verifiedEmail = address
      return .profile(password: true)
    case .emailCode where !verification.isEmpty:
      let result = try await identity(
        "process-email-mfa",
        fields: ["code": verification, "mfaCode": code, "locale": "en", "org": ""], error: error)
      return try await callback(result)
    case .factor(true, _) where !pending.isEmpty:
      let reply = try await request(
        "/cloud/security/verify-code", cookie: pending, body: JSONEncoder().encode(["code": code]))
      guard reply.status == 200 else { throw WorkspaceError(error) }
      return try await complete(reply, next: reply.decode(Next.self).next)
    case .recoveryCode:
      let result = try await identity(
        "verify-reset-password-code", fields: ["email": address, "code": code], error: error)
      guard result.success == true else { throw WorkspaceError(error) }
      resetCode = code
      return .newPassword
    default: throw interrupted
    }
  }

  func recover(_ email: String) async throws -> Step {
    address = try validateEmail(email)
    let error = "Couldn’t send a code. Try again."
    let result = try await identity(
      "reset-password-code", fields: ["email": address, "locale": "en"], error: error)
    guard result.success == true else { throw WorkspaceError(error) }
    return .recoveryCode
  }

  func reset(_ password: String) async throws -> Step {
    guard !resetCode.isEmpty else { throw interrupted }
    guard password.count >= 8 && password.utf8.count <= 72 else {
      throw WorkspaceError("Use at least 8 characters and at most 72 bytes.")
    }
    let error = "Check the password requirements or request a new code."
    let result = try await identity(
      "reset-password", fields: ["email": address, "code": resetCode, "password": password],
      error: error)
    guard result.success == true else { throw WorkspaceError(error) }
    resetCode = ""
    return .password
  }

  private struct Next: Decodable {
    let next: String
    let email: String?
  }

  func provider(
    _ method: FinanceMethod, second: Bool = false, signup: Bool = false, authorize: Authorize
  ) async throws
    -> Step
  {
    guard !signup || (!second && (method == .apple || method == .google)) else { throw interrupted }
    if !second { try await begin(method, signup: signup) }
    let path: String
    let cookie: String
    if method == .passkey {
      path = "/cloud/security/" + (second ? "second" : "login")
      cookie = second ? pending : (loginCookie ?? "")
    } else {
      guard !second, method == .apple || method == .google else { throw interrupted }
      path = "/cloud/security/finance/" + method.rawValue
      cookie = mobile
    }
    guard !cookie.isEmpty else { throw interrupted }
    let options = try await request(path + "/options", cookie: cookie, body: Data("{}".utf8))
    guard options.status == 200 else {
      throw WorkspaceError("This method is unavailable. Try signing in with your browser.")
    }
    let ceremony = try options.cookie("ceremony")
    let assertion = try await authorize(method, options.decode(Options.self), second)
    let reply = try await request(
      path + "/finish", cookie: cookie + "; " + ceremony, body: assertion)
    if signup {
      if reply.status == 409 { return .choices }
      if reply.status == 503 {
        throw WorkspaceError("Signup is temporarily unavailable. Try again later.")
      }
      if reply.status == 403 {
        throw WorkspaceError(
          "Couldn’t verify your email with this provider. Try signing up with email.")
      }
    }
    guard reply.status == 200 else {
      throw WorkspaceError(
        method == .passkey
          ? "Couldn’t verify that key. Try again."
          : "Use a sign-in method linked to your account. You can link another in Phooey Account.")
    }
    let result = try reply.decode(Next.self)
    if signup && result.next == "/cloud/security/finance/signup" {
      guard let email = result.email, !email.isEmpty else { throw interrupted }
      verifiedEmail = email
      providerTicket = try reply.cookie("ceremony")
      return .profile(password: false)
    }
    return try await complete(reply, next: result.next)
  }

  private func complete(_ reply: Reply, next: String) async throws -> Step {
    if next == "/cloud/security/verify" {
      guard let header = reply.http.value(forHTTPHeaderField: "X-Phooey-Factors"), !header.isEmpty
      else {
        throw WorkspaceError("Continue in your browser to complete verification.")
      }
      let factors = header.components(separatedBy: ",")
      guard factors.contains("code") || factors.contains("key") else { throw interrupted }
      pending = try reply.cookie("pending")
      return .factor(code: factors.contains("code"), key: factors.contains("key"))
    }
    let continuation = Self.account + "/cloud/signup/continue"
    let setup = next == continuation || next == continuation + "?open=mobile"
    guard setup || next == Self.account + "/cloud/account" else {
      throw WorkspaceError("Use your Finance account or continue in your browser.")
    }
    accountSession = try reply.cookie("session")
    pending = ""
    if setup {
      do {
        return try await finishSetup()
      } catch is URLError {
        return .setup
      } catch let error as WorkspaceError where error.status == 429 {
        return .setup
      }
    }
    return .approve
  }

  // Retry only the idempotent trial continuation. Never resubmit a password or
  // provider ticket after the Account session has already been issued.
  func finishSetup() async throws -> Step {
    struct Confirmation: Decodable { let ready: Bool }
    guard !accountSession.isEmpty, !mobile.isEmpty else { throw interrupted }
    let reply = try await request(
      "/cloud/signup/continue?open=mobile", cookie: accountSession + "; " + mobile)
    if (500...599).contains(reply.status) { return .setup }
    guard reply.status == 200, (try? reply.decode(Confirmation.self).ready) == true else {
      throw WorkspaceError("Sign in again to check your Finance workspace.", status: 401)
    }
    return .approve
  }

  struct SetupPending: Error {}

  func approve() async throws -> (code: String, verifier: String) {
    guard let proof, !accountSession.isEmpty, !mobile.isEmpty else { throw interrupted }
    let reply = try await request(
      "/cloud/mobile/authorize", cookie: accountSession + "; " + mobile, body: Data("{}".utf8))
    if reply.status == 409, (try? reply.decode([String: String].self))?["code"] == "setup_pending" {
      throw SetupPending()
    }
    if reply.status == 403 {
      throw WorkspaceError(
        "This account needs an active Finance workspace. Continue in your browser to check access.")
    }
    guard reply.status == 303 else { throw interrupted }
    let code = try proof.code(from: reply.location)
    self.proof = nil
    accountSession = ""
    return (code, proof.verifier)
  }
}
