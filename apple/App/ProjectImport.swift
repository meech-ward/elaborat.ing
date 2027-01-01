import UIKit

extension Projects: UIDocumentPickerDelegate {
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { importScope = nil }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let scope = importScope, !urls.isEmpty else { return }
    importScope = nil
    startImport(urls, scope: scope)
  }
}

enum ProjectImport {
  /// Keep the transfer within a single shared-store save. Only user-selected
  /// copies from the document picker can enter the account.
  @concurrent static func read(_ urls: [URL]) async throws -> [[String: String]] {
    guard urls.count <= 500 else { throw WorkspaceFailure.message("Choose up to 500 files per import.") }
    var remaining = 8 * 1024 * 1024
    var paths = Set<String>()
    return try urls.map { url in
      try Task.checkCancellation()
      let name = url.lastPathComponent
      guard paths.insert(name).inserted else {
        throw WorkspaceFailure.message("Two files are named \(name). Rename one before importing.")
      }
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let limit = min(2 * 1024 * 1024, remaining)
      let data = try handle.read(upToCount: limit + 1) ?? Data()
      guard data.count <= limit else {
        throw WorkspaceFailure.message("Choose up to 2 MiB per file and 8 MiB in total.")
      }
      guard let text = String(data: data, encoding: .utf8), !text.contains("\0") else {
        throw WorkspaceFailure.message("Choose UTF-8 text files. \(name) could not be read as text.")
      }
      remaining -= data.count
      return ["path": name, "content": text]
    }
  }
}
