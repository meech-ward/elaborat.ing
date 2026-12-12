import ExpoModulesCore
import UIKit
import WebKit

public class WorkspaceNavigationModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WorkspaceNavigation")
    View(WorkspaceNavigationView.self) {
      Events("onAction", "onInsets")
      Prop("projectVisible") { (view: WorkspaceNavigationView, value: Bool) in view.projectVisible = value; view.updateStack() }
      Prop("project") { (view: WorkspaceNavigationView, value: [String: Any]) in view.updateProject(value) }
      Prop("library") { (view: WorkspaceNavigationView, value: [String: Any]) in view.libraryControls.install(on: view.homeController, data: value) }
      Prop("workspaceVisible") { (view: WorkspaceNavigationView, value: Bool) in view.workspaceVisible = value; view.updateStack() }
      Prop("documentTitle") { (view: WorkspaceNavigationView, value: String) in view.workspaceController.title = value; view.updateTitle() }
      Prop("documentStatus") { (view: WorkspaceNavigationView, value: String) in view.documentStatus = value; view.updateTitle() }
      Prop("focused") { (view: WorkspaceNavigationView, value: Bool) in view.focusMode = value; view.updateBar() }
      Prop("immersive") { (view: WorkspaceNavigationView, value: Bool) in view.immersive = value; view.updateBar() }
      Prop("barHidden") { (view: WorkspaceNavigationView, value: Bool) in view.barHidden = value; view.updateBar() }
      Prop("canSwipeBack") { (view: WorkspaceNavigationView, value: Bool) in view.canSwipeBack = value }
      Prop("fileActions") { (view: WorkspaceNavigationView, value: [[String: Any]]) in view.actions = value; view.updateBar() }
      Prop("showSave") { (view: WorkspaceNavigationView, value: Bool) in view.showSave = value; view.updateBar() }
      Prop("saveEnabled") { (view: WorkspaceNavigationView, value: Bool) in view.saveEnabled = value; view.updateBar() }
      Prop("canShareLink") { (view: WorkspaceNavigationView, value: Bool) in view.canShareLink = value; view.updateBar() }
      Prop("canInsert") { (view: WorkspaceNavigationView, value: Bool) in view.canInsert = value; view.updateBar() }
      Prop("canvas") { (view: WorkspaceNavigationView, value: Bool) in view.canvas = value; view.updateBar() }
      Prop("filesAvailable") { (view: WorkspaceNavigationView, value: Bool) in view.filesAvailable = value; view.updateBar() }
    }
  }
}

// The controller's native view is a container. Its React child keeps its identity
// and shadow node when UIKit removes the controller from the navigation stack.
final class WorkspaceContentController: UIViewController {
  var immersive = false {
    didSet { setNeedsUpdateOfHomeIndicatorAutoHidden(); parent?.setNeedsUpdateOfHomeIndicatorAutoHidden() }
  }
  var overlay: UIView? { didSet { oldValue?.removeFromSuperview(); if let overlay { view.addSubview(overlay) } } }
  private weak var contentScrollView: UIScrollView?
  var layoutChanged: (() -> Void)?
  override var prefersHomeIndicatorAutoHidden: Bool { immersive }
  var content: UIView? {
    didSet { oldValue?.removeFromSuperview(); if let content { view.insertSubview(content, at: 0) }; view.setNeedsLayout() }
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    content?.frame = view.bounds
    overlay?.frame = view.bounds
    func scrollView(in view: UIView) -> UIScrollView? {
      if let web = view as? WKWebView { return web.scrollView }
      if let scroll = view as? UIScrollView { return scroll }
      return view.subviews.lazy.compactMap { scrollView(in: $0) }.first
    }
    if let content, let scroll = scrollView(in: content), scroll !== contentScrollView {
      contentScrollView = scroll
      setContentScrollView(scroll, for: .top)
      if #available(iOS 26.0, *) { scroll.topEdgeEffect.style = .soft }
    }
    if #available(iOS 26.0, *) { contentScrollView?.topEdgeEffect.isHidden = immersive }
    layoutChanged?()
  }
}

