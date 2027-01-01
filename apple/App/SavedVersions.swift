import SwiftUI
import UIKit

/// Navigation only. The editor compares the selected revision and checks
/// permissions and the current head again before an explicit restore.
struct SavedVersions: View {
  private struct Entry: Decodable, Identifiable {
    enum CodingKeys: String, CodingKey {
      case fileID = "fileId"
      case number, path, author, deleted, timestamp
    }
    let fileID: UUID
    let number: Int
    let path, author: String
    let deleted: Bool
    let timestamp: TimeInterval
    var id: Int { number }
  }

  private struct Page: Decodable {
    let error: String?
    let versions: [Entry]?
    let before: String?
  }

  let workspace: Workbench
  let document: DocumentState
  let catalog: Catalog
  @Environment(\.dismiss) private var dismiss
  @State private var entries: [Entry] = []
  @State private var before: String?
  @State private var request: UUID? = UUID()
  @State private var problem: String?

  func controller() -> UIViewController {
    let host = UIHostingController(rootView: self)
    host.modalPresentationStyle = .formSheet
    host.sheetPresentationController?.prefersGrabberVisible = true
    return host
  }

  var body: some View {
    NavigationStack {
      List {
        Section {
          ForEach(entries) { entry in
            Button {
              compare(entry)
            } label: {
              VStack(alignment: .leading, spacing: 4) {
                Text(entry.deleted ? "Deleted · Version \(entry.number)" : "Version \(entry.number)").font(.headline)
                Text(verbatim: entry.author)
                Text(
                  Date(timeIntervalSince1970: entry.timestamp),
                  format: .dateTime.day().month().year().hour().minute()
                )
                .font(.subheadline).foregroundStyle(.secondary)
                if entry.path != document.path { Text(verbatim: entry.path).font(.caption) }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(Rectangle())
            }.buttonStyle(.plain)
          }
          if request != nil {
            ProgressView("Loading versions…")
          }
          else if let problem {
            Text(problem)
            Button("Try again") { request = UUID() }
          }
          else if entries.isEmpty {
            Text("Save and sync this file to start its version history.")
          }
          else if before != nil {
            Button("Show earlier versions") { request = UUID() }
          }
        } header: {
          Text(verbatim: document.title)
        } footer: {
          if !entries.isEmpty { Text("Select a version to compare it with the preceding save.") }
        }
      }
      .navigationTitle("Version history")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
      .task(id: request) {
        if let request { await load(request) }
      }
    }
  }

  private var current: Bool {
    workspace.state?.scope == document.scope && workspace.state?.path == document.path
      && workspace.catalog?.access != nil && workspace.catalog?.projectId == catalog.projectId
      && workspace.catalog?.lifetime == catalog.lifetime
  }

  private func load(_ id: UUID) async {
    defer { if request == id { request = nil } }
    problem = nil
    do {
      guard current, let active = workspace.catalog else { throw WorkspaceFailure.unavailable }
      var command = ["kind": "versions", "path": document.path]
      command["before"] = before
      let page = try await workspace.request(
        "files",
        [
          "action": "project", "key": active.key.wire, "command": command,
        ],
        as: Page.self
      )
      try Task.checkCancellation()
      guard request == id, current else { throw WorkspaceFailure.unavailable }
      if let error = page.error { throw WorkspaceFailure.message(error) }
      guard let saves = page.versions else { throw WorkspaceFailure.unavailable }
      let file = entries.first?.fileID ?? saves.first?.fileID
      guard saves.allSatisfy({ $0.fileID == file && $0.number > 0 }) else { throw WorkspaceFailure.unavailable }
      var seen = Set(entries.map(\.id))
      entries += saves.filter { seen.insert($0.id).inserted }
      before = page.before != before ? page.before : nil
    }
    catch { if !Task.isCancelled { problem = error.localizedDescription } }
  }

  private func compare(_ entry: Entry) {
    guard current else {
      problem = WorkspaceFailure.unavailable.localizedDescription
      return
    }
    workspace.run(
      "editor",
      [
        "scope": document.scope.wire, "id": "versions", "fileId": entry.fileID.wire, "version": entry.number,
      ]
    )
    dismiss()
  }
}
