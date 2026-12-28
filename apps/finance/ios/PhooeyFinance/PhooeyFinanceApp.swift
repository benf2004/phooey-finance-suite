import AuthenticationServices
import CryptoKit
import Security
import SwiftUI

// Use the DynamicProperty wrapper supported by the iOS 17 deployment target.
typealias ViewState<Value> = SwiftUI.State<Value>

@main
struct PhooeyFinanceApp: App {
  var body: some Scene {
    WindowGroup { FinanceWorkspace() }
  }
}

let portal = URL(string: "https://finance.phooey.foo")!

private func base64URL(_ data: Data) -> String {
  data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}
private func randomSecret() throws -> String {
  var bytes = [UInt8](repeating: 0, count: 32)
  guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
    throw URLError(.unknown)
  }
  return base64URL(Data(bytes))
}

@MainActor
final class WorkspaceSession: NSObject, ObservableObject,
  ASWebAuthenticationPresentationContextProviding
{
  @Published var origin: URL?
  @Published private(set) var workspaceID = UUID()
  @Published var displayName: String?
  @Published var merchantIcons = false
  @Published var organizationRevision = 0
  @Published var lastHistoryEdit: String?
  var iconScope: String {
    guard let origin, let cookie = HTTPCookieStorage.shared.cookies(for: origin)?.first(where: { $0.name == "__Host-phooey_dashboard" }) else { return "" }
    return base64URL(Data(SHA256.hash(data: Data((origin.absoluteString + cookie.value).utf8))))
  }
  @Published var expired = false
  @Published var busy = false
  @Published var message: String?
  @Published var accountURL = portal.appendingPathComponent("cloud/account")
  private let transport: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = .shared
    config.urlCache = nil
    return URLSession(configuration: config)
  }()
  private var chooseAccount = false
  private var viewScope: String?
  private var auth: ASWebAuthenticationSession?

  init(restoreSavedWorkspace: Bool = true) {
    super.init()
    guard restoreSavedWorkspace else { return }
    if let saved = UserDefaults.standard.url(forKey: "workspace"), saved.scheme == "https" {
      origin = saved
    }
  }
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
      ?? ASPresentationAnchor()
  }
  @Published private(set) var method: FinanceMethod?
  func signIn(_ choice: FinanceMethod? = nil) {
    guard !busy else { return }
    method = choice
    do {
      let verifier = try randomSecret()
      let state = try randomSecret()
      var url = URLComponents(
        url: portal.appendingPathComponent("cloud/mobile/start"), resolvingAgainstBaseURL: false)!
      url.queryItems = [
        URLQueryItem(
          name: "challenge", value: base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))),
        URLQueryItem(name: "state", value: state),
      ]
      if let choice { url.queryItems?.append(.init(name: "method", value: choice.rawValue)) }
      busy = true
      message = nil
      auth = ASWebAuthenticationSession(url: url.url!, callbackURLScheme: "phooeyfinance") {
        [weak self] callback, error in
        Task { @MainActor in
          guard let self else { return }
          defer {
            self.busy = false
            self.auth = nil
          }
          if let error {
            if (error as NSError).code != ASWebAuthenticationSessionError.canceledLogin.rawValue {
              self.message = error.localizedDescription
            }
            return
          }
          guard let callback, callback.host == "signin",
            let parts = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
            parts.first(where: { $0.name == "state" })?.value == state,
            let code = parts.first(where: { $0.name == "code" })?.value
          else {
            self.message = "Sign-in expired. Please sign in again."
            return
          }
          do { try await self.redeem(code, verifier) } catch {
            self.message = error.localizedDescription
          }
        }
      }
      auth?.prefersEphemeralWebBrowserSession = chooseAccount || choice == .signup
      auth?.presentationContextProvider = self
      if auth?.start() != true {
        busy = false
        message = "Sign-in could not open. Try again."
      }
    } catch { message = error.localizedDescription }
  }
  private func post(_ url: URL, _ fields: [String: String]) async throws -> (Data, HTTPURLResponse)
  {
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(fields)
    let (data, response) = try await transport.data(for: request)
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      throw URLError(.userAuthenticationRequired)
    }
    return (data, http)
  }
  private func redeem(_ code: String, _ verifier: String) async throws {
    struct Ticket: Decodable {
      let origin: URL
      let ticket: String
      let viewScope: String?
    }
    let (data, _) = try await post(
      portal.appendingPathComponent("cloud/mobile/exchange"), ["code": code, "verifier": verifier])
    let grant = try JSONDecoder().decode(Ticket.self, from: data)
    guard grant.origin.scheme == "https" else { throw URLError(.badServerResponse) }
    let (_, response) = try await post(
      grant.origin.appendingPathComponent("cloud/mobile/accept"), ["ticket": grant.ticket])
    guard let header = response.value(forHTTPHeaderField: "Set-Cookie"),
      let cookie = HTTPCookie.cookies(
        withResponseHeaderFields: ["Set-Cookie": header], for: grant.origin
      ).first,
      cookie.name == "__Host-phooey_dashboard"
    else { throw URLError(.userAuthenticationRequired) }
    HTTPCookieStorage.shared.setCookie(cookie)
    UserDefaults.standard.set(grant.origin, forKey: "workspace")
    chooseAccount = false
    // Preserve an open draft only when the gateway verifies the same workspace and owner.
    // Older gateways have no view scope, so conservatively rebuild on reauthentication.
    if origin != grant.origin || viewScope == nil || viewScope != grant.viewScope {
      workspaceID = UUID()
      lastHistoryEdit = nil
    }
    viewScope = grant.viewScope
    displayName = nil
    merchantIcons = false
    accountURL = portal.appendingPathComponent("cloud/account")
    origin = grant.origin
    expired = false
  }
  func data(
    _ path: String, query: [URLQueryItem] = [], method: String = "GET",
    body: Data? = nil, key: String? = nil
  ) async throws -> Data {
    guard let origin else { throw WorkspaceError("Sign in to open your workspace.") }
    var components = URLComponents(
      url: origin.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
    components.queryItems = query.isEmpty ? nil : query
    var request = URLRequest(url: components.url!, cachePolicy: .reloadIgnoringLocalCacheData)
    request.httpMethod = method
    request.httpBody = body
    if method != "GET" {
      request.setValue(
        origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")),
        forHTTPHeaderField: "Origin")
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    if let key { request.setValue(key, forHTTPHeaderField: "Idempotency-Key") }
    let requestedWorkspace = workspaceID
    let (data, response) = try await transport.data(for: request)
    guard workspaceID == requestedWorkspace else { throw CancellationError() }
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    if http.statusCode == 401 {
      expired = true
      throw WorkspaceError("Your session expired. Sign in to continue.")
    }
    guard (200..<300).contains(http.statusCode) else {
      let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      let nested = value?["error"] as? [String: Any]
      let detail = (nested?["details"] as? [[String: String]])?.first
      let reason = detail.map {
        [$0["path"], $0["message"]].compactMap { $0 }.joined(separator: " · ")
      }
      throw WorkspaceError(
        reason ?? nested?["message"] as? String ?? value?["error"] as? String
          ?? (http.statusCode == 402
            ? "Your subscription has ended."
            : "The workspace request failed (\(http.statusCode))."),
        status: http.statusCode)
    }
    return data
  }
  func get<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
    try JSONDecoder().decode(T.self, from: await data(path, query: query))
  }
  func refreshAccountURL() async {
    struct Information: Decodable { let accountUrl: URL?; let merchantIcons: Bool?; let displayName: String? }
    if let url = try? await get("api/session") as Information {
      displayName = url.displayName
      merchantIcons = url.merchantIcons == true
      if let account = url.accountUrl, account.scheme == "https" { accountURL = account }
    }
  }
  func signOut() async {
    guard !busy else { return }
    busy = true
    defer { busy = false }
    do {
      _ = try await data("api/logout", method: "POST", body: Data("{}".utf8))
      clearLocalSession()
    } catch { message = error.localizedDescription }
  }
  func clearLocalSession() {
    workspaceID = UUID()
    viewScope = nil
    chooseAccount = true
    if let origin {
      for cookie in HTTPCookieStorage.shared.cookies(for: origin) ?? []
      where cookie.name == "__Host-phooey_dashboard" {
        HTTPCookieStorage.shared.deleteCookie(cookie)
      }
    }
    UserDefaults.standard.removeObject(forKey: "workspace")
    displayName = nil
    merchantIcons = false
    lastHistoryEdit = nil
    accountURL = portal.appendingPathComponent("cloud/account")
    origin = nil
    expired = false
    message = nil
  }
}

