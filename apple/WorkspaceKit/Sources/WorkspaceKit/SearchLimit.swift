/// Project and file searches share the workbench's 200-code-point limit.
/// Stop at the first excess scalar, even if someone pasted a whole document.
public func searchLimitNotice(for query: String) -> String? {
  let limit = 200
  guard query.unicodeScalars.prefix(limit + 1).count > limit else { return nil }
  return "Use \(limit) characters or fewer."
}
