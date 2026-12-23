import SwiftUI

@main
struct TentApp: App {
    @State private var monitor = TentMonitor()

    var body: some Scene {
        MenuBarExtra {
            TentPanel(monitor: monitor)
        } label: {
            MenuBarLabel(status: monitor.status, condition: monitor.condition)
        }
        .menuBarExtraStyle(.window)
    }
}

/// The icon has a colour and a shape for each condition. The text keeps the menu bar's own colour, which adapts to the wallpaper.
struct MenuBarLabel: View {
    let status: TentStatus?
    let condition: TentMonitor.Condition

    var body: some View {
        HStack {
            Image(nsImage: condition.menuBarIcon)
            if let status { Text("\(status.tempText) \(status.humidityText) \(status.vpdText) kPa") }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Grow tent")
        .accessibilityValue(status.map { "\($0.tempText) Fahrenheit, humidity \($0.humidityText), VPD \($0.vpdText) kilopascals\(condition.spoken)" } ?? "No reading")
    }
}

extension TentMonitor.Condition {
    var symbol: String {
        switch self {
        case .normal: "leaf.fill"
        case .alert: "exclamationmark.triangle.fill"
        case .offline: "wifi.slash"
        }
    }
    /// The menu bar recolours template images, so this is a plain image with its colours built in.
    var menuBarIcon: NSImage {
        let colors: [NSColor] = switch self {
        case .normal: [.systemGreen]
        case .alert: [.white, .systemOrange] // the mark, then the triangle
        case .offline: [.systemGray]
        }
        let style = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular).applying(.init(paletteColors: colors))
        let icon = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?.withSymbolConfiguration(style) ?? NSImage()
        icon.isTemplate = false
        return icon
    }
    var spoken: String {
        switch self {
        case .normal: ""
        case .alert: ", alert"
        case .offline: ", out of date"
        }
    }
}
