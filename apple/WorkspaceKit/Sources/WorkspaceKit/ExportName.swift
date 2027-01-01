import Foundation

/// Keep one portable filename, retaining the extension that identifies the document in Files.
public func exportName(_ suggested: String) -> String {
  let leaf = suggested.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == "\\" }).last ?? ""
  let excluded = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "%:?#"))
  let cleaned = leaf.unicodeScalars.map { excluded.contains($0) ? "_" : String($0) }.joined()
    .trimmingCharacters(in: .whitespacesAndNewlines)
  let name = String(cleaned.drop(while: { $0 == "." || $0.isWhitespace }))
  guard !name.isEmpty else { return "export" }
  guard name.utf8.count > 255 else { return name }
  let suffix = [".excalidraw.md", ".d2.json"].first { name.lowercased().hasSuffix($0) }
  let last = name.lastIndex(of: ".").map { String(name[$0...]) } ?? ""
  let ending = suffix.map { String(name.suffix($0.count)) } ?? (last.utf8.count <= 64 ? last : "")
  var result = ""
  let limit = 255 - ending.utf8.count
  for character in name.dropLast(ending.count) {
    guard result.utf8.count + character.utf8.count <= limit else { break }
    result.append(character)
  }
  return (result.isEmpty ? "export" : result) + ending
}
