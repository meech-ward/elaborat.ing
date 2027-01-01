import SwiftUI
import UIKit

struct BlockOptions: Decodable {
  struct Item: Decodable {
    let name: String
    let description: String?
    let files: [String]?
  }

  let scope: UUID
  let request: UUID
  let count: Int
  let position: Int
  let labels: [Int: String]?
  let items: [Item]

  func title(at index: Int) -> String {
    if index == 0 { return "Document start" }
    if let label = labels?[index], !label.isEmpty, label.utf16.count <= 100 {
      return "After “\(label)”"
    }
    return "After block \(index)"
  }

  var valid: Bool {
    (1...1_000_000).contains(count) && (0..<count).contains(position)
      && !items.isEmpty && items.allSatisfy { !$0.name.isEmpty }
  }

  @MainActor
  func sheet(largeText: Bool, reply: @escaping ([String: Int]?) -> Void) -> UIViewController {
    let picker = BlockPicker(options: self, reply: reply, position: position)
    let controller = UIHostingController(rootView: picker)
    controller.modalPresentationStyle = .formSheet
    if let sheet = controller.sheetPresentationController {
      sheet.detents = largeText ? [.large()] : [.medium(), .large()]
      sheet.prefersGrabberVisible = true
    }
    return controller
  }
}

private struct BlockPicker: View {
  let options: BlockOptions
  let reply: ([String: Int]?) -> Void
  @State var position: Int
  @State private var item = 0
  @State private var file: Int?
  @State private var confirmed = false
  @Environment(\.dismiss) private var dismiss

  private var selected: BlockOptions.Item { options.items[item] }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          BlockChoice(title: "Block type", values: options.items.map(\.name), selected: item) { index in
            if index != item { file = nil }
            item = index
          }
          Picker("Position", selection: $position) {
            ForEach(0..<options.count, id: \.self) { index in
              Text(verbatim: options.title(at: index)).tag(index)
            }
          }
        } footer: {
          if let description = selected.description { Text(description) }
        }

        if let files = selected.files {
          Section {
            if files.isEmpty {
              Text("No matching files in this project.").foregroundStyle(.secondary)
            }
            else {
              BlockChoice(title: "Resource file", values: files, selected: file) { file = $0 }
            }
          }
        }
      }
      .pickerStyle(.navigationLink)
      .navigationTitle("Insert block")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Insert") {
            confirmed = true
            dismiss()
          }
          .disabled(selected.files != nil && file == nil)
        }
      }
    }
    .onDisappear {
      // A swipe or a dismissed workspace cancels the request. Keep this on
      // the stack so navigating to a list of positions never ends the sheet.
      var choice = ["item": item, "position": position]
      if selected.files != nil { choice["file"] = file }
      reply(confirmed ? choice : nil)
    }
  }
}

/// A project can supply dozens of component types or hundreds of files.
/// Filtering changes the visible rows only. The reply uses the original index.
private struct BlockChoice: View {
  let title: String
  let values: [String]
  let selected: Int?
  let choose: (Int) -> Void

  @Environment(\.dynamicTypeSize) private var textSize

  private var value: String { selected.map { values[$0] } ?? "Choose a file" }

  var body: some View {
    NavigationLink {
      Choices(title: title, values: values, selected: selected, choose: choose)
    } label: {
      if textSize.isAccessibilitySize {
        VStack(alignment: .leading) {
          Text(title)
          Text(value).foregroundStyle(.secondary)
        }
      }
      else {
        LabeledContent(title, value: value)
      }
    }
    .accessibilityLabel(title)
    .accessibilityValue(value)
  }

  private struct Choices: View {
    let title: String
    let values: [String]
    let selected: Int?
    let choose: (Int) -> Void
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
      Group {
        if values.count > 10 {
          rows.searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
        }
        else {
          rows
        }
      }
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
    }

    private var rows: some View {
      let matches = values.indices.filter { query.isEmpty || values[$0].localizedStandardContains(query) }
      return List {
        if matches.isEmpty { Text("No matches").foregroundStyle(.secondary) }
        ForEach(matches, id: \.self) { index in
          Button {
            choose(index)
            dismiss()
          } label: {
            HStack {
              Text(values[index]).foregroundStyle(Color.primary)
              Spacer()
              if selected == index { Image(systemName: "checkmark").accessibilityHidden(true) }
            }
            .contentShape(Rectangle())
          }
          .accessibilityAddTraits(selected == index ? .isSelected : [])
        }
      }
    }
  }
}
