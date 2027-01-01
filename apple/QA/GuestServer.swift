import Foundation

/// The read-only bundle has one loopback origin for the lifetime of the app.
/// Each scene still creates its own Workbench, WebKit view and route.
@MainActor
final class GuestServer {
  static let shared = GuestServer()
  private var assets: GuestAssets?
  private var waiting: [(String?) -> Void] = []
  private var ready = false

  func start(directory: URL, completion: @escaping (String?) -> Void) throws {
    if ready {
      completion(nil)
      return
    }
    if assets != nil {
      waiting.append(completion)
      return
    }
    let server = try GuestAssets(directory: directory)
    assets = server
    waiting.append(completion)
    server.start { [weak self] problem in
      guard let self else { return }
      ready = problem == nil
      if !ready { assets = nil }
      let callbacks = waiting
      waiting.removeAll()
      for callback in callbacks { callback(problem) }
    }
  }
}
