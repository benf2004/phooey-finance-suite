import SwiftUI
import UserNotifications

struct PushLink: Equatable, Sendable {
    let route: String
    let topic: String
    init?(_ payload: [AnyHashable: Any]) {
        guard let route = payload["route"] as? String, UUID(uuidString: route) != nil,
            let topic = payload["topic"] as? String, pushTopics.contains(where: { $0.0 == topic })
        else { return nil }
        self.route = route
        self.topic = topic
    }
}

let pushTopics =
    [("transactions", "New Transactions"), ("budget", "Budget Changes")] + reminderTopics

@MainActor
final class PushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(
        _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data
    ) {
        BudgetPush.shared.received(token)
    }

    func application(
        _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        BudgetPush.shared.failed = true
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
            let link = PushLink(response.notification.request.content.userInfo)
        else { return }
        await MainActor.run { BudgetPush.shared.link = link }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }
}

@MainActor @Observable final class BudgetPush {
    static let shared = BudgetPush()
    static var environment: String {
        Bundle.main.object(forInfoDictionaryKey: "BudgetPushEnvironment") as? String ?? "development"
    }
    var link: PushLink?
    var failed = false
    private var token: String?
    private weak var store: BudgetStore?
    private var routes: [String: String] {
        get {
            UserDefaults.standard.dictionary(forKey: "budget.push.routes") as? [String: String] ?? [:]
        }
        set { UserDefaults.standard.set(newValue, forKey: "budget.push.routes") }
    }

    func remember(_ preferences: JSON, scope: String) {
        let route = preferences["route"].string
        routes[scope] = route.isEmpty ? nil : route
    }

    func household(for link: PushLink, in store: BudgetStore) -> String? {
        guard store.pushEligible else { return nil }
        let user = store.session["userId"].string
        return store.session["households"].array.first { routes[user + "." + $0.id] == link.route }?.id
    }

    // A foreground refresh often starts before the notification delegate runs.
    // Keep the tap pending while that refresh or an editor owns the screen.
    func pendingLink(in store: BudgetStore, blocked: () -> Bool) async -> (PushLink, String)? {
        guard let current = link else { return nil }
        while store.busy || blocked() {
            guard link == current, !Task.isCancelled else { return nil }
            do { try await Task.sleep(for: .milliseconds(200)) } catch { return nil }
        }
        guard !Task.isCancelled, link == current else { return nil }
        guard let home = household(for: current, in: store) else {
            link = nil
            return nil
        }
        return (current, home)
    }

    func clear() {
        token = nil
        store = nil
        link = nil
        guard !routes.isEmpty else { return }
        routes = [:]
        UIApplication.shared.unregisterForRemoteNotifications()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        Task { try? await UNUserNotificationCenter.current().setBadgeCount(0) }
    }

    func resume(_ store: BudgetStore) async {
        #if BUDGET_UI_TESTS
            return
        #else
            guard store.pushEligible, !routes.isEmpty else { return }
            self.store = store
            let center = UNUserNotificationCenter.current()
            let status = await center.notificationSettings().authorizationStatus
            guard store.pushEligible, !Task.isCancelled else { return }
            try? await center.setBadgeCount(0)
            if status == .denied {
                token = nil
                _ = try? await store.request("/api/push-token", method: "DELETE")
                return
            }
            if status == .authorized || status == .provisional {
                UIApplication.shared.registerForRemoteNotifications()
            }
        #endif
    }

    private func registration(_ token: String) -> JSON {
        [
            "token": .string(token), "environment": .string(Self.environment),
            "zone": .string(TimeZone.current.identifier),
        ]
    }

    func received(_ bytes: Data) {
        let value = bytes.map { String(format: "%02x", $0) }.joined()
        token = value
        guard let store, store.pushEligible, !routes.isEmpty else { return }
        Task {
            guard store.pushEligible, token == value else { return }
            _ = try? await store.request("/api/push-token", method: "POST", body: registration(value))
        }
    }

