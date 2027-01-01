import UIKit
import WorkspaceKit

final class Navigation: UINavigationController, UINavigationControllerDelegate {
  let workspace: Workbench
  private let projects: Projects
  private let parking = UIView()
  private var route: WorkspaceRoute = .projects
  private var departure: (id: UUID, source: String, previous: UIViewController)?
  private var sidebarRequest: Task<Void, Never>?
  private var split: WorkspaceSplit? { splitViewController as? WorkspaceSplit }
  private var lastShown: UIViewController?
  private var pendingRoute: (destination: WorkspaceRoute, followsLink: Bool)?
  private var fallback: Task<Void, Never>?
  private var discussionLink: (url: URL, source: String, scene: String, identity: UUID?)?
  lazy var comments = Comments(workspace: workspace)
  private lazy var recovery = DraftRecovery(workspace: workspace)
  private var animated: Bool { view.window != nil && !UIAccessibility.isReduceMotionEnabled }
  private var browser: UINavigationController { split?.browser ?? self }
  private var current: UIViewController? {
    topViewController is EmptyDetail ? browser.topViewController : topViewController
  }
  private var folders: [Folder] {
    // A project reached via global search keeps its result page underneath it.
    let levels = (split?.browser?.viewControllers ?? []) + viewControllers
    return levels.compactMap { $0 as? Folder }
  }

  init(workspace: Workbench) {
    self.workspace = workspace
    projects = Projects(workspace)
    super.init(nibName: nil, bundle: nil)
    workspace.navigation = self
    delegate = self
    viewControllers = [projects]
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override var childForStatusBarHidden: UIViewController? { topViewController }
  override var childForHomeIndicatorAutoHidden: UIViewController? { topViewController }
  override var childForScreenEdgesDeferringSystemGestures: UIViewController? { topViewController }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    parking.frame = view.bounds
    parking.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    parking.accessibilityElementsHidden = true
    parking.isUserInteractionEnabled = false
    view.insertSubview(parking, at: 0)
    park()
  }

  private func park() {
    let web = workspace.web
    guard web.superview !== parking else { return }
    web.endEditing(true)
    web.frame = parking.bounds
    web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    parking.addSubview(web)
  }

  func start(_ link: URL?) {
    workspace.start(at: link)
    awaitLibrary()
  }

  func open(_ url: URL) {
    guard let link = workspace.site.incoming(url) else { return }
    let destination = WorkspaceRoute(path: link.path(percentEncoded: true))
    if destination.projectId != nil, comments.blocksNavigation {
      guard let scene = view.window?.windowScene else { return }
      discussionLink = (link, workspace.path, scene.session.persistentIdentifier, workspace.browsing.identity)
      return
    }
    if let id = destination.projectId,
      showOpenProject(id, document: link)
    {
      return
    }
    workspace.navigate(to: link)
  }

  func cancelDiscussionLink() {
    discussionLink = nil
  }

  func discussionClosed() {
    guard !comments.blocksNavigation, let link = discussionLink else { return }
    discussionLink = nil
    guard workspace.navigation === self, workspace.ready, workspace.path == link.source,
      workspace.browsing.identity == link.identity,
      let scene = view.window?.windowScene, scene.session.persistentIdentifier == link.scene,
      scene.activationState != .unattached
    else { return }
    // Revalidate the URL and look up the owning window again after dismissal.
    open(link.url)
  }

  func showWebOnly() {
    fallback?.cancel()
    pendingRoute = nil
    route = .page("/")
    install([projects], detail: [WebPage(workspace, path: "/", standalone: true)], animated: false)
  }

  func manage() {
    guard current === projects else { return }
    pushViewController(WebPage(workspace, path: "/"), animated: animated)
  }

  private func install(_ levels: [UIViewController], detail: [UIViewController], animated: Bool) {
    if let split, let browser = split.browser {
      if browser.viewControllers != levels {
        browser.setViewControllers(levels, animated: animated && detail.isEmpty && topViewController === split.empty)
      }
      let selection = [split.empty] + detail
      if viewControllers != selection { setViewControllers(selection, animated: animated) }
      split.reflow()
    }
    else {
      setViewControllers(levels + detail, animated: animated)
    }
  }

  private var shortcut: WorkspaceRoute?

  func openShortcut(_ project: UUID, file: String) {
    guard current === projects else { return }
    let url = workspace.site.home.appending(path: "projects/" + project.wire + "/" + file)
    let destination = WorkspaceRoute(path: url.path(percentEncoded: true))
    guard destination == .project(project, file: file), workspace.site.owns(url) else { return }
    shortcut = destination
    workspace.navigate(to: url)
  }

