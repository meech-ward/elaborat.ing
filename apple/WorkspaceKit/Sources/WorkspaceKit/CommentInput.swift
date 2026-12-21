import Foundation

/// The shared comment service counts Unicode scalars, including combining marks.
public struct CommentInput: Sendable {
  public static let limit = 100_000
  public let text: String
  public let count: Int
  public let canPost: Bool
  public var remaining: Int { Self.limit - count }

  public init(_ text: String) {
    self.text = text
    count = text.unicodeScalars.count
    canPost = count <= Self.limit && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
}
