import Foundation

/// One launch owns all of its windows' temporary shares. Only the export
/// directory is ours to sweep, even if a different temporary URL looks familiar.
public actor ExportFiles {
  public static let shared = ExportFiles(temporaryDirectory: FileManager.default.temporaryDirectory)

  private let root: URL
  private let launch: URL
  private let files = FileManager.default

  init(temporaryDirectory: URL) {
    root = temporaryDirectory.appending(path: "WorkspaceExports", directoryHint: .isDirectory)
    launch = root.appending(path: UUID().uuidString, directoryHint: .isDirectory)
  }

  public func removeAbandonedShares() throws {
    let entries: [URL]
    do {
      entries = try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
    }
    catch CocoaError.fileReadNoSuchFile { return }
    for entry in entries where entry.lastPathComponent != launch.lastPathComponent {
      guard UUID(uuidString: entry.lastPathComponent) != nil else { continue }
      try files.removeItem(at: entry)
    }
  }

  /// WebKit needs an unused filename. Isolate even two copies of the same note.
  public func reserve(_ suggestedName: String) throws -> URL {
    let directory = launch.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    var attributes: [FileAttributeKey: Any] = [.posixPermissions: 0o700]
    #if os(iOS)
      attributes[.protectionKey] = FileProtectionType.complete
    #endif
    try files.createDirectory(
      at: directory,
      withIntermediateDirectories: true,
      attributes: attributes
    )
    return directory.appending(path: exportName(suggestedName), directoryHint: .notDirectory)
  }

  public func discard(_ file: URL) throws {
    let directory = file.deletingLastPathComponent()
    guard directory.deletingLastPathComponent().standardizedFileURL == launch.standardizedFileURL,
      UUID(uuidString: directory.lastPathComponent) != nil
    else { return }
    do { try files.removeItem(at: directory) }
    catch CocoaError.fileNoSuchFile { return }
  }
}
