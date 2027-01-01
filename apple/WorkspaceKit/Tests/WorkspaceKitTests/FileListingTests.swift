import Foundation
import Testing

@testable import WorkspaceKit

struct FileListingTests {
  private func page(from offset: Int, total: Int = 150, prefix: String = "") -> FileListing.Page {
    let rows = (offset..<min(offset + 64, total)).map {
      FileListing.Row(path: prefix + "note-\($0).mdx", kind: "note")
    }
    return .init(rows: rows, total: total)
  }

  @Test func refreshPreservesLoadedDepthAndReplacesStaleRows() async throws {
    let first = UUID()
    let second = UUID()
    var offsets: [Int] = []
    var list = try await FileListing().refreshed(version: first, more: false) { page(from: $0) }
    #expect(list.rows.count == 64)
    list = try await list.refreshed(version: first, more: true) { offset in
      offsets.append(offset)
      return page(from: offset)
    }
    #expect(offsets == [64])
    #expect(list.rows.count == 128)
    #expect(list.isCurrent(first))
    #expect(!list.isCurrent(nil))
    offsets = []
    list = try await list.refreshed(version: second, more: false) { offset in
      offsets.append(offset)
      return page(from: offset, total: 104, prefix: "new-")
    }
    #expect(offsets == [0, 64])
    #expect(list.rows.count == 104)
    #expect(list.rows[100].path == "new-note-100.mdx")
    #expect(list.isCurrent(second))
    list = try await list.refreshed(version: UUID(), more: false) { _ in .init(rows: [], total: 0) }
    #expect(list.rows.isEmpty)
  }

  @Test func changingSortPreservesTheLoadedDepthWithTheSameInventory() async throws {
    let id = UUID()
    var list = try await FileListing().refreshed(version: id, more: false) { page(from: $0) }
    list = try await list.refreshed(version: id, more: true) { page(from: $0) }
    list.invalidateOrder()
    #expect(!list.isCurrent(id))
    list = try await list.refreshed(version: id, more: false) { page(from: $0, prefix: "sorted-") }
    #expect(list.rows.count == 128)
    #expect(list.rows.last?.path == "sorted-note-127.mdx")
  }

  @Test func partialOrInconsistentPagesAreNeverPublished() async throws {
    let id = UUID()
    let list = try await FileListing().refreshed(version: id, more: false) { page(from: $0) }
    await #expect(throws: FileListing.Failure.inconsistentPage) {
      try await list.refreshed(version: id, more: true) { _ in .init(rows: [], total: 150) }
    }
    await #expect(throws: FileListing.Failure.inconsistentPage) {
      try await list.refreshed(version: id, more: true) { page(from: $0, total: 145) }
    }
    #expect(list.rows.count == 64)
  }
}
