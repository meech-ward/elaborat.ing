import Foundation

/// A legacy native edit the workspace has not acknowledged yet.
public struct PendingDraft: Sendable {
  public let text: String
  let base: String
  let submitted: String?
  let file: DraftFile
  let record: JournalRecord

  public enum Comparison: Sendable {
    case alreadyApplied
    case restorable
    case conflict
  }

  /// Use the exact document bytes. Swift String equality can hide a normalization change.
  public func compare(with current: String) -> Comparison {
    if text.utf8.elementsEqual(current.utf8) { return .alreadyApplied }
    if base.utf8.elementsEqual(current.utf8) || submitted?.utf8.elementsEqual(current.utf8) == true {
      return .restorable
    }
    return .conflict
  }
}

public enum JournalError: Error {
  case inaccessible
  case corruptRecord
  case recordChanged
}

/// The workbench supplies its own opaque file key. File paths can change while a draft is pending.
public struct DraftFile: Sendable {
  let key: String
  let account: String

  public init(origin: String, recoveryKey: String) throws {
    let file = try Self.pair(recoveryKey)
    let workspace = try Self.pair(file[0])
    key = try Self.encode(origin, recoveryKey)
    account = try Self.encode(origin, workspace[0])
  }

  static func pair(_ string: String) throws -> [String] {
    let pair = try JSONDecoder().decode([String].self, from: Data(string.utf8))
    guard pair.count == 2, pair.allSatisfy({ !$0.isEmpty }) else { throw JournalError.corruptRecord }
    return pair
  }

  static func encode(_ first: String, _ second: String) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return String(decoding: try encoder.encode([first, second]), as: UTF8.self)
  }
}

enum JournalRecord: Sendable, Equatable {
  case original(Data)
  case delta(checkpoint: Data, receipt: Data)

  func draft(for file: DraftFile) throws -> PendingDraft {
    let decoder = JSONDecoder()
    switch self {
    case .original(let json):
      let values = try decoder.decode(OriginalDraft.self, from: json)
      guard [values.text, values.base, values.submitted].allSatisfy({ ($0?.utf16.count ?? 0) <= Self.limit }) else {
        throw JournalError.corruptRecord
      }
      return PendingDraft(text: values.text, base: values.base, submitted: values.submitted, file: file, record: self)
    case .delta(let json, let receipt):
      let checkpoint = try decoder.decode(String.self, from: json)
      guard checkpoint.utf16.count <= Self.limit else { throw JournalError.corruptRecord }
      let changes = try decoder.decode(Changes.self, from: receipt)
      let base = try changes.base?.applying(to: checkpoint) ?? checkpoint
      let text = try changes.text?.applying(to: checkpoint) ?? checkpoint
      let submitted: String?
      switch changes.submitted {
      case .base: submitted = base
      case .text: submitted = text
      case .edit(let edit): submitted = try edit.applying(to: checkpoint)
      case nil: submitted = nil
      }
      return PendingDraft(text: text, base: base, submitted: submitted, file: file, record: self)
    }
  }

  static let limit = 256 * 1024
}

private struct OriginalDraft: Decodable {
  let base: String
  let text: String
  let submitted: String?

  enum CodingKeys: CodingKey { case base, text, submitted }

  init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    base = try values.decode(String.self, forKey: .base)
    text = try values.decode(String.self, forKey: .text)
    submitted = try values.decode(String?.self, forKey: .submitted)
  }
}

private struct Changes: Decodable {
  let base: Edit?
  let text: Edit?
  let submitted: Submission?

  enum CodingKeys: CodingKey { case base, text, submitted }

  init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    base = try values.decode(Edit?.self, forKey: .base)
    text = try values.decode(Edit?.self, forKey: .text)
    submitted = try values.decode(Submission?.self, forKey: .submitted)
  }
}

private enum Submission: Decodable {
  case base, text
  case edit(Edit)

  init(from decoder: any Decoder) throws {
    let value = try decoder.singleValueContainer()
    if let alias = try? value.decode(String.self) {
      switch alias {
      case "base": self = .base
      case "text": self = .text
      default: throw JournalError.corruptRecord
      }
    }
    else {
      self = .edit(try value.decode(Edit.self))
    }
  }
}

private struct Edit: Decodable {
  let start: Int
  let end: Int
  let insert: String

  init(from decoder: any Decoder) throws {
    var values = try decoder.unkeyedContainer()
    start = try values.decode(Int.self)
    end = try values.decode(Int.self)
    insert = try values.decode(String.self)
    guard values.isAtEnd else { throw JournalError.corruptRecord }
  }

  func applying(to checkpoint: String) throws(JournalError) -> String {
    // The original journal stores JavaScript offsets. A valid boundary may be
    // inside a grapheme (e.g. before a combining accent), but never inside a scalar.
    let units = Array(checkpoint.utf16)
    guard start >= 0, end >= start, end <= units.count,
      units.count - (end - start) + insert.utf16.count <= JournalRecord.limit,
      start == units.count || !UTF16.isTrailSurrogate(units[start]),
      end == units.count || !UTF16.isTrailSurrogate(units[end])
    else { throw .corruptRecord }
    return String(decoding: units[..<start], as: UTF16.self) + insert + String(decoding: units[end...], as: UTF16.self)
  }
}
