import Foundation

/// The configured origin also identifies the persistent WebKit and native recovery stores.
public struct WorkspaceSite: Sendable {
  public let home: URL
  public let host: String
  public let publicHost: String
  public let origin: String
  public let port: Int
  private let appScheme: String
  public static let localProject = "6c0ca1a0-0000-4000-8000-000000000001"

  public init?(host: String, port: Int = 443, appScheme: String = "elaborating", publicHost: String? = nil) {
    let publicHost = publicHost ?? host
    guard appScheme == "elaborating" || appScheme == "elaborating-qa",
      [host, publicHost].allSatisfy({ name in
        !name.isEmpty
          && name.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 46 || $0 == 45 }
      }),
      (1...65535).contains(port)
    else { return nil }
    let origin = "https://" + host + (port == 443 ? "" : ":\(port)")
    guard let home = URL(string: origin + "/"), home.host == host else { return nil }
    self.appScheme = appScheme
    self.home = home
    self.host = host
    self.publicHost = publicHost
    self.port = port
    self.origin = origin
  }

  #if DEBUG
    /// The fixture is compiled only in a separate development copy of the application.
    public static var guestFixture: WorkspaceSite {
      WorkspaceSite(loopback: URL(string: "http://localhost:48475/")!)
    }

    private init(loopback: URL) {
      appScheme = "elaborating-qa"
      home = loopback
      host = "localhost"
      publicHost = host
      port = 48475
      origin = String(loopback.absoluteString.dropLast())
    }
  #endif

  public func owns(_ url: URL) -> Bool {
    url.scheme?.lowercased() == home.scheme && url.host?.lowercased() == host && (url.port ?? 443) == port
      && url.user == nil && url.password == nil
  }

  /// Only HTTPS callbacks can carry authentication parameters. Pass them directly to the web client.
  public func incoming(_ url: URL) -> URL? {
    guard url.user == nil, url.password == nil else { return nil }
    if url.scheme?.lowercased() == appScheme {
      guard let host = url.host?.lowercased(), host == "projects" || host == "s",
        url.port == nil, url.query == nil, url.fragment == nil,
        let resolved = URL(string: origin + "/" + host + url.path(percentEncoded: true))?.standardized,
        contentLink(resolved), resolved.path.hasPrefix("/" + host + "/")
      else { return nil }
      return resolved
    }
    // A pasted public content link opens the matching path in this app's
    // existing store. Never import a website callback, query, or fragment.
    if !owns(url) {
      guard publicHost != host, url.scheme?.lowercased() == "https", url.host?.lowercased() == publicHost,
        (url.port ?? 443) == 443, contentLink(url), !isLocalProject(url)
      else { return nil }
      return URL(string: origin + url.path(percentEncoded: true))
    }
    switch url.path(percentEncoded: true) {
    case "/sign-in", "/update-password": return url
    default: return contentLink(url) ? url : nil
    }
  }

  /// Only the committed path survives a stopped editor. Never replay an
  /// account callback or retain its query or fragment as a recovery link.
  public func recoveryDestination(path: String) -> URL {
    guard path.hasPrefix("/"), !path.contains("?"), !path.contains("#"),
      let url = URL(string: origin + path), owns(url), contentLink(url)
    else { return home }
    return url
  }

  /// Only restore a committed project in this window's original website store.
  /// Shared invitations and account pages are one-time launch destinations.
  public func restoredProject(path: String, origin: String) -> URL? {
    guard origin == self.origin, WorkspaceRoute(path: path).projectId != nil else { return nil }
    let target = recoveryDestination(path: path)
    guard target != home, target.path(percentEncoded: true) == path else { return nil }
    return target
  }

  /// A scene can reopen a local document. Keep account responses and
  /// parameters out of the activity that UIKit may retain for the window.
  public func documentLink(_ url: URL, in project: UUID) -> URL? {
    guard let target = incoming(url) else { return nil }
    let path = target.path(percentEncoded: true)
    guard case .project(project, .some) = WorkspaceRoute(path: path) else { return nil }
    return URL(string: origin + path)
  }

  private func isLocalProject(_ url: URL) -> Bool {
    url.pathComponents.dropFirst().prefix(2).map { $0.lowercased() } == ["projects", Self.localProject]
  }

  public func shareable(_ url: URL) -> URL? {
    guard owns(url), url.path == "/" || contentLink(url),
      !isLocalProject(url),
      var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return nil }
    if publicHost != host {
      parts.host = publicHost
      parts.port = nil
    }
    parts.query = nil
    parts.fragment = nil
    return parts.url
  }

  public func isAuthorization(_ url: URL, authHost: String) -> Bool {
    guard let auth = WorkspaceSite(host: authHost), auth.owns(url),
      url.path(percentEncoded: true) == "/auth/v1/authorize",
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let redirect = items.first(where: { $0.name == "redirect_to" })?.value,
      let callback = URL(string: redirect), owns(callback), callback.path(percentEncoded: true) == "/sign-in"
    else { return false }
    return true
  }

  private func contentLink(_ url: URL) -> Bool {
    let parts = url.path(percentEncoded: true).split(separator: "/", omittingEmptySubsequences: false)
    return parts.count >= 3 && parts[0].isEmpty && (parts[1] == "projects" || parts[1] == "s")
      && !parts[2].isEmpty
      && parts.dropFirst().allSatisfy {
        guard let component = $0.removingPercentEncoding else { return false }
        return component != "." && component != ".." && !component.contains("\\") && !component.contains("/")
      }
  }
}
