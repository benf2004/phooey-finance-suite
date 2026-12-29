// Compile with FinanceSignIn.swift on macOS. No provider accounts or network required.
import CryptoKit
import Foundation

@main
@MainActor
struct FinanceSignInChecks {
  static func main() async throws {
    let host = FinanceSignIn.account
    let token = String(repeating: "x", count: 43)
    let mobile = "__Host-phooey_mobile=" + token
    let login = "__Host-phooey_login=" + token
    let pending = "__Host-phooey_pending=" + token
    let session = "__Host-phooey_session=" + token
    var state = ""
    var challenge = ""
    var requests = 0
    var wrongState = false
    var budgetOnly = false
    let flow = FinanceSignIn { request in
      requests += 1
      let url = request.url!
      precondition(url.scheme == "https" && url.host == "account.phooey.foo")
      precondition(request.value(forHTTPHeaderField: "Origin") == host)
      let cookie = request.value(forHTTPHeaderField: "Cookie")
      let fields =
        try request.httpBody.map { try JSONDecoder().decode([String: String].self, from: $0) }
        ?? [:]
      func param(_ key: String) -> String {
        URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.first {
          $0.name == key
        }!.value!
      }
      func response(
        _ json: [String: Any] = [:], to: String? = nil, set: String? = nil, status: Int = 200
      ) throws -> (Data, URLResponse) {
        var headers = ["X-Phooey-Factors": "code"]
        headers["Location"] = to
        if let set {
          headers["Set-Cookie"] = set + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600"
        }
        return (
          try JSONSerialization.data(withJSONObject: json),
          HTTPURLResponse(
            url: url, statusCode: to == nil ? status : 303, httpVersion: nil, headerFields: headers)!
        )
      }
      let identity = ["code": "test+code", "state": token, "redirectUri": host + "/cloud/callback"]
      switch url.path {
      case "/cloud/mobile/start":
        precondition(cookie == nil)
        state = param("state")
        challenge = param("challenge")
        return try response(to: "/cloud/account", set: mobile)
      case "/cloud/start":
        precondition(cookie == mobile && param("next") == "/cloud/account")
        return try response(
          to: host
            + "/oauth2/v1/authorize?response_type=code&scope=openid+profile&client_id=test&redirect_uri=https%3A%2F%2Faccount.phooey.foo%2Fcloud%2Fcallback&state="
            + token + "&code_challenge=" + token + "&code_challenge_method=S256", set: login)
      case "/identity/v1/authorize-password":
        precondition(
          cookie == login && fields["state"] == token && fields["email"] == "a@example.test")
        if fields["password"] != "fictional" { return try response(status: 401) }
        return try response(identity.merging(["nextPage": "email_mfa"]) { _, value in value })
      case "/identity/v1/send-email-mfa":
        precondition(fields["code"] == "test+code")
        return try response(["success": true])
      case "/identity/v1/process-email-mfa":
        guard fields["mfaCode"] == "012345" else { return try response(status: 403) }
        return try response(identity)
      case "/cloud/callback":
        precondition(cookie == login && param("code") == "test+code")
        return try response(to: "/cloud/security/verify", set: pending)
      case "/cloud/security/verify-code":
        precondition(cookie == pending && fields["code"] == "123456")
        return try response(["next": host + "/cloud/account"], set: session)
      case "/cloud/security/login/options":
        precondition(cookie == login)
        return try response(
          ["rpId": "account.phooey.foo", "challenge": token], set: "__Host-phooey_ceremony=" + token
        )
      case "/cloud/security/login/finish":
        precondition(cookie == login + "; __Host-phooey_ceremony=" + token)
        return try response(
          ["next": host + "/cloud/account"],
          set: budgetOnly ? "__Host-phooey_budget_portal=" + token : session)
      case "/cloud/mobile/authorize":
        precondition(cookie == session + "; " + mobile)
        return try response(
          to: "phooeyfinance://signin?code=" + token + "&state=" + (wrongState ? "wrong" : state))
      case "/identity/v1/reset-password-code", "/identity/v1/verify-reset-password-code",
        "/identity/v1/reset-password":
        precondition(fields["email"] == "a@example.test")
        return try response(["success": true])
      default: fatalError("Unexpected path")
      }
    }
    func rejects<T>(_ action: () async throws -> T) async {
      do {
        _ = try await action()
        fatalError("Unexpected success")
      } catch {}
    }
    await rejects { try await flow.password(email: "typo", password: "fictional") }
    precondition(requests == 0)
    await rejects { try await flow.password(email: "a@example.test", password: "bad") }
    let email = try await flow.password(email: " a@example.test ", password: "fictional")
    precondition(email == .emailCode)
    await rejects { try await flow.verify("111111", step: email) }
    let second = try await flow.verify("012345", step: email)
    precondition(second == .factor(code: true, key: false))
    await rejects { try await flow.approve() }
    let approve = try await flow.verify("123456", step: second)
    precondition(approve == .approve)
    let grant = try await flow.approve()
    precondition(
      grant.code == token
        && base64URL(Data(SHA256.hash(data: Data(grant.verifier.utf8)))) == challenge)
    await rejects { try await flow.approve() }
    let recovery = try await flow.recover("a@example.test")
    let reset = try await flow.verify("012345", step: recovery)
    let password = try await flow.reset("Fictional9!")
    precondition(recovery == .recoveryCode && reset == .newPassword && password == .password)
    await rejects { try await flow.provider(.passkey) { _, _, _ in throw CancellationError() } }
    let assertion: FinanceSignIn.Authorize = { _, _, _ in Data("{}".utf8) }
    budgetOnly = true
    await rejects { try await flow.provider(.passkey, authorize: assertion) }
    budgetOnly = false
    let retry = try await flow.provider(.passkey, authorize: assertion)
    precondition(retry == .approve)
    wrongState = true
    await rejects { try await flow.approve() }
    print("Finance sign-in checks passed")
  }
}
