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

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if isCollapsed { show(.secondary) }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    reflow()
  }

  func reflow() {
    guard isViewLoaded else { return }
    let workbench = navigation.workspace
    if !isCollapsed {
      // A committed pop can return to Projects before the router has
      // withdrawn the old catalog. Don't recreate a dismissed sidebar.
      let inProject = navigation.topViewController is Folder || navigation.topViewController is Editor
      prepareSidebar(inProject ? workbench.catalog : nil)
    }
    let hasDocument = workbench.state.map { $0.surface != "canvas" } ?? showingFiles
    let shouldShow =
      !isCollapsed && view.bounds.width >= 820 && traitCollection.horizontalSizeClass == .regular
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

  // In compact width UIKit stacks the document navigation controller on
  // the primary one. Replacing that stack can remove the live editor.
  private func prepareSidebar(_ catalog: Catalog?) {
    if let catalog, project != catalog.projectId {
      project = catalog.projectId
      let paths = navigation.viewControllers.compactMap { ($0 as? Folder)?.path }
      let stack = (paths.isEmpty ? [""] : paths).map {
        Folder(navigation.workspace, project: catalog.projectId, title: catalog.title ?? "Project", path: $0)
      }
      browser.setViewControllers(stack, animated: false)
    }
    else if project == nil && !folders.isEmpty {
      browser.setViewControllers([UIViewController()], animated: false)
    }
  }

  func refresh() {
    reflow()
    for folder in folders { folder.refresh() }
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
  }

  func splitViewController(
    _ svc: UISplitViewController,
    topColumnForCollapsingToProposedTopColumn proposedTopColumn: UISplitViewController.Column
  ) -> UISplitViewController.Column {
    .secondary
  }

  func splitViewControllerDidCollapse(_ svc: UISplitViewController) {
    (navigation.topViewController as? Editor)?.splitLayoutChanged()
  }

  func splitViewControllerDidExpand(_ svc: UISplitViewController) {
    (navigation.topViewController as? Editor)?.splitLayoutChanged()
  }

  func splitViewController(
    _ svc: UISplitViewController,
    displayModeForExpandingToProposedDisplayMode proposedDisplayMode: UISplitViewController.DisplayMode
  ) -> UISplitViewController.DisplayMode {
    showingFiles ? .oneBesideSecondary : .secondaryOnly
  }
}