  func openFile(_ file: String, project: UUID) {
    guard let catalog = workspace.catalog, project == catalog.projectId, transitionCoordinator == nil else { return }
    if let current = topViewController as? Editor {
      guard current.requestedPath != file, sidebarRequest == nil else { return }
      guard current.canLeave else {
        showProblem("Finish the open edit before changing files.")
        return
      }
      sidebarRequest = Task { [weak self, weak current, workspace] in
        defer { self?.sidebarRequest = nil }
        do {
          try await workspace.openFile(file, key: catalog.key)
        }
        catch {
          guard let self, let current, topViewController === current else { return }
          showProblem(error.localizedDescription)
        }
      }
      return
    }
    let editor = Editor(workspace, path: file, opening: catalog.key)
    pushViewController(editor, animated: animated)
  }

  func departureRefused(_ request: UUID, reason: String) {
    guard let departure, departure.id == request else { return }
    self.departure = nil
    guard current === projects, workspace.path == departure.source else { return }
    if let editor = departure.previous as? Editor {
      // A direct result has no intervening folders. Reattach the parked
      // web view without opening another file or recreating its history.
      install([projects], detail: [editor], animated: false)
      editor.follow(editor.requestedPath)
    }
    else if let folder = departure.previous as? Folder {
      install([projects, folder], detail: [], animated: false)
    }
    else {
      display(route, followsLink: false)
    }
    showProblem(reason, title: "Couldn’t leave this project")
  }

  func routeChanged(_ path: String, category: Bool, followsLink: Bool) {
    if path != departure?.source { departure = nil }
    let next = WorkspaceRoute(path: path, category: category)
    if transitionCoordinator != nil {
      pendingRoute = (next, followsLink)
      return
    }
    display(next, followsLink: followsLink)
  }

  private func display(_ next: WorkspaceRoute, followsLink: Bool) {
    let last = route
    if last != next { (topViewController as? Editor)?.cancelClose() }
    route = next
    let direct = shortcut == next && last == .projects
    shortcut = nil
    fallback?.cancel()
    switch next {
    case .projects:
      if current !== projects {
        install([projects], detail: [], animated: animated && browser.viewControllers.first === projects)
      }
      awaitLibrary()
    case .page(let path):
      if let page = topViewController as? WebPage, !page.standalone {
        page.update(path)
        return
      }
      install([projects], detail: [WebPage(workspace, path: path)], animated: animated)
    case .project(let id, let file):
      if direct, let file {
        install([projects], detail: [Editor(workspace, path: file)], animated: animated)
        return
      }
      if last == .page("/search"), let search = topViewController as? WebPage {
        let destination: UIViewController
        if let file {
          destination = Editor(workspace, path: file)
        }
        else {
          destination = Folder(workspace, project: id, title: "Project", path: "")
        }
        install([projects], detail: [search, destination], animated: animated)
        return
      }
      let existing = folders.filter { $0.project == id }
      let editor: Editor?
      if case .project(id, _) = last {
        editor = topViewController as? Editor
      }
      else {
        editor = nil
      }
      if file == nil, let folder = existing.last {
        if editor != nil, case .project(_, .some) = last {
          if folder.navigationController === self {
            popToViewController(folder, animated: animated)
          }
          else {
            popToRootViewController(animated: animated)
          }
        }
        return
      }
      // A file opened by this list returns to that exact list, including a
      // folder search. A deep link may need a different set of ancestors.
      if let file, let editor, editor.requestedPath == file {
        editor.follow(file)
        return
      }
      // A link inside a note is a visit. Back must return to that note,
      // including its draft and the original folder or search underneath it.
      if followsLink, let file, let editor, case .project(id, editor.requestedPath) = last {
        // Only the immediate predecessor can appear under the back gesture.
        // Keep the rest of the navigation stack without screen-sized bitmaps.
        for case let earlier as Editor in viewControllers where earlier !== editor {
          earlier.clearPreview()
        }
        editor.showLinkPreview()
        pushViewController(Editor(workspace, path: file), animated: animated)
        return
      }
      let stack: [Folder]
      if let file, existing.last?.lists(file) == true {
        // A search can include files several levels down. Keep the user's
        // current query even when replacing a previously selected detail.
        stack = existing
      }
      else {
        stack = ([""] + next.ancestors).map { path in
          existing.first { $0.path == path } ?? Folder(workspace, project: id, title: "Project", path: path)
        }
      }
      var detail: [UIViewController] = []
      if let file {
        editor?.follow(file)
        detail.append(editor ?? Editor(workspace, path: file))
      }
      install([projects] + stack, detail: detail, animated: editor == nil && animated)
    }
  }

