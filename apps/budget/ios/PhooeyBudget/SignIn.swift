import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

enum BudgetProvider: String, CaseIterable {
    case apple, google, passkey
    var failureTitle: String {
        switch self {
        case .apple: "Couldn’t sign in with Apple"
        case .google: "Couldn’t sign in with Google"
        case .passkey: "Couldn’t use this passkey"
        }
    }

    func failureMessage(_ error: Error) -> String {
        if let failure = error as? BudgetFailure { return failure.message }
        if error is URLError { return "Check your internet connection and try again." }
        if self == .passkey {
            return "Passkey sign-in is unavailable on this device right now. Try again later or use another sign-in method."
        }
        return "Try again or use another sign-in method."
    }

    var title: String {
        switch self {
        case .apple: "Continue with Apple"
        case .google: "Continue with Google"
        case .passkey: "Use a passkey"
        }
    }
}

/// Every hosted sign-in uses a fresh Budget state and verifier.
/// The Budget session never travels in a callback.
struct MobileAuthorization {
    private let verifier: String
    let state: String
    let challenge: String
    let url: URL

    init() throws {
        verifier = try Self.randomProof()
        state = try Self.randomProof()
        challenge = Self.urlSafe(Data(SHA256.hash(data: Data(verifier.utf8))))
        var target = URLComponents(string: BudgetServer.hosted.origin + "/auth/mobile/start")!
        target.queryItems = [.init(name: "challenge", value: challenge), .init(name: "state", value: state)]
        url = target.url!
    }

    func exchange(_ code: String, http: BudgetHTTP) async throws -> Credential {
        let invalid = BudgetFailure("Sign-in expired or is unavailable. Please sign in again.")
        guard code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else { throw invalid }
        let signingKey = P256.Signing.PrivateKey()
        let publicKey = Self.urlSafe(signingKey.publicKey.x963Representation)
        let result = try await http.request(
            BudgetServer.hosted.origin + "/auth/mobile/exchange", method: "POST",
            body: try JSONEncoder().encode(["code": code, "verifier": verifier, "key": publicKey]))
        guard result.status == 200 else { throw invalid }
        var key = try result.hostedCredential()
        // Gateways predating device registration still issue a bounded session.
        if !result.json["device"].isNull {
            let id = result.json["device"].string
            guard id.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else { throw invalid }
            key.device = BudgetDevice(id: id, signingKey: signingKey.rawRepresentation)
        }
        return key
    }

    private static func randomProof() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let result = bytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, $0.count, $0.baseAddress!) }
        guard result == errSecSuccess else { throw BudgetFailure("Couldn’t start sign-in. Try again.") }
        return urlSafe(Data(bytes))
    }

    static func urlSafe(_ value: Data) -> String {
        value.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

private extension BudgetHTTP.Reply {
    func hostedCredential() throws -> Credential {
        let session = try cookie(BudgetServer.hosted.cookieName)
        let expires = Date(timeIntervalSince1970: json["expires"].double)
        let key = Credential(token: session.value, expires: min(expires, session.expires))
        guard key.validToken else { throw BudgetFailure("Couldn’t verify the Budget session.") }
        return key
    }
}

/// Stored only inside the device-local Keychain credential. Each login uses
/// a new key. The server receives the public key and proofs, never the secret.
struct BudgetDevice: Codable {
    let id: String
    let signingKey: Data

    // The Budget origin sees only a device challenge. The signed command,
    // including any password or verification code, goes directly to Account.
    func loginMethods(_ http: BudgetHTTP, path: String, body: JSON, ceremony: String) async throws -> BudgetHTTP.Reply {
        let key = try P256.Signing.PrivateKey(rawRepresentation: signingKey)
        let origin = BudgetServer.hosted.origin
        let portal = BudgetServer.hostedAccountOrigin
        var fields = ["device": id, "key": MobileAuthorization.urlSafe(key.publicKey.x963Representation)]
        let reply = try await http.request(
            origin + "/auth/mobile/challenge", method: "POST", body: try JSONEncoder().encode(fields))
        let nonce = reply.json["nonce"].string
        guard reply.status == 200, nonce.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            throw BudgetFailure("Couldn’t verify this device.")
        }
        let command: JSON = ["path": .string(path), "body": body, "ceremony": .string(ceremony)]
        let payload = String(decoding: try command.encoded(), as: UTF8.self)
        let message = Data("budget-ios:\(origin):\(id):login-methods:\(portal):\(nonce):\(payload)".utf8)
        fields["nonce"] = nonce
        fields["payload"] = payload
        fields["signature"] = MobileAuthorization.urlSafe(try key.signature(for: message).rawRepresentation)
        return try await http.request(portal + "/cloud/native/login-methods", method: "POST",
                                      body: try JSONEncoder().encode(fields))
    }

    private func submit(_ http: BudgetHTTP, revoke: Bool) async throws -> BudgetHTTP.Reply {
        let key = try P256.Signing.PrivateKey(rawRepresentation: signingKey)
        let origin = BudgetServer.hosted.origin
        var fields = ["device": id, "key": MobileAuthorization.urlSafe(key.publicKey.x963Representation)]
        let failure = BudgetFailure("Couldn’t renew your Budget session. Try again.")
        var action = "revoke"
        if !revoke {
            let reply = try await http.request(
                origin + "/auth/mobile/challenge", method: "POST", body: try JSONEncoder().encode(fields))
            action = reply.json["nonce"].string
            guard reply.status == 200, action.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
            else { throw failure }
            fields["nonce"] = action
        }
        let message = Data("budget-ios:\(origin):\(id):\(action)".utf8)
        fields["signature"] = MobileAuthorization.urlSafe(try key.signature(for: message).rawRepresentation)
        return try await http.request(
            origin + (revoke ? "/auth/mobile/revoke" : "/auth/mobile/refresh"),
            method: "POST", body: try JSONEncoder().encode(fields))
    }

    func renew(_ previous: Credential, http: BudgetHTTP) async throws -> Credential {
        let reply = try await submit(http, revoke: false)
        if reply.status == 401 {
            throw ServiceError(status: 401, message: "This device was signed out. Sign in again to continue.")
        }
        guard reply.status == 200 else { throw BudgetFailure("Couldn’t renew your Budget session. Try again.") }
        guard !previous.user.isEmpty, reply.json["userId"].string == previous.user else {
            throw ServiceError(status: 401, message: "Sign in again to verify your account.")
        }
        var next = try reply.hostedCredential()
        next.user = previous.user
        next.household = previous.household
        next.device = self
        return next
    }

    func revoke(http: BudgetHTTP) async throws {
        guard try await submit(http, revoke: true).status == 204 else { throw URLError(.badServerResponse) }
    }
}
