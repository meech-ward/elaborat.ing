import UIKit

/// UIKit reflows the existing editor when a window resizes. The sidebar has its
/// own browsing position and shares the document's permission and inventory scope.
final class WorkspaceSplit: UISplitViewController, UISplitViewControllerDelegate {
  private let navigation: Navigation
  private let browser = UINavigationController()
  private var project: UUID?
  private var showingFiles = false
  private var openPath: String?
  private var folders: [Folder] { browser.viewControllers.compactMap { $0 as? Folder } }

  init(navigation: Navigation) {
    self.navigation = navigation
    super.init(style: .doubleColumn)
    delegate = self
    preferredSplitBehavior = .tile
    preferredDisplayMode = .secondaryOnly
    displayModeButtonVisibility = .never
    presentsWithGesture = false
    minimumPrimaryColumnWidth = 268
    maximumPrimaryColumnWidth = 360
    preferredPrimaryColumnWidthFraction = 0.3
    setViewController(browser, for: .primary)
    setViewController(navigation, for: .secondary)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override var childForStatusBarHidden: UIViewController? { navigation }
  override var childForHomeIndicatorAutoHidden: UIViewController? { navigation }
  override var childForScreenEdgesDeferringSystemGestures: UIViewController? { navigation }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    reflow()
  }

  func reflow() {
    guard isViewLoaded else { return }
    let workbench = navigation.workspace
    let hasDocument = workbench.state.map { $0.surface != "canvas" } ?? showingFiles
    let shouldShow =
      view.bounds.width >= 820 && traitCollection.horizontalSizeClass == .regular
      && !traitCollection.preferredContentSizeCategory.isAccessibilityCategory
      && navigation.topViewController is Editor && !workbench.focused && !workbench.overlay
      && hasDocument && project != nil
    if shouldShow {
      let path = workbench.state?.path
      if path != openPath || !showingFiles {
        openPath = path
        for folder in folders { folder.indicateOpenFile(path) }
      }
    }
    guard showingFiles != shouldShow else { return }
    showingFiles = shouldShow
    preferredDisplayMode = shouldShow ? .oneBesideSecondary : .secondaryOnly
  }

  func refresh(_ catalog: Catalog?) {
    if let catalog, project != catalog.projectId {
      project = catalog.projectId
      let paths = navigation.viewControllers.compactMap { ($0 as? Folder)?.path }
      let stack = (paths.isEmpty ? [""] : paths).map {
        Folder(navigation.workspace, project: catalog.projectId, title: catalog.title ?? "Project", path: $0)
      }
      browser.setViewControllers(stack, animated: false)
    }
    for folder in folders { folder.refresh() }
    reflow()
  }

  func statusChanged(_ status: ProjectStatus) {
    guard project == status.projectId else { return }
    for folder in folders { folder.statusChanged() }
  }

  func reset() {
    guard project != nil else { return }
    project = nil
    openPath = nil
    reflow()
    browser.setViewControllers([UIViewController()], animated: false)
  }

  func splitViewController(
    _ svc: UISplitViewController,
    topColumnForCollapsingToProposedTopColumn proposedTopColumn: UISplitViewController.Column
  ) -> UISplitViewController.Column {
    .secondary
  }

  func splitViewController(
    _ svc: UISplitViewController,
    displayModeForExpandingToProposedDisplayMode proposedDisplayMode: UISplitViewController.DisplayMode
  ) -> UISplitViewController.DisplayMode {
    showingFiles ? .oneBesideSecondary : .secondaryOnly
  }
}
