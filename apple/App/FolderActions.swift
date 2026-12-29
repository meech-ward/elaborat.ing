import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WorkspaceKit

private struct FileTarget {
  let key: UUID
  let path: String
  let isFolder: Bool
  var name: String { path.components(separatedBy: "/").last ?? path }
  var input: [String: Any] { ["path": path, "folder": isFolder, "key": key.wire] }
}

private enum FileOperation: String {
  case rename, move, duplicate
  case importFile = "import"
  case reviewDeletion = "review-delete"
  case confirmDeletion = "confirm-delete"

  var failureTitle: String {
    switch self {
    case .rename: "Couldn’t rename item"
    case .move: "Couldn’t move item"
    case .duplicate: "Couldn’t duplicate file"
    case .importFile: "Couldn’t import file"
    case .reviewDeletion, .confirmDeletion: "Couldn’t delete item"
    }
  }
}

private struct FileResult: Decodable {
  let error: String?
  let token: UUID?
  let files, folders, references: Int?
}

extension Folder: UIDocumentPickerDelegate {
  func menu(for path: String, isFolder: Bool) -> UIMenu? {
    guard let catalog, catalog.canManage == true, !organizing else { return nil }
    let target = FileTarget(key: catalog.key, path: path, isFolder: isFolder)
    var choices = [
      UIAction(title: "Rename", image: UIImage(systemName: "pencil")) { [weak self] _ in self?.rename(target) },
      UIAction(title: "Move", image: UIImage(systemName: "folder")) { [weak self] _ in self?.move(target) },
    ]
    if !isFolder {
      choices.append(
        UIAction(title: "Duplicate", image: UIImage(systemName: "plus.square.on.square")) { [weak self] _ in
          self?.perform(.duplicate, on: target)
        }
      )
    }
    choices.append(
      UIAction(title: "Delete", image: UIImage(systemName: "trash"), attributes: .destructive) {
        [weak self] _ in self?.perform(.reviewDeletion, on: target)
      }
    )
    return UIMenu(title: target.name, children: choices)
  }

  private func rename(_ target: FileTarget) {
    let title = target.isFolder ? "Rename folder" : "Rename file"
    let suffix =
      target.isFolder
      ? ""
      : target.name.range(of: #"(?:\.excalidraw\.md|\.[^/.]+)$"#, options: [.regularExpression, .caseInsensitive]).map {
        String(target.name[$0])
      } ?? ""
    let base = String(target.name.dropLast(suffix.count))
    let dialog = UIAlertController(
      title: title,
      message: suffix.isEmpty ? nil : "File type " + suffix,
      preferredStyle: .alert
    )
    dialog.addTextField {
      $0.text = base
      $0.autocapitalizationType = .none
      $0.autocorrectionType = .no
      $0.accessibilityLabel = "Name"
    }
    dialog.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    let accept = UIAlertAction(title: "Rename", style: .default) { [weak self, weak dialog] _ in
      guard var name = dialog?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty
      else { return }
      if !name.hasSuffix(suffix) { name += suffix }
      guard name != target.name else { return }
      self?.perform(.rename, on: target, extra: ["name": name])
    }
    dialog.addAction(accept)
    dialog.preferredAction = accept
    present(dialog, animated: true) { [weak dialog] in
      guard let field = dialog?.textFields?.first else { return }
      field.selectedTextRange = field.textRange(from: field.beginningOfDocument, to: field.endOfDocument)
    }
  }

  private func move(_ target: FileTarget) {
    let picker = MoveLocation(
      workspace: workspace,
      key: target.key,
      source: target.path,
      project: catalog?.title ?? "Project"
    ) { [weak self] folder in
      self?.perform(.move, on: target, extra: ["into": folder])
    }
    let host = UIHostingController(rootView: picker)
    host.modalPresentationStyle = .formSheet
    present(host, animated: true)
  }

  private func confirmDeletion(_ target: FileTarget, result: FileResult) {
    guard let token = result.token, let files = result.files, let folders = result.folders,
      let references = result.references
    else { return }
    var detail = "\(files) \(files == 1 ? "file" : "files")"
    if folders > 0 { detail += " and \(folders) \(folders == 1 ? "folder" : "folders")" }
    detail += " will be deleted from this project."
    if catalog?.access != nil && !target.isFolder {
      detail += " Synced versions can be restored from Recently Deleted."
    }
    if references > 0 {
      detail += "\n\nLinks in \(references) other \(references == 1 ? "file" : "files") will stop working."
    }
    let dialog = UIAlertController(title: "Delete “\(target.name)”?", message: detail, preferredStyle: .alert)
    dialog.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    dialog.addAction(
      UIAlertAction(title: "Delete", style: .destructive) { [weak self] _ in
        self?.perform(.confirmDeletion, on: target, extra: ["token": token.wire])
      }
    )
    present(dialog, animated: true)
  }

  private func perform(_ action: FileOperation, on target: FileTarget, extra: [String: Any] = [:]) {
    guard !organizing, navigationController?.topViewController === self else { return }
    guard catalog?.key == target.key, catalog?.canManage == true else {
      workspace.navigation?.showProblem("The project changed. Choose the item again.", title: action.failureTitle)
      return
    }
    organizing = true
    Task {
      defer { organizing = false }
      do {
        var input = target.input
        input["action"] = action.rawValue
        input.merge(extra) { _, value in value }
        let result = try await workspace.request("files", input, as: FileResult.self)
        guard navigationController?.topViewController === self else { return }
        if let error = result.error { throw WorkspaceFailure.message(error) }
        if action == .reviewDeletion {
          guard catalog?.key == target.key else { throw WorkspaceFailure.unavailable }
          confirmDeletion(target, result: result)
        }
        else {
          if action == .rename || action == .move || action == .confirmDeletion {
            workspace.browsing.invalidate(project: project, path: target.path)
          }
          refresh(force: true)
        }
      }
      catch {
        if navigationController?.topViewController === self {
          workspace.navigation?.showProblem(error.localizedDescription, title: action.failureTitle)
        }
      }
    }
  }

  func chooseImport() {
    guard let catalog, catalog.canManage == true, !organizing else { return }
    importKey = catalog.key
    let formats = ["md", "mdx", "markdown", "d2", "excalidraw", "txt"].compactMap { UTType(filenameExtension: $0) }
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: formats, asCopy: true)
    picker.delegate = self
    present(picker, animated: true)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { importKey = nil }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let url = urls.first, let key = importKey else { return }
    importKey = nil
    Task {
      do {
        let text = try await readImport(url)
        let target = FileTarget(key: key, path: path, isFolder: true)
        perform(.importFile, on: target, extra: ["dir": path, "name": url.lastPathComponent, "text": text])
      }
      catch {
        workspace.navigation?.showProblem(error.localizedDescription, title: FileOperation.importFile.failureTitle)
      }
    }
  }
}

/// Read only the exported copy chosen in Files. Match the shared store's 2 MiB limit.
@concurrent private func readImport(_ url: URL) async throws -> String {
  let file = try FileHandle(forReadingFrom: url)
  defer { try? file.close() }
  let limit = 2 * 1024 * 1024
  let data = try file.read(upToCount: limit + 1) ?? Data()
  guard data.count <= limit else { throw WorkspaceFailure.message("Choose a file no larger than 2 MiB.") }
  guard let text = String(data: data, encoding: .utf8), !text.contains("\0") else {
    throw WorkspaceFailure.message("Choose a UTF-8 text file.")
  }
  return text
}
