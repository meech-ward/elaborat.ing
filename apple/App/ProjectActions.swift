import SwiftUI
import UIKit
import WorkspaceKit

extension Folder {
  func projectActions(title: String) -> UIMenu {
    let saved = workspace.browsing.preferences.favourites.contains(project)
    var actions: [UIMenuElement] = []
    if project.wire != WorkspaceSite.localProject {
      actions.append(
        UIAction(
          title: saved ? "Remove from Favourites" : "Add to Favourites",
          image: UIImage(systemName: saved ? "bookmark.slash" : "bookmark")
        ) { [weak self] _ in
          guard let self, catalog?.projectId == project else { return }
          workspace.browsing.toggleFavourite(project)
          statusChanged()
        }
      )
    }
    if let catalog, let access = catalog.access {
      if access.owner && catalog.canManage == true {
        actions.append(
          UIAction(title: "Rename project", image: UIImage(systemName: "pencil")) { [weak self] _ in
            self?.showPanel(.rename, catalog: catalog)
          }
        )
      }
      if access.online {
        actions.append(
          UIAction(title: "Project access", image: UIImage(systemName: "person.2")) { [weak self] _ in
            self?.showPanel(.access, catalog: catalog)
          }
        )
        actions.append(
          UIAction(title: "Recently Deleted", image: UIImage(systemName: "trash")) { [weak self] _ in
            self?.showPanel(.deleted, catalog: catalog)
          }
        )
      }
      let url = workspace.site.home.appending(path: "projects/" + project.wire)
      if let link = workspace.site.shareable(url) {
        actions.append(
          UIAction(title: "Share project link", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in
            guard let self, self.catalog?.key == catalog.key else { return }
            let share = UIActivityViewController(activityItems: [link], applicationActivities: nil)
            share.popoverPresentationController?.barButtonItem = navigationItem.rightBarButtonItem
            present(share, animated: true)
          }
        )
      }
    }
    actions.append(
      UIAction(title: "Refresh", image: UIImage(systemName: "arrow.clockwise")) { [weak self] _ in
        self?.refresh(force: true)
      }
    )
    return UIMenu(title: title, children: actions)
  }

  func offlineCopy(_ access: Catalog.Access) {
    guard let catalog, catalog.access == access else { return }
    showPanel(.offline, catalog: catalog)
  }

  private func showPanel(_ mode: ProjectPanel.Mode, catalog: Catalog) {
    guard let access = catalog.access, let lifetime = catalog.lifetime, self.catalog?.key == catalog.key else { return }
    let panel = ProjectPanel(
      mode: mode,
      name: catalog.title ?? "Project",
      access: access,
      writable: catalog.canManage == true
    ) {
      [weak self] input in
      guard let self, let current = self.catalog, current.projectId == catalog.projectId, current.lifetime == lifetime
      else {
        throw WorkspaceFailure.unavailable
      }
      let response = try await workspace.request(
        "files",
        [
          "key": current.key.wire, "action": "project", "command": input,
        ],
        as: ProjectPanel.Response.self
      )
      try Task.checkCancellation()
      guard self.catalog?.lifetime == lifetime else { throw WorkspaceFailure.unavailable }
      if let error = response.error { throw WorkspaceFailure.message(error) }
      return response
    }
    let host = UIHostingController(rootView: panel)
    host.modalPresentationStyle = .formSheet
    if mode == .offline || mode == .rename { host.sheetPresentationController?.detents = [.medium(), .large()] }
    projectPanel = host
    panelKey = lifetime
    present(host, animated: true)
  }
}

private struct ProjectPanel: View {
  enum Mode: String {
    case access = "Project access"
    case deleted = "Recently Deleted"
    case rename = "Rename project"
    case offline = "Offline copy"
  }

  struct Response: Decodable {
    struct Member: Decodable {
      let name, role: String
      let invited: Bool
    }
    struct Deletion: Decodable, Identifiable {
      let fileID: UUID
      let version: Int
      let path: String
      enum CodingKeys: String, CodingKey {
        case fileID = "file_id"
        case version, path
      }
      var id: UUID { fileID }
      var cursor: [String: Any] { ["file_id": fileID.wire, "version": version] }
    }
    let members: [Member]?
    let files: [Deletion]?
    let more: Bool?
    let error: String?
    let warning: String?
    let prepared: Bool?
    let bytes, drafts, images: Int?
  }

  let mode: Mode
  let name: String
  let access: Catalog.Access
  let writable: Bool
  let perform: @MainActor ([String: Any]) async throws -> Response

