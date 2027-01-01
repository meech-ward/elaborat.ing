import Foundation
import SQLite3

/// Reads a previous installation's SQLite journal. New edits live in the web workspace.
/// A missing database is normal on a fresh install. An unreadable one is an error.
public actor RecoveryJournal {
  private let database: URL

  public init(database: URL) {
    self.database = database
  }

  public func pendingEdit(for file: DraftFile) throws -> PendingDraft? {
    guard let db = try openIfPresent(writable: false) else { return nil }
    return try db.record(for: file)?.draft(for: file)
  }

  /// Only acknowledge after durable recovery or an explicit discard of this specific receipt.
  public func acknowledge(_ draft: PendingDraft) throws {
    guard let db = try openIfPresent(writable: true) else { throw JournalError.recordChanged }
    try db.transaction {
      guard try db.record(for: draft.file) == draft.record else { throw JournalError.recordChanged }
      try db.remove(draft.file.key)
    }
  }

  /// Mirrors the existing account-deletion request. Ordinary sign-out leaves records intact.
  public func forget(origin: String, partition: String) throws {
    guard let db = try openIfPresent(writable: true) else { return }
    let account = try DraftFile.encode(origin, partition)
    try db.transaction {
      if try db.contains("source_drafts") {
        try db.run("DELETE FROM source_drafts WHERE account = ?", [account])
      }
      if try db.contains("storage") {
        let keys = try db.values("SELECT key FROM storage WHERE key LIKE 'source-recovery-v1:%'")
        for data in keys {
          let key = String(decoding: data, as: UTF8.self)
          guard key.hasPrefix(Database.prefix) else { continue }
          let pair = try DraftFile.pair(String(key.dropFirst(Database.prefix.count)))
          let file = try DraftFile(origin: pair[0], recoveryKey: pair[1])
          if file.account.utf8.elementsEqual(account.utf8) {
            try db.run("DELETE FROM storage WHERE key = ?", [key])
          }
        }
      }
    }
  }

  private func openIfPresent(writable: Bool) throws -> Database? {
    do {
      _ = try database.resourceValues(forKeys: [.isRegularFileKey])
    }
    catch CocoaError.fileReadNoSuchFile { return nil }
    return try Database(database, writable: writable)
  }
}

/// Handles and prepared statements never leave a synchronous journal operation.
private final class Database {
  static let prefix = "source-recovery-v1:"
  private let handle: OpaquePointer

  init(_ url: URL, writable: Bool) throws(JournalError) {
    var opened: OpaquePointer?
    let mode = writable ? SQLITE_OPEN_READWRITE : SQLITE_OPEN_READONLY
    guard sqlite3_open_v2(url.path, &opened, mode, nil) == SQLITE_OK, let opened else {
      sqlite3_close(opened)
      throw .inaccessible
    }
    // Another scene may briefly own the write lock during acknowledgement.
    guard sqlite3_busy_timeout(opened, 1_500) == SQLITE_OK else {
      sqlite3_close(opened)
      throw .inaccessible
    }
    handle = opened
  }

  deinit { sqlite3_close(handle) }

  func transaction(_ body: () throws -> Void) throws {
    try run("BEGIN IMMEDIATE")
    defer { if sqlite3_get_autocommit(handle) == 0 { sqlite3_exec(handle, "ROLLBACK", nil, nil, nil) } }
    try body()
    try run("COMMIT")
  }

  func record(for file: DraftFile) throws -> JournalRecord? {
    if try contains("source_drafts") {
      let values = try values(
        "SELECT checkpoint, receipt FROM source_drafts WHERE key = ? AND account = ? AND receipt IS NOT NULL",
        [file.key, file.account]
      )
      if values.count == 2 { return .delta(checkpoint: values[0], receipt: values[1]) }
    }
    if try contains("storage"),
      let data = try values("SELECT value FROM storage WHERE key = ?", [Self.prefix + file.key]).first
    {
      return .original(data)
    }
    return nil
  }

  func remove(_ key: String) throws {
    if try contains("source_drafts") { try run("DELETE FROM source_drafts WHERE key = ?", [key]) }
    if try contains("storage") { try run("DELETE FROM storage WHERE key = ?", [Self.prefix + key]) }
  }

  func contains(_ table: String) throws -> Bool {
    try !values("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [table]).isEmpty
  }

  func run(_ sql: String, _ arguments: [String] = []) throws {
    _ = try values(sql, arguments)
  }

  func values(_ sql: String, _ arguments: [String] = []) throws(JournalError) -> [Data] {
    var prepared: OpaquePointer?
    guard sqlite3_prepare_v2(handle, sql, -1, &prepared, nil) == SQLITE_OK, let statement = prepared else {
      throw .inaccessible
    }
    defer { sqlite3_finalize(statement) }
    let copyText = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (index, argument) in arguments.enumerated() {
      guard sqlite3_bind_text(statement, Int32(index + 1), argument, -1, copyText) == SQLITE_OK else {
        throw .inaccessible
      }
    }
    var result: [Data] = []
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_DONE: return result
      case SQLITE_ROW:
        for index in 0..<sqlite3_column_count(statement) {
          guard let text = sqlite3_column_text(statement, index) else { throw .corruptRecord }
          result.append(Data(bytes: text, count: Int(sqlite3_column_bytes(statement, index))))
        }
      default: throw .inaccessible
      }
    }
  }
}
