import ExpoModulesCore
import UIKit

// Keep Expo's status-bar implementation and forward home-indicator preferences
// through the actual UIKit containment hierarchy. No global method replacement.
public final class WorkspaceRootDelegate: ExpoReactDelegateHandler {
  public override func createRootViewController() -> UIViewController? {
    WorkspaceRootController()
  }
}

final class WorkspaceRootController: ExpoRootViewController {
  override var childForHomeIndicatorAutoHidden: UIViewController? { children.last }
  override var childForScreenEdgesDeferringSystemGestures: UIViewController? { children.last }
}