  @Environment(\.dismiss) private var dismiss
  @State private var title = ""
  @State private var email = ""
  @State private var role = "viewer"
  @State private var members: [Response.Member] = []
  @State private var deleted: [Response.Deletion] = []
  @State private var more = false
  @State private var selected: Response.Deletion?
  @State private var destination = ""
  private struct Submission {
    let id = UUID()
    let command: [String: Any]
    let close: Bool
  }
  @State private var submission: Submission?
  @State private var downloaded = false
  @State private var storage: Response?
  @State private var busy = false
  @State private var notice: String?
  @State private var problem: String?

  var body: some View {
    NavigationStack {
      Form {
        Section(name) {
          switch mode {
          case .access: sharing
          case .offline: offline
          case .rename:
            TextField("Project title", text: $title)
            Button("Rename") { run(["kind": "rename", "title": title], close: true) }
              .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || title == name)
          case .deleted: recovery
          }
        }
        if busy { ProgressView() }
        if let notice { Text(notice).foregroundStyle(.secondary) }
        if let problem { Text(problem).foregroundStyle(.red) }
      }
      .disabled(busy)
      .navigationTitle(mode.rawValue)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { dismiss() }
        }
      }
      .task(id: submission?.id) {
        guard let submission else { return }
        defer { self.submission = nil }
        await submit(submission.command, close: submission.close)
      }
      .task {
        title = name
        if mode == .offline { await submit(["kind": "storage"]) }
        if mode == .access || mode == .deleted { await submit(["kind": mode == .access ? "access" : "deleted"]) }
      }
    }
  }

  @ViewBuilder private var sharing: some View {
    ForEach(Array(members.enumerated()), id: \.offset) { _, member in
      LabeledContent(member.name, value: member.invited ? "Invited · " + member.role : member.role.capitalized)
    }
    if access.owner && writable {
      TextField("Email address", text: $email).textInputAutocapitalization(.never).keyboardType(.emailAddress)
      Picker("Permission", selection: $role) {
        ForEach(["viewer", "commenter", "editor"], id: \.self) { Text($0.capitalized) }
      }
      Button("Invite") { run(["kind": "invite", "email": email, "role": role]) }.disabled(!email.contains("@"))
    }
  }

  @ViewBuilder private var offline: some View {
    if let count = access.count { LabeledContent("Files", value: "\(count)") }
    if let bytes = storage?.bytes {
      LabeledContent("Local content", value: Int64(bytes).formatted(.byteCount(style: .file)))
    }
    if let images = storage?.images, images > 0 { LabeledContent("Cached images", value: "\(images)") }
    if let drafts = storage?.drafts, drafts > 0 { LabeledContent("Local drafts", value: "\(drafts)") }
    if access.prepared || downloaded {
      Label("Available on this device", systemImage: "checkmark.icloud")
      Text("Your changes stay on this device and sync when you reconnect.")
    }
    else {
      Text("Download the files and images in this project for offline use.")
      Button("Keep offline") { run(["kind": "offline"]) }.disabled(!access.online || notice != nil)
    }
  }

  @ViewBuilder private var recovery: some View {
    if let selected {
      Text(selected.path)
      Text("Restore the last saved version as a new file in \(name). Existing files won’t be overwritten.")
      TextField("Restore to", text: $destination).autocorrectionDisabled().textInputAutocapitalization(.never)
      Button("Restore") {
        var input = selected.cursor
        input["kind"] = "restore"
        input["destination"] = destination
        run(input)
      }.disabled(destination.isEmpty)
      Button("Cancel", role: .cancel) {
        self.selected = nil
        problem = nil
      }
    }
    else {
      if deleted.isEmpty && !busy && problem == nil { Text("No deleted files") }
      ForEach(deleted) { item in
        Button(item.path) {
          selected = item
          destination = item.path
          problem = nil
          notice = nil
        }.disabled(!writable)
      }
      if more, let last = deleted.last {
        Button("Show earlier files") { run(["kind": "deleted", "before": last.cursor]) }
      }
    }
  }

  private func run(_ command: [String: Any], close: Bool = false) {
    guard submission == nil, !busy else { return }
    submission = Submission(command: command, close: close)
  }

  private func submit(_ command: [String: Any], close: Bool = false) async {
    guard !busy else { return }
    busy = true
    defer { busy = false }
    problem = nil
    notice = nil
    do {
      let result = try await perform(command)
      if let list = result.members { members = list }
      if let list = result.files {
        if command["before"] == nil { deleted = [] }
        deleted += list
        more = result.more == true
      }
      switch command["kind"] as? String {
      case "restore":
        notice = "Restored \(destination) on this device."
        selected = nil
      case "invite":
        email = ""
        notice = "Invitation sent."
      case "storage", "offline":
        storage = result
        if result.prepared == true { downloaded = true }
      default: break
      }
      if let warning = result.warning { notice = warning }
      if close { dismiss() }
    }
    catch { if !Task.isCancelled { problem = error.localizedDescription } }
  }
}