struct WorkspaceError: LocalizedError {
  let errorDescription: String?
  let status: Int?
  init(_ text: String, status: Int? = nil) {
    errorDescription = text
    self.status = status
  }
}

struct FinanceWorkspace: View {
  @StateObject private var session = WorkspaceSession()
  @ViewState private var settings = false
  var body: some View {
    Group {
      if session.origin != nil {
        TabView {
          NavigationStack {
            OverviewScreen()
              .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                  Button { settings = true } label: {
                    Label("Workspace", systemImage: "person.crop.circle")
                  }.disabled(session.busy)
                }
              }
          }
          .tabItem { Label("Overview", systemImage: "chart.xyaxis.line") }
          NavigationStack { TransactionsScreen() }
            .tabItem { Label("Transactions", systemImage: "list.bullet.rectangle") }
          NavigationStack { PayeesScreen() }
            .tabItem { Label("Payees", systemImage: "storefront") }
          NavigationStack { InvoiceListScreen() }
            .tabItem { Label("Invoices", systemImage: "doc.text") }
        }
        .financeNavigation()
        .id(session.workspaceID)
        .sensoryFeedback(.success, trigger: session.organizationRevision)
        .task(id: session.expired) {
          if !session.expired { await session.refreshAccountURL() }
        }
        .accessibilityHidden(session.expired)
        .overlay { if session.expired { signInView } }
        .sheet(isPresented: $settings) { WorkspaceSettings() }
        .onDisappear { settings = false }
        .alert(
          "Workspace",
          isPresented: Binding(
            get: { session.message != nil && !session.expired },
            set: { if !$0 { session.message = nil } })
        ) {
          Button("OK") { session.message = nil }
        } message: {
          Text(session.message ?? "")
        }
      } else {
        signInView
      }
    }.environmentObject(session).tint(.financeAction)
  }

  private var signInView: some View {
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
          Text(session.expired ? "Sign in again" : "Your business at a glance")
            .font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
          Text(session.expired ? "Your session expired." : "Review cash flow, organize transactions and send invoices.")
            .foregroundStyle(.secondary).frame(maxWidth: 330)
          if let message = session.message {
            Label(message, systemImage: "exclamationmark.circle")
              .onAppear { UIAccessibility.post(notification: .announcement, argument: message) }
          }
          VStack(spacing: 12) {
            ForEach(FinanceMethod.signInChoices, id: \.self) { method in
              Button { session.signIn(method) } label: {
                HStack(spacing: 8) {
                  if session.busy && session.method == method {
                    ProgressView().tint(method == .apple ? Color(uiColor: .systemBackground) : .financeAction)
                  } else if method == .google {
                    Image("GoogleMark").resizable().scaledToFit().frame(width: 22, height: 22)
                  } else {
                    Image(systemName: method.symbol).font(.title3)
                  }
                  Text(method.title).font(.headline).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16).padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: 52)
                .foregroundStyle(method == .apple ? Color(uiColor: .systemBackground) : .primary)
                .background(method == .apple ? Color.primary : Color(uiColor: .secondarySystemGroupedBackground), in: Capsule())
                .overlay { Capsule().strokeBorder(Color.secondary.opacity(0.28)) }
                .contentShape(Capsule())
              }
              .buttonStyle(.plain).accessibilityLabel(method.title)
              .accessibilityIdentifier("finance.signIn." + method.rawValue)
            }
          }
          if session.expired {
            Button("Return to Sign In", role: .cancel) { session.clearLocalSession() }
          } else {
            Button("Create an Account") { session.signIn(.signup) }
              .font(.headline).frame(minHeight: 44)
          }
          Text("Continue in Phooey Account to confirm your workspace.")
            .font(.footnote).foregroundStyle(.secondary)
        }
        .disabled(session.busy).multilineTextAlignment(.center)
        .frame(maxWidth: 440).padding(24)
        .frame(maxWidth: .infinity, minHeight: geometry.size.height)
      }
    }.background(Color(uiColor: .systemGroupedBackground))
  }
}

