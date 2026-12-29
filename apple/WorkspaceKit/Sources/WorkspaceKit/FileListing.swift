import Foundation

/// A version identifies the ordered names. A command key only authorizes one
/// visit. Read a changed inventory through the last loaded page before
/// publishing it, so a deep folder doesn't flash page one.
public struct FileListing: Sendable {
  public struct Row: Decodable, Sendable, Equatable {
    public let path: String
    public let kind: String
  }

  public struct Page: Decodable, Sendable {
    public let rows: [Row]
    public let total: Int
  }

  public enum Failure: Error { case inconsistentPage }

  public private(set) var version: UUID?
  public private(set) var rows: [Row] = []
  public private(set) var total = 0

  public init() {}

  /// Keep the loaded depth while invalidating the previous order.
  public mutating func invalidateOrder() { version = nil }

  public func isCurrent(_ version: UUID?) -> Bool {
    version != nil && self.version == version
  }

  public func refreshed(
    version: UUID?,
    more: Bool,
    read: (Int) async throws -> Page
  ) async throws -> FileListing {
    var result = more && isCurrent(version) ? self : FileListing()
    result.version = version
    let target = max(1, rows.count + (more ? 1 : 0))
    repeat {
      try Task.checkCancellation()
      let offset = result.rows.count
      let page = try await read(offset)
      try Task.checkCancellation()
      guard page.rows.count <= 64,
        page.total >= offset + page.rows.count,
        !page.rows.isEmpty || offset == page.total,
        offset == 0 || result.total == page.total
      else { throw Failure.inconsistentPage }
      result.rows += page.rows
      result.total = page.total
    } while result.rows.count < min(result.total, target)
    return result
  }
}
