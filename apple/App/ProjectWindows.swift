import UIKit
import WorkspaceKit

extension Navigation {
  /// Each scene has its own stack and WebKit view, but the website store has
  /// one draft per file. Keep all editors for a project in the same scene.
  func showOpenProject(_ project: UUID, document: URL? = nil) -> Bool {
    guard UIApplication.shared.supportsMultipleScenes else { return false }
    for scene in UIApplication.shared.connectedScenes {
      guard let delegate = scene.delegate as? SceneDelegate,
        let other = delegate.navigation, other !== self,
        WorkspaceRoute(path: other.workspace.path).projectId == project
      else { continue }
      // Selecting the project should reveal its current editor. Forward only
      // an explicit document request, never account callbacks or URL parameters.
      let link = document.flatMap { workspace.site.documentLink($0, in: project) }
      // Asking iPadOS to activate one half of a visible Split View can send
      // the entire pair to the Home Screen. Leave the pair in place.
      if scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive {
        delegate.window?.makeKey()
        if let link { other.open(link) }
        UIAccessibility.post(notification: .screenChanged, argument: other.topViewController?.view)
        return true
      }
      var activity: NSUserActivity?
      if let link {
        let request = NSUserActivity(activityType: "ing.elaborat.mobile.document")
        request.isEligibleForHandoff = false
        request.webpageURL = link
        activity = request
      }
      activate(scene.session, activity: activity)
      return true
    }
    return false
  }

  var newWindowAction: UIAction? {
    guard UIApplication.shared.supportsMultipleScenes else { return nil }
    return UIAction(title: "New Window", image: UIImage(systemName: "plus.rectangle.on.rectangle")) { [weak self] _ in
      self?.activate(nil, activity: nil)
    }
  }

  private func activate(_ session: UISceneSession?, activity: NSUserActivity?) {
    let failure: (any Error) -> Void = { [weak self] error in
      self?.showProblem(error.localizedDescription, title: "Couldn’t open the window")
    }
    if #available(iOS 17.0, *) {
      let request =
        if let session { UISceneSessionActivationRequest(session: session, userActivity: activity) }
        else { UISceneSessionActivationRequest() }
      UIApplication.shared.activateSceneSession(for: request, errorHandler: failure)
    }
    else {
      UIApplication.shared.requestSceneSessionActivation(
        session,
        userActivity: activity,
        options: nil,
        errorHandler: failure
      )
    }
  }
}