  private func awaitLibrary() {
    fallback?.cancel()
    fallback = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(12)) }
      catch { return }
      guard let self, route == .projects, current === projects else { return }
      projects.showLoadingProblem("Projects are taking longer than usual to load.")
    }
  }

  func webLoaded() {
    view.setNeedsLayout()
    topViewController?.view.setNeedsLayout()
  }

  func libraryChanged(_ page: LibraryPage?) {
    guard route == .projects || pendingRoute?.destination == .projects else { return }
    guard let page else {
      if route == .projects, current === projects { projects.reset() }
      return
    }
    fallback?.cancel()
    projects.apply(page)
  }

  func preferencesAvailable() {
    projects.refreshActions()
  }

  func statusChanged(_ status: ProjectStatus) {
    for folder in folders where folder.project == status.projectId { folder.statusChanged() }
  }

  func catalogChanged(_ catalog: Catalog?) {
    (topViewController as? Editor)?.checkVersions()
    (topViewController as? Editor)?.checkLinkedFile()
    split?.reflow()
    for folder in folders {
      if let panel = folder.projectPanel, folder.panelKey != catalog?.lifetime {
        folder.projectPanel = nil
        panel.dismiss(animated: false)
      }
      if catalog == nil || folder.project == catalog?.projectId { folder.refresh() }
    }
  }

  func sourceChanged(_ source: Source?) {
    // UIKit can still expose a transition coordinator inside didShow.
    // Only the controller that completed its push can present recovery UI.
    let editor = topViewController === lastShown ? lastShown as? Editor : nil
    recovery.check(source, presenter: editor)
  }

  func navigationController(
    _ navigationController: UINavigationController,
    willShow controller: UIViewController,
    animated: Bool
  ) {
    if !(controller is Editor) {
      navigationController.setNavigationBarHidden(
        controller is EmptyDetail || (controller as? WebPage)?.standalone == true,
        animated: animated
      )
    }
  }

  func navigationController(
    _ navigationController: UINavigationController,
    didShow shown: UIViewController,
    animated: Bool
  ) {
    guard split?.movingBrowser != true else { return }
    if navigationController !== self {
      guard navigationController === split?.browser else { return }
      if topViewController is Editor, shown === projects {
        popToRootViewController(animated: false)
        return
      }
      guard topViewController is EmptyDetail else {
        applyGesturePolicy()
        return
      }
    }
    guard let controller = current else { return }
    let departed = lastShown
    lastShown = controller
    applyGesturePolicy()
    if !(controller is Editor || controller is WebPage) { park() }
    // WebKit can publish the file and its draft key during the push. Recheck
    // the visible editor after applying a queued route, even on an early return.
    defer {
      if controller is Editor, controller === topViewController { sourceChanged(workspace.source) }
    }
    if let editor = departed as? Editor, !viewControllers.contains(editor) {
      sidebarRequest?.cancel()
      editor.cancelOpening()
      // A route that arrived mid-pop belongs to the screen we just left.
      if let folder = controller as? Folder,
        pendingRoute?.destination == .project(folder.project, file: editor.requestedPath)
      {
        pendingRoute = nil
        workspace.navigate(to: workspace.site.home.appending(path: "projects/" + folder.project.wire))
        return
      }
    }
    if let pendingRoute {
      self.pendingRoute = nil
      display(pendingRoute.destination, followsLink: pendingRoute.followsLink)
      return
    }
    // Only committed pops change the underlying route. A cancelled edge swipe
    // returns the very same controller and keeps its editor and selection alive.
    guard controller !== departed else { return }
    if let editor = controller as? Editor, let departed = departed as? Editor,
      !viewControllers.contains(departed), case .project(let id, _) = route
    {
      editor.returnFromLink(in: id)
    }
    else if let page = controller as? WebPage, case .project = route, page.isSearch {
      page.attach()
      workspace.run("return-to-search", [:])
    }
    else if controller === projects, route != .projects {
      if let departed, route.projectId != nil {
        let id = UUID()
        departure = (id, workspace.path, departed)
        workspace.run("navigate", ["action": "open", "url": workspace.site.home.absoluteString, "request": id.wire])
      }
      else {
        workspace.navigate(to: workspace.site.home)
      }
    }
    else if let folder = controller as? Folder, departed is Editor, case .project(_, .some) = route {
      workspace.navigate(to: workspace.site.home.appending(path: "projects/" + folder.project.wire))
    }
  }

  func applyGesturePolicy() {
    split?.reflow()
    let editor = topViewController as? Editor
    if let browser = split?.browser {
      let locked = editor?.canLeave == false
      if let level = browser.topViewController as? Folder {
        level.navigationItem.hidesBackButton = locked
      }
      let allowPop = !locked && browser.viewControllers.count > 1
      browser.interactivePopGestureRecognizer?.isEnabled = allowPop
      if #available(iOS 26, *) { browser.interactiveContentPopGestureRecognizer?.isEnabled = allowPop }
    }
    let standalone = (topViewController as? WebPage)?.standalone == true
    let allowed = viewControllers.count > 1 && !standalone && (editor?.canSwipeBack ?? true)
    interactivePopGestureRecognizer?.isEnabled = allowed
    if #available(iOS 26, *) { interactiveContentPopGestureRecognizer?.isEnabled = allowed && editor == nil }
  }

  func clearPreviews() {
    for case let editor as Editor in viewControllers { editor.clearPreview() }
  }

  /// Return true only when the disconnected editor needs no manual recovery.
  func editorStopped(canResume: Bool) -> Bool {
    fallback?.cancel()
    sidebarRequest?.cancel()
    sidebarRequest = nil
    departure = nil
    pendingRoute = nil
    route = .projects
    cancelDiscussionLink()
    let draft = comments.interrupt()
    recovery.check(nil, presenter: nil)
    projects.reset()
    if presentedViewController != nil { dismiss(animated: false) }
    if current !== projects { install([projects], detail: [], animated: false) }
    if canResume && draft == nil { return true }
    projects.title = "Recovery"
    let message =
      workspace.canReturnToProjects
      ? "The editor stopped. Reopen from the last local save. Recent changes may be missing."
      : "The workspace stopped. Try again to reopen Projects."
    projects.showLoadingProblem(message, comment: draft)
    return false
  }

  func retryStart(fromHome: Bool = false) {
    if current === projects {
      projects.reset()
      awaitLibrary()
    }
    if fromHome {
      workspace.start(at: nil)
    }
    else {
      workspace.retryStart()
    }
  }

  func loadingFailed(_ message: String) {
    fallback?.cancel()
    if current === projects, !workspace.ready {
      projects.reset()
      projects.showLoadingProblem(message)
      return
    }
    showProblem(message, title: "Workspace unavailable", retry: true)
  }

  func showProblem(_ message: String, title: String? = nil, retry: Bool = false) {
    guard presentedViewController == nil else { return }
    let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
    if retry {
      alert.addAction(
        UIAlertAction(title: "Try again", style: .default) { [weak self] _ in
          guard let self else { return }
          if workspace.ready {
            workspace.run("navigate", ["action": "reload"])
          }
          else {
            retryStart()
          }
        }
      )
    }
    alert.addAction(UIAlertAction(title: "Close", style: .cancel))
    present(alert, animated: true)
  }
}

