import UIKit

/// Only the browser moves between columns. The editor, its link history and
/// WebKit stay in Navigation, including during a live window resize.
final class WorkspaceSplit: UISplitViewController, UISplitViewControllerDelegate {
  private let navigation: Navigation
  private let primary = UINavigationController(rootViewController: UIViewController())
  let empty = EmptyDetail()
  private(set) var movingBrowser = false
  private(set) var browser: UINavigationController?
  private var showingFiles = false

  init(navigation: Navigation) {
    self.navigation = navigation
    super.init(style: .doubleColumn)
    delegate = self
    primary.delegate = navigation
    preferredSplitBehavior = .tile
    preferredDisplayMode = .secondaryOnly
    displayModeButtonVisibility = .never
    presentsWithGesture = false
    minimumPrimaryColumnWidth = 268
    maximumPrimaryColumnWidth = 360
    preferredPrimaryColumnWidthFraction = 0.3
    setViewController(primary, for: .primary)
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
    reflow()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    reflow()
  }

  func reflow() {
    guard isViewLoaded, !movingBrowser else { return }
    let wide =
      !isCollapsed && view.bounds.width >= 820 && traitCollection.horizontalSizeClass == .regular
      && !traitCollection.preferredContentSizeCategory.isAccessibilityCategory
    if wide != (browser != nil), !isCollapsed {
      moveBrowser(toPrimary: wide)
    }

    let workbench = navigation.workspace
    let editor = navigation.topViewController as? Editor
    let browsing = navigation.topViewController === empty
    let folder = browser?.topViewController as? Folder
    empty.inProject = folder != nil
    folder?.indicateOpenFile(editor?.requestedPath)
    let showDetail =
      editor != nil && folder != nil && workbench.state?.surface != "canvas"
      && !workbench.focused && !workbench.overlay
    let shouldShow = browser != nil && (browsing || showDetail)
    guard showingFiles != shouldShow else { return }
    showingFiles = shouldShow
    preferredDisplayMode = shouldShow ? .oneBesideSecondary : .secondaryOnly
  }

  // Detach before adopting. In particular, never replace the primary stack
  // after UIKit has pushed the secondary navigation controller onto it.
  private func moveBrowser(toPrimary: Bool) {
    guard !movingBrowser, toPrimary != (browser != nil) else { return }
    movingBrowser = true
    defer { movingBrowser = false }
    let source = toPrimary ? navigation : primary
    (source.topViewController as? Projects)?.prepareForColumnChange()
    (source.topViewController as? Folder)?.prepareForColumnChange()
    if toPrimary {
      let levels = navigation.viewControllers.prefix { $0 is Projects || $0 is Folder }
      guard levels.first is Projects else { return }
      let detail = navigation.viewControllers.dropFirst(levels.count)
      navigation.setViewControllers([empty] + detail, animated: false)
      primary.setViewControllers(Array(levels), animated: false)
      browser = primary
    }
    else {
      let levels = primary.viewControllers
      for case let folder as Folder in levels {
        folder.navigationItem.hidesBackButton = false
        folder.indicateOpenFile(nil, inSidebar: false)
      }
      primary.setViewControllers([UIViewController()], animated: false)
      navigation.setViewControllers(levels + navigation.viewControllers.dropFirst(), animated: false)
      browser = nil
    }
    navigation.applyGesturePolicy()
  }

  func splitViewController(
    _ svc: UISplitViewController,
    topColumnForCollapsingToProposedTopColumn proposedTopColumn: UISplitViewController.Column
  ) -> UISplitViewController.Column {
    moveBrowser(toPrimary: false)
    return .secondary
  }

  func splitViewControllerDidCollapse(_ svc: UISplitViewController) {
    (navigation.topViewController as? Editor)?.splitLayoutChanged()
  }

  func splitViewControllerDidExpand(_ svc: UISplitViewController) {
    reflow()
    (navigation.topViewController as? Editor)?.splitLayoutChanged()
  }

  func splitViewController(
    _ svc: UISplitViewController,
    displayModeForExpandingToProposedDisplayMode proposedDisplayMode: UISplitViewController.DisplayMode
  ) -> UISplitViewController.DisplayMode {
    showingFiles ? .oneBesideSecondary : .secondaryOnly
  }
}

final class EmptyDetail: UIViewController {
  private let prompt = UILabel()
  var inProject = false {
    didSet {
      if inProject != oldValue { updatePrompt() }
    }
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    navigationItem.backButtonDisplayMode = .minimal
    prompt.font = .preferredFont(forTextStyle: .title2)
    prompt.adjustsFontForContentSizeCategory = true
    prompt.textColor = .secondaryLabel
    prompt.numberOfLines = 0
    prompt.textAlignment = .center
    prompt.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(prompt)
    NSLayoutConstraint.activate([
      prompt.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
      prompt.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
      prompt.widthAnchor.constraint(lessThanOrEqualTo: view.layoutMarginsGuide.widthAnchor),
    ])
    updatePrompt()
  }

  private func updatePrompt() {
    prompt.text = inProject ? "Select a file" : "Select a project"
  }
}
