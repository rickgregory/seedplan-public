import Charts
import ServiceManagement
import SwiftUI

/// What opens when you click the menu bar item.
struct TentPanel: View {
    let monitor: TentMonitor
    @State private var showSettings = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let status = monitor.status {
                header(status)
                HStack(alignment: .firstTextBaseline) {
                    Reading(value: status.tempText + "F", label: "Temperature")
                    Spacer()
                    Reading(value: status.humidityText, label: "Humidity")
                    Spacer()
                    Reading(value: status.vpdText + " kPa", label: "VPD")
                }
                .opacity(monitor.condition == .offline ? 0.5 : 1)
                VpdChart(status: status)
            } else if monitor.problem == nil {
                ProgressView("Reading the tent…").controlSize(.small).frame(maxWidth: .infinity)
            }
            if let problem = monitor.problem {
                Text(problem).font(.callout).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            if showSettings { SettingsFields(monitor: monitor) }
            HStack {
                Button("Open Seedplan") { if let page = monitor.tentPage { NSWorkspace.shared.open(page) } }
                Spacer()
                Button(showSettings ? "Hide settings" : "Settings") { showSettings.toggle() }
                Button("Quit") { NSApp.terminate(nil) }
            }
        }
        .padding(16)
        .frame(width: 340)
    }

    private func header(_ status: TentStatus) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(status.name).font(.headline)
                Spacer()
                if let at = status.now?.readAt {
                    Text("\(monitor.condition == .offline ? "Last reading" : "Read at") \(at, format: .dateTime.hour().minute())")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            }
            ForEach(status.alerts, id: \.label) { alert in
                Label(alert.label, systemImage: TentMonitor.Condition.alert.symbol).symbolRenderingMode(.multicolor)
            }
        }
    }
}

struct Reading: View {
    let value: String
    let label: String

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(value).font(.title2.weight(.semibold)).monospacedDigit()
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// VPD over the last 24 hours against the target range.
struct VpdChart: View {
    private struct Point: Identifiable {
        let id: Int, time: Date, vpd: Double
        /// Points either side of a gap in the data belong to different runs, so the line breaks there.
        let run: Int
    }

    private let points: [Point]
    private let low: Double, high: Double, end: Date
    @State private var hovered: Date?

    init(status: TentStatus) {
        var made: [Point] = [], run = 0, last: Double?
        for sample in status.history {
            guard let vpd = sample.vpdKpa else { continue }
            if let last, sample.t - last > 16 * 60_000 { run += 1 }
            last = sample.t
            made.append(Point(id: made.count, time: Date(timeIntervalSince1970: sample.t / 1000), vpd: vpd, run: run))
        }
        points = made
        low = status.thresholds.minVpd
        high = status.thresholds.maxVpd
        end = .now
    }

    private var picked: Point? {
        hovered.flatMap { at in points.min { abs($0.time.timeIntervalSince(at)) < abs($1.time.timeIntervalSince(at)) } }
    }

    var body: some View {
        let start = end.addingTimeInterval(-24 * 3600)
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("VPD, last 24 hours (kPa)")
                Spacer()
                if let picked { Text("\(picked.time, format: .dateTime.hour().minute())  \(picked.vpd, specifier: "%.2f")").monospacedDigit() }
            }
            .font(.caption).foregroundStyle(.secondary)
            if points.isEmpty {
                Text("No readings in the last 24 hours.").font(.callout).foregroundStyle(.secondary)
            } else {
                Chart {
                    RectangleMark(xStart: .value("Start", start), xEnd: .value("End", end), yStart: .value("Lowest", low), yEnd: .value("Highest", high))
                        .foregroundStyle(.primary.opacity(0.07))
                        .annotation(position: .overlay, alignment: .topLeading) {
                            Text("Target \(low.formatted())–\(high.formatted())").font(.caption2).foregroundStyle(.secondary).padding(3)
                        }
                        .accessibilityHidden(true)
                    ForEach(points) { p in
                        LineMark(x: .value("Time", p.time), y: .value("VPD", p.vpd), series: .value("Run", p.run))
                            .foregroundStyle(.green)
                            .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    }
                    if let picked {
                        RuleMark(x: .value("Time", picked.time)).foregroundStyle(.secondary).lineStyle(StrokeStyle(lineWidth: 1))
                        PointMark(x: .value("Time", picked.time), y: .value("VPD", picked.vpd)).foregroundStyle(.green).symbolSize(60)
                    }
                }
                .chartXScale(domain: start...end)
                .chartYScale(domain: 0...(max(high, points.map(\.vpd).max() ?? high) * 1.08))
                .chartXAxis { AxisMarks(values: .stride(by: .hour, count: 6)) { _ in AxisGridLine(); AxisValueLabel(format: .dateTime.hour()) } }
                .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) }
                .chartOverlay { proxy in
                    GeometryReader { geo in
                        Rectangle().fill(.clear).contentShape(Rectangle()).onContinuousHover { phase in
                            if case .active(let spot) = phase, let plot = proxy.plotFrame {
                                hovered = proxy.value(atX: spot.x - geo[plot].minX)
                            } else { hovered = nil }
                        }
                    }
                }
                .frame(height: 130)
            }
        }
    }
}

struct SettingsFields: View {
    let monitor: TentMonitor
    @State private var server = ""
    @State private var token = ""
    @State private var tokenProblem: String?
    @State private var openAtLogin = SMAppService.mainApp.status == .enabled
    @State private var loginProblem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Toggle("Open at login", isOn: Binding(get: { openAtLogin }, set: setOpenAtLogin))
            if let loginProblem { Text(loginProblem).font(.callout).foregroundStyle(.secondary) }
            VStack(alignment: .leading, spacing: 4) {
                Text("Seedplan address")
                HStack {
                    TextField("Seedplan address", text: $server).labelsHidden().onSubmit(save)
                    Button("Save", action: save).disabled(server == monitor.server)
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("Access token")
                HStack {
                    SecureField("Access token", text: $token).labelsHidden().onSubmit(saveToken)
                    Button("Save", action: saveToken).disabled(token == (monitor.token ?? ""))
                }
                Text(tokenProblem ?? "Only needed if Seedplan has a login.").font(.callout).foregroundStyle(.secondary)
            }
        }
        .onAppear {
            server = monitor.server
            token = monitor.token ?? ""
        }
    }

    private func save() {
        monitor.server = server
        Task { await monitor.refresh() }
    }

    private func saveToken() {
        do {
            try monitor.setToken(token)
            token = monitor.token ?? ""
            tokenProblem = nil
        } catch { tokenProblem = "Couldn't save it: \(error.localizedDescription)" }
        Task { await monitor.refresh() }
    }

    private func setOpenAtLogin(_ on: Bool) {
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            loginProblem = nil
        } catch { loginProblem = error.localizedDescription }
        openAtLogin = SMAppService.mainApp.status == .enabled
    }
}