enum FinanceMethod: String {
  case apple, google, email, passkey, signup
  static var signInChoices: [Self] { [.apple, .google, .email, .passkey] }
  var title: String {
    switch self {
    case .apple: "Continue with Apple"
    case .google: "Continue with Google"
    case .email: "Continue with Email"
    case .passkey: "Use a Passkey"
    case .signup: "Create an Account"
    }
  }
  var symbol: String {
    switch self {
    case .apple: "apple.logo"
    case .google: "globe"
    case .email: "envelope"
    case .passkey: "person.badge.key"
    case .signup: "person.badge.plus"
    }
  }
}

private struct WorkspaceSettings: View {
  @EnvironmentObject private var session: WorkspaceSession
  @Environment(\.dismiss) private var dismiss
  @ViewState private var switchAccount = false
  @ViewState private var confirmLogout = false

  var body: some View {
    NavigationStack {
      List {
        Section {
          VStack(alignment: .leading, spacing: 6) {
            Text(session.displayName ?? "Finance").font(.title2.bold())
            if let host = session.origin?.host { Text(host).foregroundStyle(.secondary) }
          }.padding(.vertical, 8).accessibilityElement(children: .combine)
          Link(destination: session.accountURL) {
            Label("Manage Subscription", systemImage: "arrow.up.right.square")
          }
        }
        NavigationLink {
          BankActivity()
        } label: {
          Label("Bank Sync", systemImage: "building.columns")
        }
        Section {
          Button("Switch Account", systemImage: "person.2") { switchAccount = true }
          Button("Sign Out Everywhere", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
            confirmLogout = true
          }
        }
        if session.busy { ProgressView("Signing out") }
      }
      .disabled(session.busy)
      .navigationTitle("Workspace").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
      .confirmationDialog("Leave this workspace on this device?", isPresented: $switchAccount, titleVisibility: .visible) {
        Button("Switch Account") { session.clearLocalSession() }
      } message: {
        Text("Other devices stay signed in.")
      }
      .confirmationDialog("Sign out of all Phooey sessions?", isPresented: $confirmLogout, titleVisibility: .visible) {
        Button("Sign Out Everywhere", role: .destructive) {
          dismiss()
          Task { await session.signOut() }
        }
      }
    }
    .onChange(of: session.expired) { if session.expired { dismiss() } }
  }
}