final class WebPage: UIViewController {
  private let workspace: Workbench

  let standalone: Bool
  private(set) var isSearch = false

  init(_ workspace: Workbench, path: String, standalone: Bool = false) {
    self.standalone = standalone
    self.workspace = workspace
    super.init(nibName: nil, bundle: nil)
    update(path)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func update(_ path: String) {
    isSearch = path == "/search"
    title =
      [
        "/": "Manage projects", "/sign-in": "Sign in", "/sign-up": "Create account",
        "/forgot-password": "Reset password", "/search": "Search", "/update-password": "Update password",
        "/agents": "Connected agents",
      ][path] ?? "elaborat.ing"
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    attach()
  }

  func attach() {
    view.addSubview(workspace.web)
    workspace.web.alpha = 1
    setContentScrollView(workspace.web.scrollView, for: .top)
    view.setNeedsLayout()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    guard workspace.web.superview === view else { return }
    workspace.web.frame = view.safeAreaLayoutGuide.layoutFrame
    workspace.layout([
      "top": 0, "bottom": 0, "left": 0, "right": 0,
      "safe": ["top": 0, "bottom": 0, "left": 0, "right": 0],
      "width": workspace.web.bounds.width, "height": workspace.web.bounds.height,
      "textScale": UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize / 17,
    ])
  }
}
