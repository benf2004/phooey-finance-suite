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
    let loginState = "bundle-split." + token
    let login = "__Host-phooey_login=" + loginState
    let ceremony = "__Host-phooey_ceremony=" + token
    var signup = false
    var delivered = 0
    var created = 0
    var existing = false
    var retrySetup = false
    var pendingSetup = false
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
      let body =
        try request.httpBody.flatMap {
          try JSONSerialization.jsonObject(with: $0) as? [String: Any]
        } ?? [:]
      let fields = body.compactMapValues { $0 as? String }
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
      let identity = [
        "code": "test+code", "state": loginState, "redirectUri": host + "/cloud/callback",
      ]
      switch url.path {
      case "/cloud/mobile/start":
        precondition(cookie == nil)
        state = param("state")
        challenge = param("challenge")
        signup = url.query?.contains("method=signup") == true
        return try response(
          to: signup ? "/cloud/signup?next=/cloud/account" : "/cloud/account", set: mobile)
      case "/cloud/start", "/cloud/signup":
        precondition(url.path == (signup ? "/cloud/signup" : "/cloud/start"))
        precondition(cookie == mobile && param("next") == "/cloud/account")
        return try response(
          to: host
            + "/oauth2/v1/authorize?response_type=code&scope=openid+profile&client_id=test&redirect_uri=https%3A%2F%2Faccount.phooey.foo%2Fcloud%2Fcallback&state="
            + loginState + "&code_challenge=" + token + "&code_challenge_method=S256"
            + (signup ? "&step=sign_up" : ""), set: login)
      case "/identity/v1/authorize-account":
        precondition(signup && cookie == login + "; " + mobile)
        precondition(fields["email"] == "a@example.test" && fields["state"] == loginState)
        switch fields["action"] {
        case "send":
          delivered += 1
          return try response(["challenge": "delivery-\(delivered)"])
        case "verify":
          precondition(fields["challenge"] == "delivery-\(delivered)")
          guard fields["mfaCode"] == "012345" else { return try response(status: 403) }
          if existing { return try response(["signIn": true]) }
          return try response(["ticket": "verified"])
        default:
          precondition(fields["ticket"] == "verified" && fields["password"] == "Fictional9!")
          precondition(fields["displayName"] == "Ana" && fields["businessName"] == "Studio")
          precondition(body["budgetSeparate"] as? Bool == false)
          created += 1
          return try response(identity)
        }
      case "/cloud/security/finance/apple/options", "/cloud/security/finance/google/options":
        precondition(signup && cookie == mobile)
        return try response(["nonce": "provider-nonce"], set: ceremony)
      case "/cloud/security/finance/apple/finish", "/cloud/security/finance/google/finish":
        precondition(cookie == mobile + "; " + ceremony && fields["identityToken"] == "signed")
        return try response(
          ["next": "/cloud/security/finance/signup", "email": "social@example.test"], set: ceremony)
      case "/cloud/security/finance/signup":
        precondition(
          cookie == mobile + "; " + ceremony
            && fields == ["displayName": "Ana", "businessName": ""])
        created += 1
        return try response(["next": host + "/cloud/signup/continue"], set: session)
      case "/cloud/signup/continue":
        precondition(cookie == session + "; " + mobile && param("open") == "mobile")
        if retrySetup { return try response(status: 503) }
        return try response(["ready": true])
      case "/identity/v1/authorize-password":
        precondition(
          cookie == login && fields["state"] == loginState && fields["email"] == "a@example.test")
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
        if signup { return try response(to: host + "/cloud/signup/continue", set: session) }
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
        if pendingSetup { return try response(["code": "setup_pending"], status: 409) }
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
    pendingSetup = true
    do {
      _ = try await flow.approve()
      fatalError("Approved before setup")
    } catch is FinanceSignIn.SetupPending {}
    pendingSetup = false
    let resumed = try await flow.finishSetup()
    precondition(resumed == .approve)
    wrongState = true
    await rejects { try await flow.approve() }
    wrongState = false
    let verify = try await flow.signup(email: "a@example.test")
    precondition(verify == .signupCode)
    await rejects {
      try await flow.createAccount(name: "Ana", business: "", password: "Fictional9!")
    }
    try await flow.sendSignupCode()
    await rejects { try await flow.verify("222222", step: verify) }
    let profile = try await flow.verify("012345", step: verify)
    precondition(profile == .profile(password: true) && delivered == 2)
    await rejects { try await flow.createAccount(name: " ", business: "", password: "Fictional9!") }
    await rejects { try await flow.createAccount(name: "Ana", business: "", password: "short") }
    precondition(created == 0)
    retrySetup = true
    let setup = try await flow.createAccount(
      name: " Ana ", business: " Studio ", password: "Fictional9!")
    precondition(setup == .setup && created == 1)
    retrySetup = false
    let ready = try await flow.finishSetup()
    precondition(ready == .approve && created == 1)
    _ = try await flow.approve()
    existing = true
    _ = try await flow.signup(email: "a@example.test")
    let returning = try await flow.verify("012345", step: verify)
    precondition(returning == .choices && created == 1)
    for method in [FinanceMethod.apple, .google] {
      let previous = created
      let review = try await flow.provider(method, signup: true) { selected, options, second in
        precondition(selected == method && !second && options.nonce == "provider-nonce")
        return try JSONEncoder().encode(["identityToken": "signed"])
      }
      precondition(
        review == .profile(password: false) && flow.verifiedEmail == "social@example.test")
      precondition(created == previous)
      let next = try await flow.createAccount(name: "Ana", business: "", password: "")
      precondition(next == .approve && created == previous + 1)
      _ = try await flow.approve()
    }
    print("Finance sign-in and signup checks passed")
  }
}