public final class WorkspaceNavigationView: ExpoView, UINavigationControllerDelegate {
  let onAction = EventDispatcher()
  let onInsets = EventDispatcher()
  let homeController = WorkspaceContentController()
  let workspaceController = WorkspaceContentController()
  let projectController = WorkspaceProjectController()
  private var folderControllers: [String: WorkspaceProjectController] = [:]
  private var projectFolder = ""
  private var projectIdentity = ""
  let libraryControls = WorkspaceLibraryControls()
  private let edgeControls = WorkspaceEdgeControls()
  private let navigation = UINavigationController()
  private var reactChildren: [UIView] = []
  private var attached = false
  private var changing = false
  private var previousInsets: NSDictionary = [:]
  var projectVisible = false
  var workspaceVisible = false
  var focusMode = false
  var immersive = false
  var barHidden = false
  var canSwipeBack = false { didSet { updateGestureAvailability() } }
  var showSave = false
  var saveEnabled = false
  var filesAvailable = false
  var canInsert = false
  var canvas = false
  var canShareLink = false
  var actions: [[String: Any]] = []
  var documentStatus = ""
  private let documentLabel = UILabel()
  private let statusLabel = UILabel()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    homeController.title = "Projects"
    homeController.navigationItem.backButtonTitle = "Projects"
    homeController.navigationItem.backButtonDisplayMode = .minimal
    homeController.edgesForExtendedLayout = .all
    workspaceController.edgesForExtendedLayout = .all
    workspaceController.overlay = edgeControls
    edgeControls.action = { [weak self] id in
      guard let self else { return }
      if id == "back" { self.onAction(["action": self.projectVisible ? "project" : "projects"]) }
      else if id == "save" { self.onAction(["action": "save"]) }
      else { self.onAction(["action": "file", "id": id]) }
    }
    documentLabel.font = .preferredFont(forTextStyle: .subheadline)
    documentLabel.adjustsFontForContentSizeCategory = true
    documentLabel.lineBreakMode = .byTruncatingTail
    statusLabel.font = .preferredFont(forTextStyle: .caption2)
    statusLabel.adjustsFontForContentSizeCategory = true
    statusLabel.textColor = .secondaryLabel
    let title = UIStackView(arrangedSubviews: [documentLabel, statusLabel])
    title.axis = .vertical
    title.alignment = .center
    // Announce the filename and persistence status together, once. The
    // container already owns their combined label in updateTitle().
    title.isAccessibilityElement = true
    title.accessibilityTraits = .header
    documentLabel.isAccessibilityElement = false
    statusLabel.isAccessibilityElement = false
    workspaceController.navigationItem.titleView = title
    projectController.action = { [weak self] event in self?.onAction(event) }
    libraryControls.action = { [weak self] event in self?.onAction(event) }
    navigation.delegate = self
    navigation.view.backgroundColor = .systemBackground
    navigation.navigationBar.tintColor = UIColor { trait in
      trait.userInterfaceStyle == .dark ? UIColor(red: 0.53, green: 0.86, blue: 0.67, alpha: 1) : UIColor(red: 0.03, green: 0.40, blue: 0.25, alpha: 1)
    }
    navigation.setViewControllers([homeController], animated: false)
    workspaceController.layoutChanged = { [weak self] in self?.reportInsets() }
    homeController.layoutChanged = { [weak self] in self?.reportInsets() }
    updateBar()
  }

  public override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    reactChildren.insert(childComponentView, at: min(index, reactChildren.count))
    installChildren()
  }
  public override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    reactChildren.removeAll { $0 === childComponentView }
    if homeController.content === childComponentView { homeController.content = nil }
    if workspaceController.content === childComponentView { workspaceController.content = nil }
    childComponentView.removeFromSuperview()
    installChildren()
  }
  private func installChildren() {
    if let home = reactChildren.first, homeController.content !== home { homeController.content = home }
    if reactChildren.count > 1, workspaceController.content !== reactChildren[1] { workspaceController.content = reactChildren[1] }
    parkWorkbenchIfNeeded()
  }
  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil && !attached {
      var responder: UIResponder? = self.next
      while let current = responder, !(current is UIViewController) { responder = current.next }
      if let parent = responder as? UIViewController {
        parent.addChild(navigation)
        addSubview(navigation.view)
        navigation.view.frame = bounds
        navigation.didMove(toParent: parent)
        attached = true
        updateGestureAvailability()
      }
      updateStack()
    } else if window == nil && attached {
      navigation.willMove(toParent: nil)
      navigation.view.removeFromSuperview()
      navigation.removeFromParent()
      attached = false
    }
  }
  public override func layoutSubviews() {
    super.layoutSubviews()
    navigation.view.frame = bounds
    if workspaceController.view.superview === self { workspaceController.view.frame = bounds }
    reportInsets()
  }
  private func reportInsets() {
    guard bounds.width > 0, bounds.height > 0 else { return }
    // UIKit supplies all four edges. A Duo navigation bar can occupy a side;
    // its maxY is not a top inset. Never derive geometry from UIScreen.main.
    let controller = navigation.topViewController ?? homeController
    let content = controller.view.safeAreaInsets
    let safe = safeAreaInsets
    var regions: [[String: Any]] = []
    if #available(iOS 27.1, *) {
      for (kind, name) in [(UIView.ReservedRegion.Kind.occlusion, "occlusion"), (.division, "division")] {
        regions += reservedRegions(kind: kind).map { region in
          ["kind": name, "x": region.frame.minX, "y": region.frame.minY,
           "width": region.frame.width, "height": region.frame.height]
        }
      }
    }
    let values: [String: Any] = ["top": content.top, "bottom": content.bottom, "left": content.left, "right": content.right,
      "safe": ["top": safe.top, "bottom": safe.bottom, "left": safe.left, "right": safe.right],
      "width": bounds.width, "height": bounds.height, "regions": regions]
    guard !previousInsets.isEqual(to: values) else { return }
    previousInsets = values as NSDictionary
    onInsets(values)
  }
  public override func updateConstraints() {
    // Reading reserved regions here also subscribes to camera/fold changes.
    reportInsets()
    super.updateConstraints()
  }
  public override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    reportInsets()
  }
  func updateProject(_ data: [String: Any]) {
    let identity = data["projectId"] as? String ?? ""
    if identity != projectIdentity {
      projectIdentity = identity
      folderControllers.removeAll()
    }
    projectFolder = data["folder"] as? String ?? ""
    var path = ""
    for segment in projectFolder.split(separator: "/") {
      path = path.isEmpty ? String(segment) : path + "/" + segment
      if folderControllers[path] == nil {
        let controller = WorkspaceProjectController()
        controller.action = { [weak self] event in self?.onAction(event) }
        controller.title = String(segment)
        folderControllers[path] = controller
      }
    }
    if projectFolder.isEmpty { projectController.update(data) }
    else { folderControllers[projectFolder]?.update(data) }
    updateStack()
  }
  private var projectStack: [UIViewController] {
    guard projectVisible else { return [] }
    var result: [UIViewController] = [projectController]
    var path = ""
    for segment in projectFolder.split(separator: "/") {
      path = path.isEmpty ? String(segment) : path + "/" + segment
      if let controller = folderControllers[path] { result.append(controller) }
    }
    return result
  }
  func updateStack() {
    guard attached, !changing else { return }
    let desired: [UIViewController] = [homeController] + projectStack + (workspaceVisible ? [workspaceController] : [])
    guard navigation.viewControllers != desired else { updateBar(); return }
    changing = true
    // UIKit provides its standard transition, including Reduce Motion behavior.
    navigation.setViewControllers(desired, animated: window != nil && !UIAccessibility.isReduceMotionEnabled)
    updateBar()
  }
  private func parkWorkbenchIfNeeded() {
    guard navigation.view.superview === self, navigation.topViewController !== workspaceController, !changing else { return }
    // WebKit must remain attached to a UIWindow to acknowledge queued edits.
    // Place it behind the opaque library rather than hiding or destroying it.
    insertSubview(workspaceController.view, belowSubview: navigation.view)
    workspaceController.view.frame = bounds
    workspaceController.view.accessibilityElementsHidden = true
    workspaceController.view.isUserInteractionEnabled = false
  }
  public func navigationController(_ navigationController: UINavigationController, willShow viewController: UIViewController, animated: Bool) {
    if viewController === workspaceController {
      workspaceController.view.accessibilityElementsHidden = false
      workspaceController.view.isUserInteractionEnabled = true
    }
  }
  public func navigationController(_ navigationController: UINavigationController, didShow viewController: UIViewController, animated: Bool) {
    let wasChanging = changing
    changing = false
    if viewController !== workspaceController { parkWorkbenchIfNeeded() }
    if viewController === homeController {
      if !wasChanging && (workspaceVisible || projectVisible) { onAction(["action": "projects"]) }
    }
    if !wasChanging && viewController is WorkspaceProjectController {
      if workspaceVisible { onAction(["action": "project"]) }
      else {
        let folder = folderControllers.first { $0.value === viewController }?.key ?? ""
        if folder != projectFolder { onAction(["action": "folder", "id": folder]) }
      }
    }
    updateBar()
    reportInsets()
    // A second destination may arrive while UIKit is animating the first.
    // Reconcile it after that transition rather than dropping the navigation.
    if wasChanging { updateStack() }
  }
  private func updateGestureAvailability() {
    // Only the native recognizers belonging to the current return are enabled.
    let enabled = canSwipeBack && !focusMode && !changing && navigation.viewControllers.count > 1
    navigation.interactivePopGestureRecognizer?.isEnabled = enabled
    if #available(iOS 26.0, *) {
      navigation.interactiveContentPopGestureRecognizer?.isEnabled = enabled
    }
  }
  private func button(_ image: String, label: String, action: String) -> UIBarButtonItem {
    let item = UIBarButtonItem(image: UIImage(systemName: image), primaryAction: UIAction { [weak self] _ in self?.onAction(["action": action]) })
    item.accessibilityLabel = label
    return item
  }
  func updateTitle() {
    documentLabel.text = workspaceController.title
    statusLabel.text = documentStatus
    statusLabel.isHidden = documentStatus.isEmpty
    workspaceController.navigationItem.titleView?.accessibilityLabel = [workspaceController.title ?? "", documentStatus].filter { !$0.isEmpty }.joined(separator: ", ")
  }
  func updateBar() {
    updateGestureAvailability()
    edgeControls.available = workspaceVisible && !actions.isEmpty
    edgeControls.fullScreen = focusMode
    edgeControls.canInsert = canInsert
    edgeControls.canvas = canvas
    edgeControls.showSave = showSave
    edgeControls.saveEnabled = saveEnabled
    edgeControls.actions = actions
    edgeControls.update()
    let hidden = (focusMode || immersive || barHidden) && workspaceVisible
    if navigation.isNavigationBarHidden != hidden {
      navigation.setNavigationBarHidden(hidden, animated: window != nil && !changing && !UIAccessibility.isReduceMotionEnabled)
    }
    workspaceController.immersive = (focusMode || immersive) && workspaceVisible
    navigation.parent?.setNeedsUpdateOfHomeIndicatorAutoHidden()
    // Explicit back goes through the workbench's departure guard. UIKit's
    // interactive pop is enabled only for clean, settled document state.
    workspaceController.navigationItem.backAction = UIAction { [weak self] _ in
      guard let self else { return }
      self.onAction(["action": self.projectVisible ? "project" : "projects"])
    }
    var menuItems: [UIMenuElement] = []
    for action in actions {
      guard let id = action["id"] as? String, let title = action["label"] as? String else { continue }
      var attributes: UIMenuElement.Attributes = []
      if action["disabled"] as? Bool == true { attributes.insert(.disabled) }
      if action["destructive"] as? Bool == true { attributes.insert(.destructive) }
      menuItems.append(UIAction(title: title, attributes: attributes, state: action["checked"] as? Bool == true ? .on : .off) { [weak self] _ in self?.onAction(["action": "file", "id": id]) })
    }
    menuItems.append(UIAction(title: "Search projects and documents", image: UIImage(systemName: "magnifyingglass")) { [weak self] _ in self?.onAction(["action": "search"]) })
    menuItems.append(UIAction(title: "Open workspace link", image: UIImage(systemName: "link")) { [weak self] _ in
      guard let self else { return }
      self.libraryControls.openLink(on: self.workspaceController)
    })
    menuItems.append(UIAction(title: "Reload", image: UIImage(systemName: "arrow.clockwise")) { [weak self] _ in self?.onAction(["action": "reload"]) })
    if canShareLink {
    for (title, image, action) in [("Share link", "square.and.arrow.up", "shareLink"), ("Copy link", "doc.on.doc", "copyLink"), ("Open in browser", "safari", "openBrowser")] {
      menuItems.append(UIAction(title: title, image: UIImage(systemName: image)) { [weak self] _ in self?.onAction(["action": action]) })
    }
    }
    let fileMenu = UIMenu(children: menuItems)
    edgeControls.fileMenu = fileMenu
    let more = UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: fileMenu)
    more.accessibilityLabel = "File actions"
    var right: [UIBarButtonItem] = []
    if !actions.isEmpty || filesAvailable { right.append(more) }
    if filesAvailable { right.append(button("folder", label: "Files", action: "files")) }
    if showSave {
      let save = button("checkmark", label: "Save", action: "save")
      save.isEnabled = saveEnabled
      right.insert(save, at: 0)
    }
    workspaceController.navigationItem.rightBarButtonItems = right
    setNeedsLayout()
  }
}
