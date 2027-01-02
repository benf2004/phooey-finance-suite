import XCTest
import LocalAuthentication
@testable import PhooeyBudget

final class AppLockTests: XCTestCase {
    @MainActor func testOnlyVerifiedChangesPersistAndCancellationStaysLocked() async {
        let name = UUID().uuidString
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        var results = [false, true, false, true, false, true]
        let evaluate: AppLock.Evaluate = { _, _ in
            guard results.removeFirst() else { throw LAError(.userCancel) }
            return true
        }
        let lock = AppLock(defaults: defaults, evaluate: evaluate)
        XCTAssertFalse(lock.enabled)
        lock.authenticate(setting: true)
        while lock.busy { await Task.yield() }
        XCTAssertFalse(lock.enabled)
        lock.authenticate(setting: true)
        while lock.busy { await Task.yield() }
        XCTAssertTrue(lock.enabled)
        XCTAssertFalse(lock.locked)
        let restored = AppLock(defaults: defaults, evaluate: evaluate)
        XCTAssertTrue(restored.locked)
        restored.activate()
        while restored.busy { await Task.yield() }
        restored.activate()
        XCTAssertFalse(restored.busy)
        XCTAssertTrue(restored.locked)
        restored.authenticate()
        while restored.busy { await Task.yield() }
        XCTAssertFalse(restored.locked)
        restored.authenticate(setting: false)
        while restored.busy { await Task.yield() }
        XCTAssertTrue(restored.enabled)
        restored.authenticate(setting: false)
        while restored.busy { await Task.yield() }
        XCTAssertFalse(AppLock(defaults: defaults).locked)
    }

    @MainActor func testBackgroundInvalidatesPendingUnlock() async {
        let name = UUID().uuidString
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        var pending: CheckedContinuation<Bool, Never>?
        let lock = AppLock(defaults: defaults) { _, _ in
            await withCheckedContinuation { pending = $0 }
        }
        lock.authenticate(setting: true)
        while pending == nil { await Task.yield() }
        pending?.resume(returning: true)
        pending = nil
        while lock.busy { await Task.yield() }
        lock.background()
        lock.activate()
        while pending == nil { await Task.yield() }
        lock.background()
        pending?.resume(returning: true)
        await Task.yield()
        XCTAssertTrue(lock.locked)
        XCTAssertFalse(lock.busy)
    }
}
