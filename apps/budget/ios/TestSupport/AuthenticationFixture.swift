#if targetEnvironment(simulator)
    #if !BUDGET_UI_TESTS
        @testable import PhooeyBudget
    #endif
    import CryptoKit
    import Foundation

    /// Scripted counterpart for the simulator's sign-in UI tests. No route can fall
    /// through to networking. No Keychain or production cache is read or written.
    final class AuthenticationFixture: CredentialStorage {
        private var ledger: JSON?
        private var retryFirstLoad = false
        @MainActor static func makeStore() -> BudgetStore {
            let service = AuthenticationFixture()
            if ProcessInfo.processInfo.arguments.contains("-existingProvider") { service.requireCode = false }
            service.retryFirstLoad = ProcessInfo.processInfo.arguments.contains("-retryFirstLoad")
            if !ProcessInfo.processInfo.arguments.contains("-signedOut") {
                service.saved = Credential(
                    token: String(repeating: "b", count: 43),
                    expires: .now.addingTimeInterval(3600), user: "owner", household: "local")
            }
            if ProcessInfo.processInfo.arguments.contains("-deviceMethods") {
                let key = P256.Signing.PrivateKey()
                service.deviceKey = key.publicKey
                service.saved?.device = BudgetDevice(id: String(repeating: "d", count: 43), signingKey: key.rawRepresentation)
            }
            if ProcessInfo.processInfo.arguments.contains("-pushDemo") {
                service.saved?.device = BudgetDevice(id: "fixture", signingKey: Data())
            }
            let widgets = WidgetPublisher(
                file: WidgetFile(url: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
                preferences: UserDefaults(suiteName: UUID().uuidString)!, reload: {})
            return BudgetStore(local: service.folder, vault: service, monitor: nil, http: service.client,
                widgets: widgets)
        }
        private var backupEmail: JSON = .null
        private var saved: Credential?
        func load() -> Credential? { saved }
        func save(_ value: Credential) throws { saved = value }
        func clear() { saved = nil }

        let folder = LocalLedger(folder: URL.temporaryDirectory.appending(path: newID()))
        var client: BudgetHTTP { BudgetHTTP(fetch: respond) }
        var requests: [String] = []
        private var push: JSON = ["development": true, "production": true, "registered": false, "topics": []]
        private var synced = false
        private var syncHours: JSON = [15, 15]
        var needsHousehold = ProcessInfo.processInfo.arguments.contains("-plans")
        var trialEligible = true
        private(set) var planActions: [String] = []
        var wrongState = false
        var wrongCallback = false
        var requireCode = true
        var returningProvider = ProcessInfo.processInfo.arguments.contains("-existingProvider")
        var returningEmail = ProcessInfo.processInfo.arguments.contains("-existingEmail")
        private(set) var signupCodesSent = 0
        var unavailableProvider = false
        var linkRequired = ProcessInfo.processInfo.arguments.contains("-linkRequired")
        var factors: String?
        var verifyEmail = false
        var wrongSession = false
        var separateBudget = false
        var renewalOffline = false
        var deviceRevoked = false
        var expireAccess = false
        private var device = String(repeating: "d", count: 43)
        private var deviceKey: P256.Signing.PublicKey?
        private var renewed = false
        private var mobileState = ""
        private var challenge = ""

        private func respond(_ request: URLRequest) async throws -> (Data, URLResponse) {
            guard let url = request.url else { throw URLError(.badURL) }
            let budget = "https://budget.phooey.foo"
            let portal = "https://account.phooey.foo"
            let local = url.host == "other.example.test" ? "https://other.example.test" : "https://house.example.test"
            let origin = request.value(forHTTPHeaderField: "Origin") ?? ""
            let cookie = request.value(forHTTPHeaderField: "Cookie") ?? ""
            let body: JSON = try request.httpBody.map { try JSONDecoder().decode(JSON.self, from: $0) } ?? .null
            let params = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            func param(_ name: String) -> String { params.first { $0.name == name }?.value ?? "" }
            let path = url.path
            requests.append(path)
            let nonce = String(repeating: "n", count: 43)
            let state = String(repeating: "s", count: 43)
            let ticket = String(repeating: "t", count: 43)
            let token = String(repeating: renewed ? "r" : "b", count: 43)
            func decodeProof(_ value: String) throws -> Data {
                var raw = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
                while raw.count % 4 != 0 { raw += "=" }
                guard let data = Data(base64Encoded: raw) else { throw URLError(.badURL) }
                return data
            }
            let key = String(repeating: "a", count: 64)
            let hosted = origin == budget
            let plans = hosted && needsHousehold
            let expiring = ProcessInfo.processInfo.arguments.contains("-expiringTrial")
            let settingsDemo = ProcessInfo.processInfo.arguments.contains("-settingsDemo")
            var identity: JSON = [
                "householdWebLinks": true,
                "hosted": .bool(hosted), "userId": wrongSession && path.hasSuffix("/session") ? "changed" : "owner",
                "name": settingsDemo ? "Alex Rivera" : "Test household", "households": plans ? [] : [["id": "local", "role": expiring || settingsDemo ? "owner" : "editor", "name": "Test household"]],
            ]
            if settingsDemo { identity["email"] = "alex@example.test" }
            let portalCookie = (separateBudget ? "__Host-phooey_budget_portal=" : "__Host-phooey_session=") + String(repeating: "p", count: 43)
            func response(_ json: JSON = .null, status: Int = 200, to: String? = nil, set: String? = nil) throws -> (
                Data, URLResponse
            ) {
                var headers = [String: String]()
                if let factors { headers["X-Phooey-Factors"] = factors }
                if let set { headers["Set-Cookie"] = set + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600" }
                if let to { headers["Location"] = to }
                let http = HTTPURLResponse(
                    url: url, statusCode: to == nil ? status : 303, httpVersion: nil, headerFields: headers)!
                return (try json.encoded(), http)
            }
            guard url.absoluteString.hasPrefix(origin + "/"), [budget, portal, local].contains(origin),
                request.httpMethod == (body.isNull && !path.hasSuffix("/logout") ? "GET" : "POST"),
                body["password"].isNull || origin == portal, body["key"].isNull || origin == local || (hosted && path.hasPrefix("/auth/mobile/"))
                    || (origin == portal && path == "/cloud/native/login-methods")
            else { throw URLError(.badURL) }
            let approved: JSON = [
                "code": "fictionalIdentityCode", "state": .string(wrongState ? "bad" : state),
                "redirectUri": .string(portal + "/cloud/callback"),
            ]
            let routes = ["login", "second", "budget/apple", "budget/google"]
            if origin == portal, let route = routes.first(where: { path.hasPrefix("/cloud/security/" + $0 + "/") }) {
                let base = route == "login" ? "__Host-phooey_login=" + state
                    : (route == "second" ? "__Host-phooey_pending=" + ticket : "__Host-phooey_budget_nonce=" + nonce)
                let ceremony = "__Host-phooey_ceremony=" + key
                if path.hasSuffix("/options") {
                    if unavailableProvider { return try response(["error": "Sign in again."], status: 401) }
                    if route.hasPrefix("budget/") {
                        mobileState = body["state"].string
                        challenge = body["challenge"].string
                        guard cookie.isEmpty, mobileState.count == 43, challenge.count == 43,
                            body.object.count == 2 else { throw URLError(.badURL) }
                        return try response(["challenge": "testChallenge"],
                            set: ceremony + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300, " + base)
                    }
                    guard cookie == base, body == [:] else { throw URLError(.badURL) }
                    return try response(["challenge": "testChallenge"], set: ceremony)
                }
                guard path.hasSuffix("/finish"), cookie == base + "; " + ceremony else { throw URLError(.badURL) }
                if route.hasPrefix("budget/"), linkRequired {
                    return try response(["code": "account_link_required"], status: 409)
                }
                let allowsSignup = route.hasPrefix("budget/") && body == ["identityToken": "testToken", "signup": true]
                if allowsSignup && !returningProvider {
                    return try response(
                        ["next": "/cloud/security/budget/signup", "email": "provider@example.test"],
                        set: "__Host-phooey_ceremony=" + ticket)
                }
                guard allowsSignup || body == (route.hasPrefix("budget/") ? ["identityToken": "testToken"] : ["id": "testID"])
                else { throw URLError(.badURL) }
                if requireCode && route != "second" {
                    return try response(["next": "/cloud/security/verify"], set: "__Host-phooey_pending=" + ticket)
                }
                return try response(["next": .string(portal + "/cloud/budget")], set: portalCookie)
            }
            switch (origin, path) {
            case (portal, "/cloud/native/login-methods"):
                let payload = body["payload"].string
                let command = try JSONDecoder().decode(JSON.self, from: Data(payload.utf8))
                let message = Data("budget-ios:\(budget):\(device):login-methods:\(portal):\(nonce):\(payload)".utf8)
                let signature = try P256.Signing.ECDSASignature(rawRepresentation: decodeProof(body["signature"].string))
                guard cookie.isEmpty, let deviceKey, body["device"].string == device,
                    try decodeProof(body["key"].string) == deviceKey.x963Representation,
                    body["nonce"].string == nonce, deviceKey.isValidSignature(signature, for: message)
                else { throw URLError(.badURL) }
                if command["path"] == "security/remove-key" && command["body"]["id"] == "key" {
                    device = String(repeating: "v", count: 43)
                    return try response(["saved": true, "device": .string(device)])
                }
                if command["path"] == "account/credentials" && command["body"]["action"] == "password" {
                    return try response(["ticket": "test", "step": "current", "email": "alex@example.test"])
                }
                if command["path"] == "native/settings" {
                    return try response(["id": "owner", "email": "alex@example.test", "name": identity["name"],
                        "backupEmail": backupEmail, "otp": false, "sessions": [["id": "budget", "audience": "Budget · iOS", "current": true]]])
                }
                if command["path"] == "account/backup-email" {
                    backupEmail = command["body"]["value"]
                    return try response(["updated": true])
                }
                if command["path"] == "security/setup-code" {
                    return try response(["secret": "TESTONLY"], set: "__Host-phooey_ceremony=" + ticket)
                }
                guard command["path"] == "native/profile" else { throw URLError(.badURL) }
                return try response(["id": "owner", "email": "alex@example.test", "hasPassword": true,
                    "providers": [["id": "apple", "provider": "apple", "email": "alex@example.test"]],
                    "keys": [["id": "key", "label": "iCloud Keychain", "role": "primary"]]])
            case (portal, "/cloud/native/profile") where settingsDemo && cookie == portalCookie:
                return try response([
                    "id": "owner", "name": identity["name"], "email": "alex@example.test",
                    "backupEmail": backupEmail, "canClose": true,
                    "providers": [["id": "apple", "provider": "apple", "email": "alex@example.test"]],
                    "keys": [["id": "key", "label": "iCloud Keychain", "role": "primary"]],
                    "sessions": [
                        ["id": "account", "audience": "Account", "current": true],
                        ["id": "budget", "audience": "Budget · iOS", "current": false],
                    ],
                ])
            case (portal, "/cloud/account/backup-email") where settingsDemo && cookie == portalCookie:
                backupEmail = body["value"]
                return try response(["saved": "backup-email"])
            case (portal, "/cloud/account/credentials") where settingsDemo && cookie == portalCookie:
                if body["action"] == "password" {
                    return try response(["ticket": "test", "step": "current", "email": "alex@example.test"])
                }
                guard body["ticket"] == "test", body["code"] == "123456" else { throw URLError(.badURL) }
                return try response(["ticket": "test", "step": "password", "email": "alex@example.test"])
            case (portal, "/cloud/security/setup-code") where settingsDemo && cookie == portalCookie:
                return try response(["secret": "TESTTESTTESTTESTTESTTESTTESTTEST"])
            case (portal, "/cloud/native/closure") where settingsDemo && cookie == portalCookie && body.isNull:
                return try response(["household": "Test household", "people": 2, "ticket": "test"])
            case (portal, "/cloud/security/budget/signup"):
                if linkRequired { return try response(["code": "account_link_required"], status: 409) }
                guard cookie == "__Host-phooey_budget_nonce=" + nonce + "; __Host-phooey_ceremony=" + ticket,
                    body == ["displayName": "Rain"]
                else { return try response(status: 403) }
                return try response(["next": .string(portal + "/cloud/budget")], set: portalCookie)
            case (budget, "/auth/mobile/start"):
                mobileState = param("state")
                challenge = param("challenge")
                guard cookie.isEmpty, mobileState.count == 43, challenge.count == 43 else { throw URLError(.badURL) }
                return try response(
                    to: portal + "/cloud/budget?nonce=" + nonce, set: "__Host-phooey_budget_enter=ios." + nonce)
            case (portal, "/cloud/budget"):
                if param("nonce") == nonce && cookie.isEmpty {
                    return try response(
                        to: "/cloud/start?next=/cloud/budget", set: "__Host-phooey_budget_nonce=" + nonce)
                }
                guard cookie == "__Host-phooey_budget_nonce=" + nonce + "; " + portalCookie else {
                    throw URLError(.badURL)
                }
                return try response(to: budget + "/auth/accept?ticket=" + ticket)
            case (portal, "/cloud/start"):
                guard cookie == "__Host-phooey_budget_nonce=" + nonce else { throw URLError(.badURL) }
                return try response(
                    to: portal
                        + "/oauth2/v1/authorize?response_type=code&scope=openid+profile&client_id=test&redirect_uri=https%3A%2F%2Faccount.phooey.foo%2Fcloud%2Fcallback&state="
                        + state + "&code_challenge=" + nonce + "&code_challenge_method=S256",
                    set: "__Host-phooey_login=" + state)
            case (portal, "/identity/v1/authorize-password"), (portal, "/identity/v1/authorize-account"):
                let checking = path == "/identity/v1/authorize-account" && body["action"] == "continue"
                let login = "__Host-phooey_login=" + state
                guard body["email"] == "rain@example.test", body["state"].string == state,
                    body["codeChallenge"].string == nonce, body["codeChallengeMethod"] == "S256",
                    cookie == (checking ? login + "; __Host-phooey_budget_nonce=" + nonce : login)
                else { return try response(status: 403) }
                if checking {
                    if returningEmail { return try response(["signIn": true]) }
                    signupCodesSent += 1
                    return try response(["challenge": "signup"])
                }
                if body["action"] == "verify" {
                    guard body["challenge"] == "signup", body["mfaCode"] == "012345" else {
                        return try response(status: 403)
                    }
                    if returningEmail { return try response(["signIn": true]) }
                    return try response(["ticket": "verified"])
                }
                guard body["password"] == "Example9!" else { return try response(status: 403) }
                if verifyEmail {
                    var extra = approved
                    extra["nextPage"] = "email_mfa"
                    return try response(extra)
                }
                return try response(approved)
            case (portal, "/identity/v1/send-email-mfa"), (portal, "/identity/v1/reset-password-code"):
                return try response(["success": true])
            case (portal, "/identity/v1/process-email-mfa"):
                guard body["mfaCode"] == "012345" else { return try response(status: 403) }
                return try response(approved)
            case (portal, "/identity/v1/verify-reset-password-code"), (portal, "/identity/v1/reset-password"):
                guard body["code"] == "012345" else { return try response(status: 403) }
                return try response(["success": true])
            case (portal, "/cloud/callback"):
                guard param("state") == state, param("code") == "fictionalIdentityCode",
                    cookie.contains("__Host-phooey_login=" + state)
                else { throw URLError(.badURL) }
                if requireCode {
                    return try response(to: "/cloud/security/verify", set: "__Host-phooey_pending=" + ticket)
                }
                return try response(to: portal + "/cloud/budget", set: portalCookie)
            case (portal, "/cloud/security/verify-code"):
                guard body["code"] == "012345", cookie == "__Host-phooey_pending=" + ticket else {
                    return try response(status: 403)
                }
                return try response(["next": .string(portal + "/cloud/budget")], set: portalCookie)
            case (budget, "/auth/accept"):
                guard param("ticket") == ticket, cookie == "__Host-phooey_budget_enter=ios." + nonce else {
                    throw URLError(.badURL)
                }
                return try response(
                    to: "phooeybudget://signin?code=" + ticket + "&state=" + (wrongCallback ? "invalid" : mobileState))
            case (budget, "/auth/mobile/exchange"):
                let actual = Data(SHA256.hash(data: Data(body["verifier"].string.utf8))).base64EncodedString()
                    .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                    .replacingOccurrences(of: "=", with: "")
                guard actual == challenge, body["code"].string == ticket, cookie.isEmpty else {
                    throw URLError(.badURL)
                }
                challenge = ""
                deviceKey = try P256.Signing.PublicKey(x963Representation: decodeProof(body["key"].string))
                return try response(
                    ["device": .string(device), "expires": .int(Int(Date().timeIntervalSince1970) + 600)],
                    set: "__Host-phooey_session=" + token)
            case (budget, "/auth/mobile/challenge"):
                if renewalOffline { throw URLError(.notConnectedToInternet) }
                guard cookie.isEmpty else { throw URLError(.badURL) }
                return try response(["nonce": .string(nonce)])
            case (budget, "/auth/mobile/refresh"), (budget, "/auth/mobile/revoke"):
                let revoke = path.hasSuffix("/revoke")
                let action = revoke ? "revoke" : body["nonce"].string
                let message = Data("budget-ios:\(budget):\(device):\(action)".utf8)
                let signature = try P256.Signing.ECDSASignature(rawRepresentation: decodeProof(body["signature"].string))
                guard cookie.isEmpty, let deviceKey, body["device"].string == device,
                    try decodeProof(body["key"].string) == deviceKey.x963Representation,
                    revoke || action == nonce, deviceKey.isValidSignature(signature, for: message)
                else { throw URLError(.badURL) }
                if revoke {
                    deviceRevoked = true
                    return try response(status: 204)
                }
                if deviceRevoked { return try response(status: 401) }
                renewed = true
                expireAccess = false
                return try response(
                    ["userId": .string(wrongSession ? "changed" : "owner"),
                     "expires": .int(Int(Date().timeIntervalSince1970) + 600)],
                    set: "__Host-phooey_session=" + String(repeating: "r", count: 43))
            case (local, "/budget/api/bootstrap"), (local, "/api/bootstrap"):
                guard cookie.isEmpty else { throw URLError(.badURL) }
                return try response(["hosted": false, "loginUrl": ""])
            case (local, "/budget/api/login"), (local, "/api/login"):
                guard cookie.isEmpty, body["key"] == "exampleonly" else { return try response(status: 401) }
                return try response(identity, set: "__Host-budget=" + key)
            default:
                let expected = hosted ? "__Host-phooey_session=" + token : "__Host-budget=" + key
                guard cookie == expected, !expireAccess else { return try response(status: 401) }
                if hosted && path.hasSuffix("/api/native-subscription") {
                    let action = body["action"].string
                    planActions.append(action)
                    if ProcessInfo.processInfo.arguments.contains("-otherPurchaseOwner") {
                        if action == "sync" {
                            if ProcessInfo.processInfo.arguments.contains("-slowPlan") {
                                try await Task.sleep(for: .seconds(8))
                            }
                            return try response(["error": "This subscription belongs to another Phooey account. Sign in with the original account or use account recovery."], status: 409)
                        }
                        if action == "status" {
                            return try response(["billingEnabled": true, "canBuy": true, "trialPlan": "bundle",
                                "webBudgetPriceUSD": 10, "trialUntil": .int(Int(Date.now.timeIntervalSince1970) + 14 * 86400)])
                        }
                    }
                    if action == "start" {
                        guard needsHousehold && trialEligible else { return try response(status: 409) }
                        needsHousehold = false
                        trialEligible = false
                        return try response(["eligible": false, "trialPlan": "bundle"])
                    }
                    guard action == "status" else { return try response(status: 403) }
                    if expiring {
                        return try response(["billingEnabled": true, "canBuy": true, "trialPlan": "budget",
                            "trialUntil": .int(Int(Date.now.timeIntervalSince1970) + 86400)])
                    }
                    if ProcessInfo.processInfo.arguments.contains("-webMember") {
                        return try response(["billingEnabled": false, "storeKitEnabled": false, "canBuy": false,
                            "provider": "Stripe", "plan": "bundle", "renew": true])
                    }
                    if ProcessInfo.processInfo.arguments.contains("-outsidePilot") {
                        if ProcessInfo.processInfo.arguments.contains("-trialEligible") {
                            return try response(["billingEnabled": true, "storeKitEnabled": false, "eligible": true, "canBuy": false])
                        }
                        return try response(["billingEnabled": false, "eligible": false, "canBuy": false])
                    }
                    var plan: JSON = ["billingEnabled": true, "eligible": .bool(trialEligible), "canBuy": true]
                    if ProcessInfo.processInfo.arguments.contains("-webOffer") {
                        plan["webBudgetPriceUSD"] = 10
                    }
                    return try response(plan)
                }
                if path.hasSuffix("/api/households/local/leave") && request.httpMethod == "GET" { return try response(["retire": false]) }
                if settingsDemo && path.hasPrefix("/api/households/local/") {
                    switch path.split(separator: "/").last {
                    case "members":
                        return try response([["id": "owner", "name": "Alex Rivera", "role": "owner"],
                                             ["id": "member", "name": "Sam Rivera", "role": "editor"]])
                    case "invitations": return try response([])
                    case "push":
                        if request.httpMethod == "POST" {
                            if !body["topics"].array.isEmpty && body["registration"]["token"] != "fixture" {
                                return try response(status: 400)
                            }
                            push["topics"] = body["topics"]
                            push["quiet"] = body["quiet"]
                            push["registered"] = .bool(!body["topics"].array.isEmpty)
                            push["route"] = push["registered"].bool ? "a857dda2-d8c9-4800-bbe2-44866706e212" : .null
                        }
                        return try response(push)
                    case "notifications":
                        if ProcessInfo.processInfo.arguments.contains("-notificationDemo") {
                            return try response(["available": true, "topics": ["household", "invitations"], "events": [
                                ["id": "invite", "topic": "invitations", "title": "Household invitation created", "date": "2026-12-29"],
                                ["id": "member", "topic": "household", "title": "A member joined the household", "date": "2026-12-31"],
                            ]])
                        }
                        return try response(["available": true, "topics": ["bills", "tags"], "weeklyDigest": true, "events": []])
                    case "connections": return try response(["grants": []])
                    case "jobs": return try response(["jobs": []])
                    case "connection", "schedule", "refresh":
                        if ProcessInfo.processInfo.arguments.contains("-emptyLedger") {
                            return try response(["connected": false])
                        }
                        if path.hasSuffix("/schedule") { syncHours = body["syncHoursUtc"] }
                        if ProcessInfo.processInfo.arguments.contains("-partialFeed") {
                            if path.hasSuffix("/refresh") { synced = true }
                            let now = Int(Date.now.timeIntervalSince1970)
                            return try response([
                                "connected": true, "status": synced ? "connected" : "attention",
                                "selected": ["checking", "savings", "card"],
                                "accounts": [["id": "checking", "name": "Everyday checking"],
                                             ["id": "savings", "name": "Savings"], ["id": "card", "name": "Everyday card"]],
                                "syncResults": [
                                    ["id": "checking", "status": "synced", "at": .int(now - 1800)],
                                    ["id": "savings", "status": synced ? "synced" : "missing", "at": .int(now - 1800)],
                                    ["id": "card", "status": "synced", "at": .int(now - 1800)],
                                ],
                                "lastSuccess": .string(Date.now.addingTimeInterval(-7200).ISO8601Format()),
                                "error": synced ? .null : "Some bank history could not be refreshed. Retry the feed.",
                            ])
                        }
                        return try response(["connected": true, "status": "connected", "selected": ["checking"],
                                             "accounts": [["id": "checking", "name": "Everyday checking", "currency": "USD"]],
                                             "lastSuccess": "2026-12-31T18:30:00.000Z",
                                             "generation": "river", "syncHoursUtc": syncHours])
                    default: break
                    }
                }
                if path.hasSuffix("/api/session") { return try response(identity) }
                if path.hasSuffix("/api/logout") { return try response(["ok": true]) }
                if request.httpMethod == "GET", path.hasSuffix("/api/households/local/jobs"), param("kind") == "import" {
                    return try response(["jobs": []])
                }
                if request.httpMethod == "GET", path.hasSuffix("/api/households/local/imports/history") {
                    return try response([])
                }
                if path.hasSuffix("/api/households/local/data") {
                    if retryFirstLoad {
                        retryFirstLoad = false
                        try await Task.sleep(for: .seconds(3))
                        throw URLError(.notConnectedToInternet)
                    }
                    if ledger == nil {
                        ledger = ProcessInfo.processInfo.arguments.contains("-emptyLedger")
                            ? try LedgerEngine().call("initial", []) : try TestHousehold.load(includeTransfers: true)
                        if ProcessInfo.processInfo.arguments.contains("-linkedDemo"), var data = ledger {
                            data["accounts"] = .array(data["accounts"].array.map { item in
                                var row = item
                                if row.id == "checking" { row["providerId"] = "checking" }
                                return row
                            })
                            ledger = data
                        }
                        if ProcessInfo.processInfo.arguments.contains("-filterFixture"), var data = ledger {
                            let today = JSON.string(householdDay(data))
                            data["settings"]["schedule"] = ["unit": "week", "interval": 1, "anchor": today]
                            data["accounts"] = .array(data["accounts"].array + [
                                ["id": "travel", "name": "Travel wallet", "kind": "cash", "balance": 50000,
                                 "currency": "EUR", "date": today]
                            ])
                            data["transactions"] = .array(data["transactions"].array + [
                                ["id": "bakery", "date": today, "accountId": "travel", "type": "expense",
                                 "payee": "River Bakery", "categoryId": "cat1", "amount": -850, "review": true],
                                ["id": "pending", "date": today, "accountId": "checking", "type": "expense",
                                 "payee": "Corner Coffee", "amount": -400, "pending": true]
                            ])
                            ledger = data
                        }
                        if ProcessInfo.processInfo.arguments.contains("-scheduledEntry"), var data = ledger {
                            var bill = data["bills"][0]
                            bill.remove("repeat")
                            data["bills"] = .array([bill])
                            data["transactions"] = .array(data["transactions"].array.map { item in
                                guard item.id == "recent0" else { return item }
                                var row = item
                                row["occurrence"] = .string(bill.id + ":" + bill["due"].string)
                                return row
                            })
                            ledger = data
                        }
                    }
                    return try response(ledger!)
                }
                if path.hasSuffix("/api/households/local/actions"), let data = ledger {
                    guard body["revision"] == data["revision"] else { return try response(status: 409) }
                    let day = JSON.string(householdDay(data))
                    let next = try LedgerEngine().call("preview", [data, body["action"], day, day])["data"]
                    ledger = next
                    return try response(next)
                }
                throw URLError(.unsupportedURL)
            }
        }
    }
#endif

#if BUDGET_UI_TESTS
extension AuthenticationFixture {
    @MainActor static func makeLock() -> AppLock {
        let flags = ProcessInfo.processInfo.arguments
        guard flags.contains("-testAppLock") else { return AppLock() }
        let suite = "budget.lock.fixture"
        let defaults = UserDefaults(suiteName: suite)!
        if flags.contains("-resetLock") { defaults.removePersistentDomain(forName: suite) }
        var calls = 0
        return AppLock(defaults: defaults) { _, _ in
            calls += 1
            // Cancel the first automatic prompt, then allow a manual retry.
            return calls != (flags.contains("-resetLock") ? 2 : 1)
        }
    }
}
#endif
