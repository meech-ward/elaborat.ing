import UIKit

@main final class App: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = Scene.self
        return configuration
    }
}

final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var assets: GuestAssets?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        self.window = window
        window.tintColor = UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(red: 0.53, green: 0.86, blue: 0.67, alpha: 1)
                : UIColor(red: 0.03, green: 0.40, blue: 0.25, alpha: 1)
        }
        if let directory = Bundle.main.url(forResource: "Guest", withExtension: nil) {
            do {
                window.rootViewController = UIViewController()
                window.makeKeyAndVisible()
                assets = try GuestAssets(directory: directory)
                assets?.start { [weak self] problem in
                    if let problem { self?.failed(problem) }
                    else { self?.open(GuestAssets.origin) }
                }
            } catch { failed(error.localizedDescription) }
        } else {
            open(URL(string: "https://localhost:8475")!)
        }
    }

    private func open(_ origin: URL) {
        do {
            let session = try Workbench(origin: origin)
            window?.rootViewController = Navigation(rootViewController: Library(session))
            window?.makeKeyAndVisible()
        } catch { failed(error.localizedDescription) }
    }

    private func failed(_ reason: String) {
        let problem = UIViewController()
        var message = UIContentUnavailableConfiguration.empty()
        message.text = "The editor could not start."
        message.secondaryText = reason
        problem.contentUnavailableConfiguration = message
        window?.rootViewController = problem
        window?.makeKeyAndVisible()
    }
}

final class Navigation: UINavigationController, UINavigationControllerDelegate {
    override var childForStatusBarHidden: UIViewController? { topViewController }
    override var childForHomeIndicatorAutoHidden: UIViewController? { topViewController }
    override func viewDidLoad() {
        super.viewDidLoad()
        delegate = self
        view.backgroundColor = .systemBackground
    }
    func navigationController(_ navigationController: UINavigationController, willShow controller: UIViewController, animated: Bool) {
        if !(controller is Editor) { setNavigationBarHidden(false, animated: animated) }
    }
    func navigationController(_ navigationController: UINavigationController, didShow controller: UIViewController, animated: Bool) {
        applyGesturePolicy()
    }
    func applyGesturePolicy() {
        let editor = topViewController as? Editor
        let enabled = viewControllers.count > 1 && (editor?.canLeave ?? true)
        interactivePopGestureRecognizer?.isEnabled = enabled
        // Reserve non-edge drags in the editor for selecting text and panning the canvas.
        if #available(iOS 26, *) { interactiveContentPopGestureRecognizer?.isEnabled = enabled && editor == nil }
    }
}
