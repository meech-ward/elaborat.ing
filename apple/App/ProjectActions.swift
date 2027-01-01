import SwiftUI
import UIKit
import WorkspaceKit

extension Folder {
  func projectActions(title: String) -> UIMenu {
    let saved = workspace.browsing.preferences.favourites.contains(project)
    var actions: [UIMenuElement] = []
    if project.wire != WorkspaceSite.localProject, let identity = workspace.browsing.identity,
      let lifetime = catalog?.lifetime
    {
      actions.append(
        UIAction(
          title: saved ? "Remove from Favourites" : "Add to Favourites",
          image: UIImage(systemName: saved ? "bookmark.slash" : "bookmark")
        ) { [weak self] _ in
          guard let self, catalog?.projectId == project, catalog?.lifetime == lifetime else { return }
          workspace.browsing.setFavourite(project, saved: !saved, identity: identity)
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
      let userId: UUID?
      let invitedAt: String?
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
  private enum Command {
    case access, storage, offline
    case rename(String)
    case invite(String, role: String)
    case changeRole(UUID, invitedAt: String, from: String, to: String)
    case deleted(before: Response.Deletion?)
    case restore(Response.Deletion, to: String)

    var payload: [String: Any] {
      switch self {
      case .access: return ["kind": "access"]
      case .storage: return ["kind": "storage"]
      case .offline: return ["kind": "offline"]
      case .rename(let title): return ["kind": "rename", "title": title]
      case .invite(let email, let role): return ["kind": "invite", "email": email, "role": role]
      case .changeRole(let id, let stamp, let previous, let role):
        return ["kind": "change-role", "userId": id.wire, "invitedAt": stamp, "previous": previous, "role": role]
      case .deleted(let before):
        var input: [String: Any] = ["kind": "deleted"]
        input["before"] = before?.cursor
        return input
      case .restore(let item, let destination):
        var input = item.cursor
        input["kind"] = "restore"
        input["destination"] = destination
        return input
      }
    }
  }

  private struct PermissionChange: Identifiable {
    let id = UUID()
    let title: String
    let command: Command
    var grantsEditor: Bool {
      switch command {
      case .changeRole(_, _, _, let role), .invite(_, let role): role == "editor"
      default: false
      }
    }
  }
  @State private var confirmation: PermissionChange?
  private struct Submission {
    let id = UUID()
    let command: Command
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
            Button("Rename") { run(.rename(title)) }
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
        await submit(submission.command)
      }
      .task {
        title = name
        if mode == .offline { await submit(.storage) }
        if mode == .access { await submit(.access) }
        if mode == .deleted { await submit(.deleted(before: nil)) }
      }
      .alert(item: $confirmation) { change in
        Alert(
          title: Text(change.title),
          message: change.grantsEditor
            ? Text("Editors can change and delete files, and their agents can too.") : nil,
          primaryButton: .default(Text("Confirm")) { run(change.command) },
          secondaryButton: .cancel()
        )
      }
    }
  }

  @ViewBuilder private var sharing: some View {
    let roles = ["viewer", "commenter", "editor"]
    let rows = members.enumerated().map { index, member in
      (id: member.userId?.wire ?? "legacy-\(index)", member: member)
    }
    ForEach(rows, id: \.id) { row in
      let member = row.member
      let label = member.invited ? "Invited · " + member.role : member.role.capitalized
      if access.owner && writable, let id = member.userId, let stamp = member.invitedAt, roles.contains(member.role) {
        Menu {
          ForEach(roles.filter { $0 != member.role }, id: \.self) { next in
            Button(next.capitalized) {
              confirmation = PermissionChange(
                title: "Change role for \(member.name) from \(member.role) to \(next)?",
                command: .changeRole(id, invitedAt: stamp, from: member.role, to: next)
              )
            }
          }
        } label: {
          LabeledContent(member.name) {
            HStack {
              Text(label)
              Image(systemName: "chevron.up.chevron.down").font(.caption)
            }
          }
          .contentShape(Rectangle())
        }
        .accessibilityLabel("Change role for \(member.name)")
        .accessibilityValue(label)
      }
      else {
        LabeledContent(member.name, value: label)
      }
    }
    if members.isEmpty && !busy {
      Button("Check access") { run(.access) }
    }
    else if access.owner && writable && !members.isEmpty {
      TextField("Email address", text: $email).textInputAutocapitalization(.never).keyboardType(.emailAddress)
      Picker("Permission", selection: $role) {
        ForEach(roles, id: \.self) { Text($0.capitalized) }
      }
      Button("Invite") {
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let command = Command.invite(address, role: role)
        if role == "editor" {
          confirmation = PermissionChange(title: "Invite \(address) as an editor?", command: command)
        }
        else {
          run(command)
        }
      }.disabled(!email.contains("@") || members.isEmpty)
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
      Button("Keep offline") { run(.offline) }.disabled(!access.online || notice != nil)
    }
  }

  @ViewBuilder private var recovery: some View {
    if let selected {
      Text(selected.path)
      Text("Restore the last saved version as a new file in \(name). Existing files won’t be overwritten.")
      TextField("Restore to", text: $destination).autocorrectionDisabled().textInputAutocapitalization(.never)
      Button("Restore") {
        run(.restore(selected, to: destination))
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
        Button("Show earlier files") { run(.deleted(before: last)) }
      }
    }
  }

  private func run(_ command: Command) {
    guard submission == nil, !busy else { return }
    submission = Submission(command: command)
  }

  private func submit(_ command: Command) async {
    guard !busy else { return }
    busy = true
    defer { busy = false }
    problem = nil
    notice = nil
    do {
      let result = try await perform(command.payload)
      if mode == .access { members = result.members ?? [] }
      if let error = result.error {
        problem = error
        return
      }
      if let list = result.files {
        if case .deleted(nil) = command { deleted = [] }
        deleted += list
        more = result.more == true
      }
      switch command {
      case .restore(_, let path):
        notice = "Restored \(path) on this device."
        selected = nil
      case .invite(let address, _):
        email = ""
        notice = "Invited \(address)."
      case .changeRole:
        notice = "Role changed."
      case .rename: dismiss()
      case .storage, .offline:
        storage = result
        if result.prepared == true { downloaded = true }
      case .deleted, .access: break
      }
      if let warning = result.warning { notice = warning }
    }
    catch {
      guard !Task.isCancelled else { return }
      if mode == .access { members = [] }
      switch command {
      case .invite, .changeRole:
        problem = "We couldn’t confirm the change. Check current access before making another change."
      default: problem = error.localizedDescription
      }
    }
  }
}
