import AuthenticationServices
import CryptoKit
import GoogleSignIn
import SwiftUI

// Use the DynamicProperty wrapper supported by the iOS 17 deployment target.
typealias ViewState<Value> = SwiftUI.State<Value>

@main
struct PhooeyFinanceApp: App {
  var body: some Scene {
    WindowGroup {
      FinanceWorkspace().onOpenURL { url in
        if FinanceAuthorization.googleConfigured { _ = GIDSignIn.sharedInstance.handle(url) }
      }
    }
  }
}

let portal = URL(string: "https://finance.phooey.foo")!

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
  func browserSignIn(_ choice: FinanceMethod? = nil) {
    guard !busy else { return }
    do {
      let proof = try MobileProof()
      var url = URLComponents(
        url: portal.appendingPathComponent("cloud/mobile/start"), resolvingAgainstBaseURL: false)!
      url.queryItems = [
        URLQueryItem(
          name: "challenge", value: proof.challenge),
        URLQueryItem(name: "state", value: proof.state),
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
          do {
            let code = try proof.code(from: callback?.absoluteString ?? "")
            try await self.redeem(code, proof.verifier)
          } catch {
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
    let (data, response) = try await signInTransport.data(for: request)
    try Task.checkCancellation()
    guard let http = response as? HTTPURLResponse, http.url == url, http.statusCode == 200 else {
      throw URLError(.userAuthenticationRequired)
    }
    return (data, http)
  }
  func redeem(_ code: String, _ verifier: String) async throws {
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
      cookie.name == "__Host-phooey_dashboard", cookie.isSecure, cookie.isHTTPOnly, cookie.path == "/",
      cookie.domain == grant.origin.host, !cookie.value.isEmpty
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
        .overlay { if session.expired { FinanceSignInView() } }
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
        FinanceSignInView()
      }
    }.environmentObject(session).tint(.financeAction)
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
