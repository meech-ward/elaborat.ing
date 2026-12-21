import AuthenticationServices
import WorkspaceKit

final class WebAuthentication: NSObject, ASWebAuthenticationPresentationContextProviding {
  private var session: ASWebAuthenticationSession?
  private weak var window: UIWindow?

  func start(
    _ url: URL,
    site: WorkspaceSite,
    in window: UIWindow,
    completion: @escaping @MainActor (Result<URL, WorkspaceFailure>) -> Void
  ) {
    guard session == nil else { return }
    guard #available(iOS 17.4, *) else {
      completion(.failure(.message("Use an email link or a password to sign in on this version of iOS.")))
      return
    }
    self.window = window
    let session = ASWebAuthenticationSession(url: url, callback: .https(host: site.host, path: "/sign-in")) {
      [weak self] url, error in
      Task { @MainActor in
        self?.session = nil
        if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { return }
        guard let url, site.owns(url), url.path == "/sign-in" else {
          completion(.failure(.message("Sign-in didn’t finish. Please try again.")))
          return
        }
        completion(.success(url))
      }
    }
    self.session = session
    session.presentationContextProvider = self
    if !session.start() {
      self.session = nil
      completion(.failure(.message("Couldn’t start sign-in. Please try again.")))
    }
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    guard let window else { preconditionFailure("The requesting scene must have a presentation window.") }
    return window
  }
}
