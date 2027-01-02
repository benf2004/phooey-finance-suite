import LocalAuthentication
import SwiftUI

@MainActor @Observable final class AppLock {
    typealias Evaluate = @MainActor (LAContext, String) async throws -> Bool
    private let evaluate: Evaluate
    private let defaults: UserDefaults
    private let key = "budgetAppLockEnabled"
    private(set) var enabled: Bool
    private(set) var locked: Bool
    private(set) var message: String?
    private var context: LAContext?
    private var promptOnActivation: Bool
    var busy: Bool { context != nil }

    init(defaults: UserDefaults = .standard, evaluate: @escaping Evaluate = { context, reason in
        try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
    }) {
        self.evaluate = evaluate
        self.defaults = defaults
        let enabled = defaults.bool(forKey: key)
        self.enabled = enabled
        locked = enabled
        promptOnActivation = enabled
    }

    var method: (name: String, icon: String) {
        let probe = LAContext()
        _ = probe.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch probe.biometryType {
        case .faceID: return ("Face ID", "faceid")
        case .touchID: return ("Touch ID", "touchid")
        default: return ("Device Passcode", "lock")
        }
    }

    func background() {
        context?.invalidate()
        context = nil
        locked = enabled
        promptOnActivation = enabled
        message = nil
    }

    func activate() {
        guard promptOnActivation else { return }
        promptOnActivation = false
        authenticate()
    }

    func authenticate(setting: Bool? = nil) {
        guard !busy, locked == (setting == nil) else { return }
        message = nil
        let attempt = LAContext()
        context = attempt
        let reason = setting.map { $0 ? "Turn on App Lock for Budget." : "Turn off App Lock for Budget." }
            ?? "Unlock Budget to view your household."
        Task {
            guard context === attempt else { return }
            do {
                let success = try await evaluate(attempt, reason)
                guard context === attempt else { return }
                context = nil
                guard success else { return }
                if let setting {
                    defaults.set(setting, forKey: key)
                    enabled = setting
                }
                locked = false
            } catch {
                // A result from before backgrounding must never unlock a new session.
                guard context === attempt else { return }
                context = nil
                switch (error as? LAError)?.code {
                case .userCancel, .appCancel, .systemCancel: break
                case .passcodeNotSet: message = "Set a device passcode in Settings, then try again."
                default: message = "Couldn’t verify your identity. Please try again."
                }
            }
        }
    }
}

struct AppLockPreference: View {
    @Environment(AppLock.self) private var lock

    var body: some View {
        let method = lock.method
        Section {
            Toggle(isOn: Binding(get: { lock.enabled }, set: { lock.authenticate(setting: $0) })) {
                Label("Require \(method.name)", systemImage: method.icon)
            }
            .disabled(lock.busy)
            .accessibilityIdentifier("privacy.appLock")
        } header: {
            Text("Privacy")
        } footer: {
            VStack(alignment: .leading, spacing: 5) {
                Text("Lock Budget whenever you leave the app on this device. You can use your device passcode to unlock it. Widgets and notification previews are separate.")
                if let message = lock.message, !lock.locked {
                    Text(message).foregroundStyle(Color.budgetNegative)
                }
            }
        }
    }
}

private struct LockedBudget: View {
    let lock: AppLock

    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "lock.fill").font(.largeTitle).foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text("Budget Locked").font(.title2.bold())
            if let message = lock.message {
                Text(message).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            Button { lock.authenticate() } label: {
                BudgetActionLabel(title: "Unlock Budget", systemImage: lock.method.icon)
            }
            .buttonStyle(.borderedProminent).controlSize(.large)
            .tint(Color.budgetAction).disabled(lock.busy)
        }
        .padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.budgetCanvas.ignoresSafeArea())
    }
}

// A root SwiftUI overlay sits below sheets. Cover the whole scene instead so
// presented editors can keep their drafts without exposing them while locked.
struct LockShield: UIViewRepresentable {
    let lock: AppLock
    let covered: Bool

    func makeUIView(context: Context) -> Anchor { Anchor() }

    func updateUIView(_ view: Anchor, context: Context) {
        view.update(covered ? lock : nil)
    }

    final class Anchor: UIView {
        private var pending: AppLock?
        private var shield: UIWindow?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            update(pending)
        }

        func update(_ lock: AppLock?) {
            pending = lock
            guard let window, let scene = window.windowScene else { return }
            if let lock, shield == nil {
                let cover = UIWindow(windowScene: scene)
                cover.windowLevel = .alert + 1
                cover.backgroundColor = .systemBackground
                cover.rootViewController = UIHostingController(rootView: LockedBudget(lock: lock))
                shield = cover
                window.endEditing(true)
                window.accessibilityElementsHidden = true
                cover.makeKeyAndVisible()
                window.isUserInteractionEnabled = false
            } else if lock == nil, let shield {
                window.isUserInteractionEnabled = true
                window.accessibilityElementsHidden = false
                shield.isHidden = true
                self.shield = nil
                window.makeKey()
            }
        }
    }
}
