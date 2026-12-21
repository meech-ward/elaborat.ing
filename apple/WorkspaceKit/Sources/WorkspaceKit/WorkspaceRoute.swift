import Foundation

/// Parse a trusted path without decoding a filename twice or interpreting its query.
public enum WorkspaceRoute: Equatable, Sendable {
  case projects
  case project(UUID, file: String?)
  case page(String)

  public init(path: String, category: Bool = false) {
    if path == "/" && !category {
      self = .projects
      return
    }
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count >= 3, parts[0].isEmpty, parts[1] == "projects", let project = UUID(uuidString: String(parts[2]))
    else {
      self = .page(path)
      return
    }
    let file = parts.dropFirst(3).joined(separator: "/")
    self = .project(project, file: file.isEmpty ? nil : file.removingPercentEncoding)
  }

  public var projectId: UUID? {
    guard case .project(let id, _) = self else { return nil }
    return id
  }

  public var ancestors: [String] {
    guard case .project(_, let file?) = self else { return [] }
    var path = ""
    return file.split(separator: "/").dropLast().map { name in
      if !path.isEmpty { path += "/" }
      path += name
      return path
    }
  }
}
