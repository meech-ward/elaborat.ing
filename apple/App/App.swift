import OSLog
import UIKit
import WorkspaceKit

@main
final class App: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    Task {
      do { try await ExportFiles.shared.removeAbandonedShares() }
      catch { Logger().error("Could not remove interrupted exports. Cleanup will retry at launch.") }
    }
    return true
  }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  private static let restorationType = "ing.elaborat.mobile.window"
  var window: UIWindow?
  private(set) weak var navigation: Navigation?

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    guard let scene = scene as? UIWindowScene else { return }
    let window = UIWindow(windowScene: scene)
    self.window = window
    do {
      let workspace = try Workbench(bundle: .main)
      let navigation = Navigation(workspace: workspace)
      self.navigation = navigation
      if scene.traitCollection.userInterfaceIdiom == .pad {
        window.rootViewController = WorkspaceSplit(navigation: navigation)
      }
      else {
        window.rootViewController = navigation
      }
      window.makeKeyAndVisible()
      let link =
        options.userActivities.compactMap(\.webpageURL).first ?? options.urlContexts.first?.url
        ?? restoredProject(session.stateRestorationActivity, site: workspace.site)
      #if DEBUG && GUEST_FIXTURE
        guard let root = Bundle.main.url(forResource: "Guest", withExtension: "bundle") else {
          throw WorkspaceFailure.configuration
        }
        try GuestServer.shared.start(directory: root) { [weak navigation] problem in
          if let problem {
            navigation?.loadingFailed(problem)
          }
          else {
            navigation?.start(link)
          }
        }
      #else
        navigation.start(link)
      #endif
    }
    catch {
      let failure = UIViewController()
      failure.view.backgroundColor = .systemBackground
      window.rootViewController = failure
      window.makeKeyAndVisible()
      let alert = UIAlertController(
        title: "Couldn’t start elaborat.ing",
        message: error.localizedDescription,
        preferredStyle: .alert
      )
      alert.addAction(UIAlertAction(title: "Close", style: .cancel))
      failure.present(alert, animated: false)
    }
  }

  func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {
    guard let workspace = navigation?.workspace,
      workspace.site.restoredProject(path: workspace.path, origin: workspace.site.origin) != nil
    else { return nil }
    let activity = NSUserActivity(activityType: Self.restorationType)
    activity.isEligibleForHandoff = false
    activity.isEligibleForSearch = false
    activity.isEligibleForPrediction = false
    activity.addUserInfoEntries(from: ["path": workspace.path, "origin": workspace.site.origin])
    activity.requiredUserInfoKeys = ["path", "origin"]
    return activity
  }

  private func restoredProject(_ activity: NSUserActivity?, site: WorkspaceSite) -> URL? {
    guard let activity, activity.activityType == Self.restorationType,
      let path = activity.userInfo?["path"] as? String,
      let origin = activity.userInfo?["origin"] as? String
    else { return nil }
    return site.restoredProject(path: path, origin: origin)
  }

  func scene(_ scene: UIScene, continue activity: NSUserActivity) {
    if let url = activity.webpageURL { navigation?.open(url) }
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    #if DEBUG && GUEST_FIXTURE && targetEnvironment(simulator)
      // XCTest cannot synthesize the VoiceOver scrub. Only the isolated
      // guest test runner can request the same action on the visible view.
      if contexts.first?.url.absoluteString == "elaborating-qa://accessibility-escape",
        ProcessInfo.processInfo.arguments.contains("-TestAccessibilityEscape")
      {
        _ = navigation?.topViewController?.viewIfLoaded?.accessibilityPerformEscape()
        return
      }
    #endif
    if let url = contexts.first?.url { navigation?.open(url) }
  }

  func sceneDidEnterBackground(_ scene: UIScene) { navigation?.workspace.run("lifecycle", ["active": false]) }
  func sceneWillEnterForeground(_ scene: UIScene) { navigation?.workspace.enterForeground() }
}
