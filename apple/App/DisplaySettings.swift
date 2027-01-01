import SwiftUI
import UIKit

/// The workbench supplies the palettes and current values. This sheet owns only
/// the pending selections. There is no second preferences store in the app.
struct DisplayState: Decodable, Equatable {
  struct Theme: Decodable, Identifiable, Equatable {
    let id: String
    let label: String
  }

  struct Reading: Decodable, Equatable {
    var width: String
    var textSize: String
    var wideMedia: Bool
    var wideTables: Bool
  }

  let themes: [Theme]
  var mode: String
  var theme: String
  var reading: Reading

  func sheet(workspace: Workbench) -> UIViewController {
    let controller = UIHostingController(rootView: DisplaySettings(value: self, workspace: workspace))
    controller.modalPresentationStyle = .formSheet
    return controller
  }

  var input: [String: Any] {
    [
      "mode": mode, "theme": theme,
      "reading": [
        "width": reading.width, "textSize": reading.textSize,
        "wideMedia": reading.wideMedia, "wideTables": reading.wideTables,
      ] as [String: Any],
    ]
  }
}

private struct DisplaySettings: View {
  @State var value: DisplayState
  let workspace: Workbench
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Form {
        Section("Appearance") {
          Picker("Mode", selection: $value.mode) {
            Text("System").tag("system")
            Text("Light").tag("light")
            Text("Dark").tag("dark")
          }.pickerStyle(.segmented)
          Picker("Palette", selection: $value.theme) {
            ForEach(value.themes) { theme in
              Text(theme.label).tag(theme.id)
            }
          }
        }
        Section {
          Picker("Text size", selection: $value.reading.textSize) {
            Text("Default").tag("default")
            Text("Large").tag("large")
            Text("Larger").tag("larger")
          }
          Picker("Page width", selection: $value.reading.width) {
            Text("Standard").tag("standard")
            Text("Wide").tag("wide")
            Text("Full width").tag("full")
          }
          Toggle("Wide images and diagrams", isOn: $value.reading.wideMedia)
          Toggle("Wide tables", isOn: $value.reading.wideTables)
        } header: {
          Text("Reading")
        } footer: {
          Text("These settings apply on this device. Your files stay unchanged.")
        }
      }
      .onChange(of: value) { next in workspace.run("display", next.input) }
      .navigationTitle("Display & Reading")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { dismiss() }
        }
      }
    }
  }
}
