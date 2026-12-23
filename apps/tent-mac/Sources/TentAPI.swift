import Foundation

/// The parts of Seedplan's `GET /api/tent` this app uses.
struct TentStatus: Decodable, Sendable {
    struct Now: Decodable, Sendable {
        let at: Double
        let stale: Bool
        let tempF: Double?
        let humidity: Double?
        let vpdKpa: Double?
        /// When the sensor took the reading (not when we fetched it).
        var readAt: Date { Date(timeIntervalSince1970: at / 1000) }
    }
    struct Thresholds: Decodable, Sendable {
        let staleMinutes: Double
        let minVpd: Double
        let maxVpd: Double
    }
    struct Alert: Decodable, Sendable { let label: String }
    struct Sample: Decodable, Sendable {
        let t: Double
        let vpdKpa: Double?
    }

    let enabled: Bool
    let name: String
    let thresholds: Thresholds
    let now: Now?
    let alerts: [Alert]
    let history: [Sample]

    var tempText: String { now?.tempF.map { "\(Int($0.rounded()))°" } ?? "–" }
    var humidityText: String { now?.humidity.map { "\(Int($0.rounded()))%" } ?? "–" }
    var vpdText: String { now?.vpdKpa.map { String(format: "%.2f", $0) } ?? "–" }

    /// Whether the reading is too old to trust, including when later fetches have failed.
    func isStale(at date: Date) -> Bool {
        guard let now else { return true }
        return now.stale || date > now.readAt.addingTimeInterval(thresholds.staleMinutes * 60)
    }
}

enum TentAPI {
    struct Failure: LocalizedError { let errorDescription: String? }

    static func fetch(from server: URL, token: String?) async throws -> TentStatus {
        var request = URLRequest(url: server.appending(path: "api/tent"), timeoutInterval: 15)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await URLSession.shared.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 {
            throw Failure(errorDescription: token == nil
                ? "Seedplan needs an access token. Create one in its Settings, under Login, and enter it here."
                : "Seedplan didn't accept the access token. Create a new one in its Settings, under Login.")
        }
        guard code == 200 else { throw Failure(errorDescription: "Seedplan answered with HTTP \(code).") }
        do { return try JSONDecoder().decode(TentStatus.self, from: data) }
        catch { throw Failure(errorDescription: "That address didn't return Seedplan tent readings.") }
    }
}