private struct BankActivity: View {
  struct Snapshot: Decodable {
    struct Connection: Decodable {
      let status: String
      let last_success, last_error: String?
      let selectedAccounts: [String]
    }
    struct Job: Decodable, Identifiable {
      struct Progress: Decodable { let percent, recordsProcessed: Int }
      let id, kind, status, created_at: String
      let error: String?
      let syncProgress: Progress?
    }
    let connection: Connection?
    let jobs: [Job]
  }

  @EnvironmentObject private var session: WorkspaceSession
  @ViewState private var refreshing = false
  @ViewState private var snapshot: Snapshot?
  @ViewState private var message: String?

  var body: some View {
    List {
      if let message { RetryRow(message: message) { await load() } }
      if let snapshot {
        if let connection = snapshot.connection {
          Section("SimpleFIN") {
            LabeledContent("Status", value: connection.status.capitalized)
            LabeledContent("Selected accounts", value: String(connection.selectedAccounts.count))
            if let last = connection.last_success {
              LabeledContent("Last successful sync", value: timestamp(last))
            }
            if let error = connection.last_error, !error.isEmpty {
              Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.ledgerRust)
            }
          }
        } else {
          ContentUnavailableView("No bank connected", systemImage: "building.columns",
            description: Text("Connect SimpleFIN in your Finance web workspace."))
        }
        let jobs = snapshot.jobs.filter { $0.kind == "sync" }
        if !jobs.isEmpty {
          Section("Recent syncs") {
            ForEach(jobs) { job in
              VStack(alignment: .leading, spacing: 8) {
                LedgerPair {
                  Text(job.status.capitalized).font(.headline)
                } trailing: {
                  Text(timestamp(job.created_at)).font(.subheadline).foregroundStyle(.secondary)
                }
                if let progress = job.syncProgress {
                  if job.status == "running" {
                    ProgressView(value: Double(progress.percent), total: 100)
                      .accessibilityLabel("Sync progress")
                  }
                  Text("\(progress.recordsProcessed) records processed").font(.subheadline).monospacedDigit()
                }
                if let error = job.error, !error.isEmpty {
                  Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.ledgerRust)
                }
              }.padding(.vertical, 4)
            }
          }
        }
      } else if message == nil {
        ProgressView("Checking bank sync")
      }
    }
    .navigationTitle("Bank Sync").navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        if refreshing && snapshot != nil {
          ProgressView("Checking status").labelsHidden()
        } else {
          Button("Refresh status", systemImage: "arrow.clockwise") { Task { await load() } }
            .disabled(refreshing)
        }
      }
    }
    .refreshable { await load() }
    .task { await load() }
  }

  private func timestamp(_ value: String) -> String {
    let iso = value.contains("T") ? value : value.replacingOccurrences(of: " ", with: "T") + "Z"
    return (try? Date(iso, strategy: .iso8601))?.formatted(date: .abbreviated, time: .shortened) ?? value
  }

  private func load() async {
    guard !refreshing else { return }
    refreshing = true
    defer { refreshing = false }
    message = nil
    do { snapshot = try await session.get("api/sync") }
    catch { if !Task.isCancelled { message = error.localizedDescription } }
  }
}


private extension View {
  @ViewBuilder func financeNavigation() -> some View {
    if #available(iOS 18, *) {
      tabViewStyle(.sidebarAdaptable)
    } else {
      self
    }
  }
}
