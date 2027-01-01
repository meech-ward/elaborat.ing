import SwiftUI
import WorkspaceKit

struct MoveLocation: View {
  let workspace: Workbench
  let key: UUID
  let source: String
  let project: String
  let move: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var path = [String]()

  var body: some View {
    NavigationStack(path: $path) {
      folder("")
        .navigationDestination(for: String.self) { folder($0) }
    }
  }

  private func folder(_ path: String) -> some View {
    let parent = source.split(separator: "/").dropLast().joined(separator: "/")
    return Destinations(workspace: workspace, key: key, source: source, path: path, project: project)
      .navigationTitle(path.components(separatedBy: "/").last(where: { !$0.isEmpty }) ?? project)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if path.isEmpty {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { dismiss() }
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Move here") {
            dismiss()
            move(path)
          }
          .disabled(path == parent)
        }
      }
  }
}

private struct Destinations: View {
  let workspace: Workbench
  let key: UUID
  let source: String
  let path: String
  let project: String
  @State private var folders = [String]()
  @State private var error: String?
  @State private var loading = true

  var body: some View {
    List {
      Section {
        LabeledContent("Project", value: project)
        LabeledContent("Move", value: source)
      }
      Section("Destination") {
        ForEach(folders, id: \.self) { child in
          NavigationLink(value: child) {
            Label(child.components(separatedBy: "/").last ?? child, systemImage: "folder")
          }
        }
        if loading {
          ProgressView()
        }
        else if let error {
          Text(error).foregroundStyle(.secondary)
        }
        else if folders.isEmpty {
          Text("No subfolders").foregroundStyle(.secondary)
        }
      }
    }
    .task { await load() }
  }

  // Browse returns folders first. Stop as soon as any regular file appears.
  private func load() async {
    loading = true
    error = nil
    defer { loading = false }
    do {
      var offset = 0
      var next = [String]()
      repeat {
        let page = try await workspace.request(
          "files",
          ["action": "browse", "key": key.wire, "folder": path, "query": "", "offset": offset],
          as: FileListing.Page.self
        )
        let children = page.rows.prefix { $0.kind == "folder" }
        next += children.map(\.path).filter { $0 != source }
        folders = next
        offset += page.rows.count
        if children.count < page.rows.count || page.rows.isEmpty || offset >= page.total { break }
      } while !Task.isCancelled
    }
    catch {
      guard !Task.isCancelled else { return }
      self.error = error.localizedDescription
    }
  }
}
