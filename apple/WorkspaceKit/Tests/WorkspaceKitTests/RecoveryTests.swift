import Foundation
import SQLite3
import Testing

@testable import WorkspaceKit

struct RecoveryTests {
  private let origin = "https://mobile-preview.elaborat.ing"

  @Test func freshInstallCreatesNoJournal() async throws {
    let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let journal = RecoveryJournal(database: url)
    let file = try draftFile()
    #expect(try await journal.pendingEdit(for: file) == nil)
    #expect(!FileManager.default.fileExists(atPath: url.path))
  }

  @Test func originalDraftSurvivesConflictAndStaleConfirmation() async throws {
    let store = try Fixture()
    let file = try draftFile()
    #expect(file.account == #"["https://mobile-preview.elaborat.ing","guest"]"#)
    try store.execute(
      """
      INSERT INTO storage VALUES ('source-recovery-v1:\(file.key)', '{"base":"a","text":"b","submitted":null}')
      """
    )
    let draft = try #require(try await store.journal.pendingEdit(for: file))
    #expect(draft.compare(with: "a") == .restorable)
    #expect(draft.compare(with: "b") == .alreadyApplied)
    #expect(draft.compare(with: "c") == .conflict)
    try store.execute(#"UPDATE storage SET value='{"base":"a","text":"new","submitted":"b"}'"#)
    await #expect(throws: JournalError.recordChanged) { try await store.journal.acknowledge(draft) }
    let latest = try #require(try await store.journal.pendingEdit(for: file))
    #expect(latest.text == "new")
    #expect(latest.compare(with: "b") == .restorable)
    try await store.journal.acknowledge(latest)
    #expect(try await store.journal.pendingEdit(for: file) == nil)
  }

  @Test func checkpointOffsetsAndNormalization() async throws {
    let store = try Fixture()
    let file = try draftFile()
    try store.insert(file, receipt: #"{"base":null,"text":[3,4,"!"],"submitted":[2,4,"x"]}"#)
    let draft = try #require(try await store.journal.pendingEdit(for: file))
    #expect(draft.text == "🤞e!")
    #expect(draft.compare(with: "🤞e\u{301}") == .restorable)
    #expect(draft.compare(with: "🤞é") == .conflict)
    #expect(draft.compare(with: "🤞x") == .restorable)
    try store.execute(#"UPDATE source_drafts SET receipt='{"base":null,"text":[0,0,"a"],"submitted":"text"}'"#)
    await #expect(throws: JournalError.recordChanged) { try await store.journal.acknowledge(draft) }
  }

  @Test(arguments: ["[1,2,\"\"]", "[-1,0,\"\"]", "[2,1,\"\"]", "[0,10,\"\"]", "[0,0,\"\",4]"])
  func invalidReceiptsAreNeverAcknowledged(range: String) async throws {
    let store = try Fixture()
    let file = try draftFile()
    try store.insert(file, receipt: #"{"base":null,"text":\#(range),"submitted":null}"#)
    await #expect(throws: JournalError.corruptRecord) { try await store.journal.pendingEdit(for: file) }
  }

  @Test func deletionIsScopedToAccountAndOriginAcrossBothFormats() async throws {
    let store = try Fixture()
    let guest = try draftFile()
    let user = try draftFile(partition: "user")
    let production = try draftFile(host: "https://elaborat.ing")
    for file in [guest, user, production] {
      try store.insert(file, receipt: #"{"base":null,"text":[0,4,"new"],"submitted":"base"}"#)
      try store.execute(
        """
        INSERT INTO storage VALUES ('source-recovery-v1:\(file.key)', '{"base":"a","text":"old","submitted":null}')
        """
      )
    }
    try await store.journal.forget(origin: origin, partition: "guest")
    #expect(try await store.journal.pendingEdit(for: guest) == nil)
    #expect(try await store.journal.pendingEdit(for: user)?.text == "new")
    #expect(try await store.journal.pendingEdit(for: production)?.text == "new")
    let draft = try #require(try await store.journal.pendingEdit(for: user))
    try await store.journal.acknowledge(draft)
    #expect(try await store.journal.pendingEdit(for: user) == nil)
  }

  private func draftFile(partition: String = "guest", host: String? = nil) throws -> DraftFile {
    try DraftFile(origin: host ?? origin, recoveryKey: #"["[\"\#(partition)\",\"project\"]","file"]"#)
  }
}

private final class Fixture {
  let journal: RecoveryJournal
  private let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private let db: OpaquePointer

  init() throws {
    journal = RecoveryJournal(database: url)
    var opened: OpaquePointer?
    guard sqlite3_open(url.path, &opened) == SQLITE_OK, let opened else { throw JournalError.inaccessible }
    db = opened
    try execute(
      """
      CREATE TABLE source_drafts(key TEXT PRIMARY KEY,account TEXT NOT NULL,checkpoint TEXT NOT NULL,receipt TEXT);
      CREATE TABLE storage(key TEXT PRIMARY KEY,value TEXT);
      """
    )
  }

  deinit {
    sqlite3_close(db)
    try? FileManager.default.removeItem(at: url)
  }

  func insert(_ file: DraftFile, receipt: String) throws {
    try execute(
      """
      INSERT INTO source_drafts VALUES ('\(file.key)','\(file.account)','"🤞e\\u0301"','\(receipt)')
      """
    )
  }

  func execute(_ sql: String) throws {
    guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw JournalError.inaccessible }
  }
}
