import AuthenticationServices
import GoogleSignIn
import SwiftUI

@MainActor
enum FinanceAuthorization {
  private static let failed = WorkspaceError("Couldn’t finish sign-in. Try another method.")
  static var googleConfigured: Bool {
    guard let client = Bundle.main.object(forInfoDictionaryKey: "GIDClientID") as? String else {
      return false
    }
    return client.range(
      of: #"^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$"#, options: .regularExpression) != nil
  }

  static func authorize(
    _ method: FinanceMethod, options: FinanceSignIn.Options, second: Bool,
    controller: AuthorizationController, signupName: ((String) -> Void)? = nil
  ) async throws -> Data {
    if method == .passkey {
      return try await passkey(options, second: second, controller: controller)
    }
    guard let nonce = options.nonce, !nonce.isEmpty else { throw failed }
    let token: String
    if method == .google {
      token = try await google(options, nonce: nonce, signupName: signupName)
    } else {
      let request = ASAuthorizationAppleIDProvider().createRequest()
      request.requestedScopes = signupName == nil ? [.email] : [.email, .fullName]
      request.nonce = nonce
      guard case .appleID(let credential) = try await controller.performRequest(request),
        let value = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) })
      else { throw failed }
      if let name = credential.fullName { signupName?(name.formatted()) }
      token = value
    }
    return try JSONEncoder().encode(["identityToken": token])
  }

  private static func google(
    _ options: FinanceSignIn.Options, nonce: String, signupName: ((String) -> Void)?
  ) async throws -> String {
    guard googleConfigured, let client = options.clientID,
      client == Bundle.main.object(forInfoDictionaryKey: "GIDClientID") as? String,
      let server = options.serverClientID, !server.isEmpty,
      var presenter = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
        .first(where: { $0.activationState == .foregroundActive && $0.keyWindow != nil })?
        .keyWindow?.rootViewController
    else { throw failed }
    while let presented = presenter.presentedViewController { presenter = presented }
    let sdk = GIDSignIn.sharedInstance
    sdk.configuration = GIDConfiguration(clientID: client, serverClientID: server)
    defer { sdk.signOut() }
    do {
      let result = try await sdk.signIn(
        withPresenting: presenter, hint: nil, additionalScopes: nil, nonce: nonce)
      guard let token = result.user.idToken?.tokenString else { throw failed }
      if let name = result.user.profile?.name { signupName?(name) }
      return token
    } catch let error as NSError
      where error.domain == kGIDSignInErrorDomain
      && error.code == GIDSignInError.canceled.rawValue
    {
      throw CancellationError()
    } catch { throw failed }
  }

  private static func decode(_ value: String) throws -> Data {
    let padded =
      value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
      + String(repeating: "=", count: (4 - value.count % 4) % 4)
    guard let data = Data(base64Encoded: padded), !data.isEmpty else { throw failed }
    return data
  }

  private static func passkey(
    _ options: FinanceSignIn.Options, second: Bool,
    controller: AuthorizationController
  ) async throws -> Data {
    guard let rp = options.rpId, rp == URL(string: FinanceSignIn.account)?.host,
      let value = options.challenge
    else { throw failed }
    let challenge = try decode(value)
    let ids = try (options.allowCredentials ?? []).map { try decode($0.id) }
    guard !second || !ids.isEmpty else { throw failed }
    let platform = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rp)
      .createCredentialAssertionRequest(challenge: challenge)
    platform.allowedCredentials = ids.map { .init(credentialID: $0) }
    platform.userVerificationPreference = second ? .preferred : .required
    let external = ASAuthorizationSecurityKeyPublicKeyCredentialProvider(relyingPartyIdentifier: rp)
      .createCredentialAssertionRequest(challenge: challenge)
    external.allowedCredentials = ids.map {
      .init(
        credentialID: $0,
        transports: ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor.Transport.allSupported)
    }
    external.userVerificationPreference = platform.userVerificationPreference
    let assertion: ASAuthorizationPublicKeyCredentialAssertion
    switch try await controller.performRequests([platform, external]) {
    case .passkeyAssertion(let value): assertion = value
    case .securityKeyAssertion(let value): assertion = value
    default: throw failed
    }
    let id = base64URL(assertion.credentialID)
    var response = [
      "clientDataJSON": base64URL(assertion.rawClientDataJSON),
      "authenticatorData": base64URL(assertion.rawAuthenticatorData),
      "signature": base64URL(assertion.signature),
    ]
    if let handle = assertion.userID, !handle.isEmpty { response["userHandle"] = base64URL(handle) }
    return try JSONSerialization.data(withJSONObject: [
      "id": id, "rawId": id, "type": "public-key", "response": response,
      "clientExtensionResults": [:],
    ])
  }
}
