import Foundation
import Testing
@testable import WorkspaceKit

@Test func interruptedSharesAreRemovedWithoutTouchingThisLaunchOrOtherTemporaryFiles() async throws {
  let files = FileManager.default
  let root = files.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
  defer { try? files.removeItem(at: root) }

  let previous = ExportFiles(temporaryDirectory: root)
  try await previous.removeAbandonedShares()
  let abandoned = try await previous.reserve("welcome.mdx")
  let original = root.appending(path: "welcome.mdx")
  let text = Data("Private draft".utf8)
  try text.write(to: abandoned)
  try text.write(to: original)

  let current = ExportFiles(temporaryDirectory: root)
  async let first = current.reserve("welcome.mdx")
  async let second = current.reserve("welcome.mdx")
  let (a, b) = try await (first, second)
  #expect(a != b)
  for file in [a, b] {
    #expect(file.lastPathComponent == "welcome.mdx")
    try text.write(to: file, options: .withoutOverwriting)
  }
  try await current.removeAbandonedShares()
  #expect(!files.fileExists(atPath: abandoned.path))
  try await current.discard(a)
  try await current.discard(a)
  try await current.discard(original)
  #expect(!files.fileExists(atPath: a.path))
  #expect(try Data(contentsOf: b) == text)
  #expect(try Data(contentsOf: original) == text)
  try await current.discard(b)
  #expect(!files.fileExists(atPath: b.path))
}