    func register(_ store: BudgetStore) async throws -> JSON {
        #if BUDGET_UI_TESTS
            return registration("fixture")
        #else
            self.store = store
            let scope = store.scope
            guard
                try await UNUserNotificationCenter.current().requestAuthorization(options: [
                    .alert, .sound, .badge,
                ])
            else {
                throw BudgetFailure("Allow notifications for Budget in iOS Settings.")
            }
            guard store.pushEligible, scope == store.scope else { throw CancellationError() }
            failed = false
            token = nil
            UIApplication.shared.registerForRemoteNotifications()
            for _ in 0..<100 {
                if let token { return registration(token) }
                if failed { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            throw BudgetFailure("Couldn’t register with Apple. Check your connection and try again.")
        #endif
    }
}

struct PushPreferences: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @State private var loaded: JSON = .null
    @State private var selected = Set<String>()
    @State private var quiet = false
    @State private var start = time(22 * 60)
    @State private var end = time(8 * 60)
    @State private var busy = false
    @State private var denied = false
    @State private var message: String?
    private var available: Bool { loaded[BudgetPush.environment].bool }
    private static func time(_ minutes: Int) -> Date {
        Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: .now)
            ?? .now
    }
    private func minutes(_ date: Date) -> Int {
        let clock = Calendar.current
        return clock.component(.hour, from: date) * 60 + clock.component(.minute, from: date)
    }

    var body: some View {
        Form {
            if denied {
                Section {
                    Text("Allow notifications for Budget in iOS Settings to get alerts on this device.")
                    Button("Open Settings") { openURL(URL(string: UIApplication.openSettingsURLString)!) }
                }
            }
            if !store.pushEligible {
                Text("Sign out and sign in again on this device to set up push notifications.")
            } else if loaded.isNull {
                if message == nil { ProgressView() }
            } else {
                if !available {
                    Text(
                        "Push notifications are unavailable. You can still turn off all alerts for this household."
                    )
                } else if !loaded["registered"].bool && !loaded["topics"].array.isEmpty {
                    Text("Save your choices to reconnect this device.")
                }
                Section {
                    ForEach(pushTopics, id: \.0) { topic, title in
                        Toggle(
                            title, systemImage: notificationSymbol(topic),
                            isOn: Binding(
                                get: { selected.contains(topic) },
                                set: { enabled in
                                    if enabled { selected.insert(topic) } else { selected.remove(topic) }
                                })
                        )
                        .disabled(!available || denied || busy)
                    }
                } header: {
                    Text("This device")
                } footer: {
                    Text(
                        "Get alerts for this household, even when Budget is closed. Previews hide amounts, names and merchants. Transactions and budget edits saved on this device won’t alert you."
                    )
                }
                if !selected.isEmpty && available && !denied {
                    Section {
                        Toggle("Quiet Hours", systemImage: "moon.fill", isOn: $quiet)
                        if quiet {
                            DatePicker("From", selection: $start, displayedComponents: .hourAndMinute)
                            DatePicker("Until", selection: $end, displayedComponents: .hourAndMinute)
                        }
                    } footer: {
                        if quiet {
                            Text(
                                "Alerts are held until the next check after quiet hours in this device’s time zone."
                            )
                        }
                    }.disabled(busy)
                }
                if !loaded["topics"].array.isEmpty {
                    Button("Turn Off All Push Notifications", role: .destructive) {
                        Task { await save(turnOff: true) }
                    }.disabled(busy || !store.online)
                }
            }
            if let message {
                Section {
                    Text(message).foregroundStyle(.secondary)
                    if loaded.isNull { Button("Try Again") { Task { await load() } } }
                }
            }
        }
        .budgetPanel().navigationTitle("Push Notifications")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { Task { await save() } }
                    .disabled(
                        busy || !store.online || !available || denied
                            || (quiet && !selected.isEmpty && minutes(start) == minutes(end)))
            }
        }
        .task { if store.pushEligible { await load() } }
        .task(id: phase) { if phase == .active { await checkPermission() } }
    }

    private func checkPermission() async {
        denied =
            await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
    }

    private func load() async {
        message = nil
        do {
            loaded = try await store.request("/notifications/push")
            BudgetPush.shared.remember(loaded, scope: store.scope)
            selected = Set(loaded["topics"].array.map(\.string))
            quiet = !loaded["quiet"].isNull
            if quiet {
                start = Self.time(loaded["quiet"]["start"].int)
                end = Self.time(loaded["quiet"]["end"].int)
            }
        } catch { message = error.localizedDescription }
    }

    private func save(turnOff: Bool = false) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let scope = store.scope
        do {
            let topics = turnOff ? [] : selected.sorted()
            var body: JSON = ["topics": .array(topics.map(JSON.string))]
            if !topics.isEmpty {
                body["registration"] = try await BudgetPush.shared.register(store)
                if quiet { body["quiet"] = ["start": .int(minutes(start)), "end": .int(minutes(end))] }
            }
            guard store.scope == scope, store.pushEligible else { return }
            let result = try await store.request("/notifications/push", method: "POST", body: body)
            BudgetPush.shared.remember(result, scope: scope)
            dismiss()
        } catch {
            message = error.localizedDescription
            await checkPermission()
        }
    }
}
