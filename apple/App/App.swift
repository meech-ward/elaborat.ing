import UIKit
import WorkspaceKit

@main
final class App: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  #if DEBUG && GUEST_FIXTURE
    private var assets: GuestAssets?
  #endif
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
      let link = options.userActivities.compactMap(\.webpageURL).first ?? options.urlContexts.first?.url
      #if DEBUG && GUEST_FIXTURE
        guard let root = Bundle.main.url(forResource: "Guest", withExtension: "bundle") else {
          throw WorkspaceFailure.configuration
        }
        let server = try GuestAssets(directory: root)
        assets = server
        server.start { [weak navigation] problem in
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

  func scene(_ scene: UIScene, continue activity: NSUserActivity) {
    if let url = activity.webpageURL { navigation?.open(url) }
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    if let url = contexts.first?.url { navigation?.open(url) }
  }

  func sceneDidEnterBackground(_ scene: UIScene) { navigation?.workspace.run("lifecycle", ["active": false]) }
  func sceneWillEnterForeground(_ scene: UIScene) { navigation?.workspace.run("lifecycle", ["active": true]) }
}
