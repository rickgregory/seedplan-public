import AppKit
import Observation
import os

/// Reads the tent every minute.
@MainActor @Observable
final class TentMonitor {
    static let defaultServer = "http://localhost:8787/"

    enum Condition { case normal, alert, offline }

    private(set) var status: TentStatus?
    private(set) var problem: String?
    private(set) var condition = Condition.offline
    var server = UserDefaults.standard.string(forKey: "server") ?? TentMonitor.defaultServer {
        didSet { UserDefaults.standard.set(server, forKey: "server") }
    }

    /// Kept in the Keychain, never in the preferences file.
    private(set) var token = Keychain.token

    @ObservationIgnored private let log = Logger(subsystem: "net.seedplan.tent", category: "monitor")
    @ObservationIgnored private var refreshing = false
    @ObservationIgnored private var napBlocker: (any NSObjectProtocol)?

    var serverURL: URL? {
        guard var parts = URLComponents(string: server.trimmingCharacters(in: .whitespaces)),
              ["http", "https"].contains(parts.scheme), parts.host?.isEmpty == false else { return nil }
        parts.fragment = nil
        parts.query = nil
        return parts.url
    }
    var tentPage: URL? { serverURL.flatMap { URL(string: $0.absoluteString + "#tent") } }

    init() {
        // Without this, App Nap stretches the one-minute timer. The Mac can still sleep.
        napBlocker = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Keeping the tent readings current")
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(5)) // give the network a moment
                await self?.refresh()
            }
        }
        Task { [weak self] in
            while let self {
                await self.refresh()
                try? await Task.sleep(for: .seconds(60))
            }
        }
    }

    func setToken(_ new: String) throws {
        let new = new.trimmingCharacters(in: .whitespacesAndNewlines)
        try Keychain.save(new.isEmpty ? nil : new)
        token = new.isEmpty ? nil : new
    }

    func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        if let serverURL {
            do {
                let fresh = try await TentAPI.fetch(from: serverURL, token: token)
                status = fresh
                problem = fresh.enabled ? nil : "The grow tent is turned off in Seedplan's settings."
            } catch {
                // Keep the last reading; it counts as out of date once it's too old.
                problem = "Can't read the tent: \(error.localizedDescription)"
                log.error("fetch failed: \(error.localizedDescription, privacy: .public)")
            }
        } else {
            problem = "Enter Seedplan's address, starting with http://"
        }
        let before = condition
        if let status, status.enabled, !status.isStale(at: .now) { condition = status.alerts.isEmpty ? .normal : .alert }
        else { condition = .offline }
        if condition != before { log.notice("now \(String(describing: self.condition), privacy: .public)") }
    }
}
