import UIKit
import WebKit
import WorkspaceKit

final class Editor: UIViewController {
  private let session: Workbench
  private(set) var requestedPath: String
  private let opening: UUID?
  private let surface = EditorView()
  private let controls = WorkspaceEdgeControls()
  private let dock = EditorDock()
  private weak var versionsPanel: UIViewController?
  private var versionsScope: UUID?
  private var versionsLifetime: UUID?
  private let palette = CanvasPalette()
  private var visited: WorkspaceRoute?
  private var keyboardLimit: NSLayoutConstraint?
  private var viewportPan: NSKeyValueObservation?
  private let documentTitle = DocumentTitle()
  private let fileActions = UIBarButtonItem(
    label: "File actions",
    symbol: "ellipsis.circle",
    menu: UIMenu(children: [])
  )
  private let material = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
  private let fade = CAGradientLayer()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private var opened = false
  private var preview: UIView?
  private weak var closePrompt: UIAlertController?
  private var keepingDraft: Task<Void, Never>?
  private var savingToLeave: Task<Void, Never>?
  private var openingFile: Task<Void, Never>?
  private weak var delayAlert: UIAlertController?
  private weak var fileAlert: UIAlertController?
  private var reportedFailure: UUID?
  private var openingTimeout: Task<Void, Never>?
  private var keyboardFrame: CGRect = .null
  private var keyboardOverlap: CGRect {
    guard let screen = view.window?.windowScene?.screen, !keyboardFrame.isNull else { return .null }
    return view.convert(keyboardFrame, from: screen.coordinateSpace).intersection(view.bounds)
  }
  private var keyboard: Bool { !keyboardOverlap.isEmpty }
  private var restingBarHeight: CGFloat = 0
  private var previous: DocumentState?
  private var previousKeyboard = false
  private var insertInBar = false
  private var state: DocumentState? {
    guard opened, session.web.superview === surface, session.state?.path == requestedPath else { return nil }
    return session.state
  }
  private var immersive: Bool { session.focused || session.overlay || controls.canvas }
  override var prefersStatusBarHidden: Bool { immersive }
  override var prefersHomeIndicatorAutoHidden: Bool { immersive }
  override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge {
    immersive ? .bottom : []
  }
  var canLeave: Bool { !session.focused && !session.overlay && state?.dirty == false }
  // While a file is loading UIKit already offers Back. A completed edge
  // swipe cancels that read in didShow. Keep sidebar changes locked until
  // the editor has reported its draft state.
  var canSwipeBack: Bool {
    if !opened && openingFile != nil { return !session.focused && !session.overlay }
    return canLeave
  }

  init(_ session: Workbench, path: String, opening: UUID? = nil) {
    self.opening = opening
    self.session = session
    requestedPath = path
    super.init(nibName: nil, bundle: nil)
    title = path.components(separatedBy: "/").last
  }
  func follow(_ path: String) {
    if requestedPath != path {
      cancelOpening()
      reportedFailure = nil
      opened = false
      if isViewLoaded { watchOpen() }
    }
    requestedPath = path
    if isViewLoaded && session.web.superview !== surface {
      attach(opening: nil)
    }
    else {
      update()
    }
  }
  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func loadView() { view = surface }

  override func viewDidLoad() {
    super.viewDidLoad()
    surface.escape = { [weak self] in self?.escape() ?? false }
    view.backgroundColor = .systemBackground
    if #unavailable(iOS 26) {
      let style = UINavigationBarAppearance()
      style.configureWithTransparentBackground()
      navigationItem.standardAppearance = style
      navigationItem.scrollEdgeAppearance = style
      navigationItem.compactAppearance = style
      navigationItem.compactScrollEdgeAppearance = style
    }
    navigationItem.backButtonDisplayMode = .minimal
    material.isUserInteractionEnabled = false
    fade.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
    material.layer.mask = fade
    view.addSubview(material)
    view.addSubview(controls)
    controls.isHidden = true
    controls.documentDock = dock
    palette.isHidden = true
    palette.frame = controls.bounds
    palette.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    controls.addSubview(palette)
    controls.canvasLayout = { [weak palette, weak controls] area, back, exit, safe in
      palette?.place(in: area, back: back, exit: exit, safe: safe, hasMode: (controls?.views.count ?? 0) > 1)
    }
    palette.presentStyle = { [weak self] sheet in self?.present(sheet, animated: true) }
    palette.send = { [weak self] canvas, command, value in
      guard let self, !palette.isHidden, session.canvasTools?.scope == canvas.scope,
        session.canvasTools?.selection == canvas.selection, state?.surface == "canvas"
      else { return }
      var input = ["scope": canvas.scope.wire, "id": command, "path": session.path]
      input["selection"] = canvas.selection?.wire
      input["value"] = value
      session.run("canvas-tool", input)
    }
    documentTitle.showDetails = { [weak self] in self?.showStatus() }
    controls.clearObstructions = { [weak surface] target, area, edge in
      surface?.regions.clearOcclusions(target, within: area, fromTop: edge == .top) ?? target
    }
    controls.translatesAutoresizingMaskIntoConstraints = false
    let bottom = controls.bottomAnchor.constraint(equalTo: view.bottomAnchor)
    bottom.priority = .defaultHigh
    NSLayoutConstraint.activate([
      controls.topAnchor.constraint(equalTo: view.topAnchor),
      controls.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      controls.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      bottom,
    ])
    keyboardLimit = controls.bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor)
    view.addSubview(spinner)
    controls.action = { [weak self] id in
      if id == "back" {
        self?.close()
      }
      else {
        self?.session.send(id)
      }
    }
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(keyboardChanged),
      name: UIResponder.keyboardWillChangeFrameNotification,
      object: nil
    )
    attach(opening: opening)
  }

  override func didReceiveMemoryWarning() {
    super.didReceiveMemoryWarning()
    clearPreview()
  }

  func clearPreview() {
    preview?.removeFromSuperview()
    preview = nil
  }

  func prepareForLink(completion: @escaping @MainActor () -> Void) {
    let web = session.web
    guard web.superview === surface, state != nil else {
      completion()
      return
    }
    clearPreview()
    let preview = UIImageView()
    preview.contentMode = .topLeft
    self.preview = preview
    // Wait for the link menu to disappear before the workbench changes tabs.
    let configuration = WKSnapshotConfiguration()
    configuration.afterScreenUpdates = true
    web.takeSnapshot(with: configuration) { [weak preview] image, _ in
      preview?.image = image
      completion()
    }
  }

  func showLinkPreview() {
    let web = session.web
    // A cached editor from before the upgrade has no pre-navigation callback.
    // Keep the outgoing frame beneath the swipe in that case too.
    guard web.superview === surface, let page = preview ?? web.snapshotView(afterScreenUpdates: false) else { return }
    page.isUserInteractionEnabled = false
    page.accessibilityElementsHidden = true
    page.frame = web.frame
    page.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    page.clipsToBounds = true
    surface.insertSubview(page, belowSubview: web)
    preview = page
  }

  // The foreground editor owns the window's one live WebKit view. Move it
  // back only after UIKit commits the pop, never during an interactive swipe.
  func returnFromLink(in project: UUID) {
    guard session.web.superview !== surface else { return }
    guard let catalog = session.catalog, catalog.projectId == project else {
      showError("The original project is no longer available.")
      return
    }
    attach(opening: catalog.key)
  }

  private func attach(opening: UUID?) {
    opened = false
    previous = nil
    navigationItem.hidesBackButton = false
    navigationItem.leftBarButtonItem = nil
    navigationItem.rightBarButtonItems = nil
    controls.isHidden = true
    spinner.startAnimating()
    let web = session.web
    web.removeFromSuperview()
    view.insertSubview(web, at: 0)
    web.alpha = 0
    setContentScrollView(web.scrollView, for: .top)
    if #available(iOS 26, *) { web.scrollView.topEdgeEffect.style = .soft }
    session.presentationChanged = { [weak self] in self?.update() }
    watchOpen()
    guard let opening else {
      update()
      return
    }
    let path = requestedPath
    openingFile = Task { [weak self, session] in
      do {
        try await session.openFile(path, key: opening)
        self?.update()
      }
      catch {
        guard !Task.isCancelled, let self, requestedPath == path, !opened else { return }
        showError(error.localizedDescription)
      }
    }
  }

  func cancelOpening() {
    openingFile?.cancel()
    openingFile = nil
    openingTimeout?.cancel()
    spinner.stopAnimating()
    delayAlert?.dismiss(animated: false)
    fileAlert?.dismiss(animated: false)
    fileAlert = nil
  }

  private func watchOpen() {
    openingTimeout?.cancel()
    openingTimeout = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(20)) }
      catch { return }
      guard let self, !opened, navigationController?.topViewController === self else { return }
      let alert = UIAlertController(
        title: "Still opening this file",
        message: "This is taking longer than usual.",
        preferredStyle: .alert
      )
      alert.addAction(
        UIAlertAction(title: "Keep waiting", style: .cancel) { [weak self] _ in self?.watchOpen() }
      )
      alert.addAction(
        UIAlertAction(title: "Return to files", style: .default) { [weak self] _ in
          self?.navigationController?.popViewController(animated: true)
        }
      )
      delayAlert = alert
      present(alert, animated: true)
    }
  }

  func checkLinkedFile() {
    guard !opened, isViewLoaded, session.web.superview === surface,
      let catalog = session.catalog, catalog.route == session.path,
      catalog.failedPath == requestedPath, let message = catalog.openError,
      catalog.key != reportedFailure
    else { return }
    reportedFailure = catalog.key
    showError(message, link: catalog.key)
  }

  private func showError(_ text: String, link: UUID? = nil) {
    let path = requestedPath
    openingTimeout?.cancel()
    spinner.stopAnimating()
    clearPreview()
    // A fast failure can arrive during the push, or while the user is
    // deciding whether to finish an edge swipe. Only the final visible
    // controller can present the alert.
    if let transitionCoordinator,
      transitionCoordinator.animate(
        alongsideTransition: nil,
        completion: { [weak self] _ in self?.presentOpenFailure(text, path: path, link: link) }
      )
    {
      return
    }
    presentOpenFailure(text, path: path, link: link)
  }

  private func presentOpenFailure(_ text: String, path: String, link: UUID?) {
    guard navigationController?.topViewController === self, requestedPath == path,
      link == nil || (!opened && session.catalog?.key == link)
    else { return }
    if let delayAlert {
      self.delayAlert = nil
      delayAlert.dismiss(animated: false) { [weak self] in self?.presentOpenFailure(text, path: path, link: link) }
      return
    }
    guard fileAlert == nil else { return }
    let alert = UIAlertController(title: "Can’t open this file", message: text, preferredStyle: .alert)
    fileAlert = alert
    if link != nil {
      alert.addAction(
        UIAlertAction(title: "Retry file", style: .default) { [weak self] _ in
          guard let self, !opened, requestedPath == path, let catalog = session.catalog,
            catalog.route == session.path, catalog.failedPath == path
          else { return }
          fileAlert = nil
          spinner.startAnimating()
          watchOpen()
          session.run("files", ["action": "retry-link", "key": catalog.key.wire])
        }
      )
    }
    alert.addAction(
      UIAlertAction(title: "Return to files", style: .default) { [weak self] _ in
        guard let self, requestedPath == path, link == nil || !opened else { return }
        navigationController?.popViewController(animated: true)
      }
    )
    present(alert, animated: true)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    update()
  }

  @objc private func keyboardChanged(_ notification: Notification) {
    guard let screen = notification.object as? UIScreen, screen === view.window?.windowScene?.screen,
      let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
    else { return }
    keyboardFrame = frame
    update()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    guard session.web.superview === view else { return }
    // In Stage Manager the window can move relative to a stationary keyboard.
    if opened && previousKeyboard != keyboard { update() }
    if let keyboardLimit, keyboardLimit.isActive {
      // WebKit's accessory row can extend above the layout guide in landscape.
      let guide = view.keyboardLayoutGuide.layoutFrame
      let overlap = keyboardOverlap
      let docked = overlap.maxY >= view.bounds.maxY && guide.minY < view.safeAreaLayoutGuide.layoutFrame.maxY
      let offset = docked ? min(0, overlap.minY - guide.minY) : 0
      if keyboardLimit.constant != offset { keyboardLimit.constant = offset }
    }
    surface.refreshRegions()
    let regions = surface.regions
    let pane = regions.pane(in: view.bounds)
    controls.pane = pane
    controls.setNeedsLayout()
    // In a short landscape window the middle of the screen can be the only
    // visible line of text. Keep Insert beside the other native actions.
    let useBar = keyboard && state?.canInsert == true && controls.needsInsertInBar
    if useBar != insertInBar {
      insertInBar = useBar
      if let state {
        configure(state)
        controls.update()
      }
    }
    spinner.center = CGPoint(x: pane.midX, y: pane.midY)
    layoutViewport()
    guard let window = view.window, let bar = navigationController?.navigationBar, session.ready else { return }
    let physical = window.safeAreaInsets
    let safe = view.safeAreaInsets
    if !bar.isHidden && bar.bounds.height > 0 && bar.bounds.width > bar.bounds.height {
      restingBarHeight = bar.bounds.height
    }
    let resting = physical.top + max(restingBarHeight, traitCollection.verticalSizeClass == .compact ? 32 : 44)
    let editorTop = session.web.frame.minY
    // DOM scrolling leaves WKWebView's own scroll offset at zero. Keep the
    // status area legible even after UIKit has removed its navigation bar.
    let height = protectedHeight(physical: physical.top, resting: resting)
    material.isHidden = immersive || height <= 0
    material.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: height + 20)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fade.frame = material.bounds
    fade.locations = [0, NSNumber(value: Double(height / (height + 20))), 1]
    CATransaction.commit()
    let box: [String: Any] = [
      "top": max(0, safe.top - editorTop), "left": safe.left, "right": safe.right, "bottom": safe.bottom,
      "renderedKeyboard": keyboard && state?.surface == "document" && state?.sourceInput == false,
      "width": view.bounds.width, "height": view.bounds.height, "restingTop": editorTop > 0 ? 0 : resting,
      "regions": regions.wire,
      "safe": ["top": physical.top, "bottom": physical.bottom, "left": physical.left, "right": physical.right],
      "textScale": UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize / 17,
    ]
    session.layout(box)
  }

  // WebKit can scroll its outer UIScrollView *after* a rotation has
  // finished, even with no scrollable content. Only the nested document
  // scrolls in this short viewport. Leave zoom and normal scrolling alone.
  private func layoutViewport() {
    let web = session.web
    let frame = editorFrame
    web.frame = frame
    guard frame.minY > 0, !session.overlay else {
      viewportPan = nil
      return
    }
    let scroll = web.scrollView
    if viewportPan == nil {
      viewportPan = scroll.observe(\.contentOffset) { [weak self] _, _ in
        MainActor.assumeIsolated {
          self?.surface.setNeedsLayout()
        }
      }
    }
    if scroll.zoomScale == 1, scroll.contentOffset.y != 0 {
      scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: 0), animated: false)
    }
  }

  // The rendered document scrolls inside a frame. If the outer web view
  // extends behind a docked keyboard, WebKit can pan the entire page on
  // rotation and leave the caret under the navigation bar.
  private var editorFrame: CGRect {
    var frame = view.bounds
    let overlap = keyboardOverlap
    if state?.surface == "document", state?.sourceInput == false,
      !overlap.isEmpty, overlap.width == frame.width, overlap.maxY == frame.maxY,
      overlap.minY > frame.minY
    {
      frame.size.height = overlap.minY - frame.minY
      // There may only be room for one line in landscape. Keep the
      // editable viewport below the bar so WebKit can centre the caret
      // without moving the whole line behind the controls on a half-turn.
      if view.bounds.height <= 500, !immersive, let bar = navigationController?.navigationBar, !bar.isHidden {
        let top = bar.convert(bar.bounds, to: view).maxY
        if top > 0, top + 24 <= overlap.minY {
          frame.origin.y = top
          frame.size.height = max(42, overlap.minY - top)
        }
      }
    }
    return frame
  }

  private func protectedHeight(physical: CGFloat, resting: CGFloat) -> CGFloat {
    if session.scrolled && !keyboard { return physical }
    if #available(iOS 26, *) { return 0 }
    return resting
  }

  // A backAction on the editor can add a second, unlabeled Back button
  // when UIKit collapses the iPad sidebar. Only replace the standard item
  // while a draft or an open modal needs to intercept departure.
  private lazy var guardedBack: UIBarButtonItem = {
    UIBarButtonItem(label: "Back", symbol: "chevron.backward") { [weak self] _ in
      self?.close()
    }
  }()

  func cancelClose() {
    closePrompt?.dismiss(animated: false)
    closePrompt = nil
    keepingDraft?.cancel()
    keepingDraft = nil
    savingToLeave?.cancel()
    savingToLeave = nil
  }

  // Reserve Escape only for immersive layers. A press in an ordinary
  // document, text field or export dialog still belongs to WebKit.
  override var keyCommands: [UIKeyCommand]? {
    guard !keyboard, session.overlay || (session.focused && state != nil) else { return super.keyCommands }
    return [UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(dismissLayer))]
  }

  @objc private func dismissLayer() {
    guard session.focused || session.overlay else { return }
    _ = surface.accessibilityPerformEscape()
  }

  private func escape() -> Bool {
    guard navigationController?.topViewController === self, presentedViewController == nil,
      session.web.superview === surface, opened
    else { return false }
    if session.overlay {
      session.run("canvas-back", ["path": session.path])
      return true
    }
    guard state != nil else { return false }
    if session.focused {
      session.run("exit-focus", ["path": session.path])
      return true
    }
    if keyboard { return surface.endEditing(true) }
    close()
    return true
  }

  private func close() {
    // A modal web editor can temporarily withdraw the document commands.
    guard keepingDraft == nil, savingToLeave == nil, !opened || state != nil else { return }
    guard let state, state.dirty else {
      navigationController?.popViewController(animated: true)
      return
    }
    let dialog = UIAlertController(title: "Save changes before leaving?", message: nil, preferredStyle: .alert)
    dialog.addAction(UIAlertAction(title: "Keep editing", style: .cancel))
    let save = UIAlertAction(title: "Save and close", style: .default) { [weak self] _ in
      guard let self, navigationController?.topViewController === self,
        self.state?.scope == state.scope, self.state?.saveEnabled == true
      else { return }
      closePrompt = nil
      savingToLeave?.cancel()
      savingToLeave = Task { [weak self] in
        try? await Task.sleep(for: .seconds(8))
        // A later successful retry must never unexpectedly close the editor.
        guard !Task.isCancelled else { return }
        guard let self, self.state?.scope == state.scope, navigationController?.topViewController === self else {
          return
        }
        savingToLeave = nil
        (navigationController as? Navigation)?.showProblem(
          "The save hasn’t finished. Your file is still open. Check its status before leaving."
        )
      }
      session.send("save", scope: state.scope)
    }
    save.isEnabled = state.saveEnabled
    dialog.addAction(save)
    if let catalog = session.catalog, catalog.canKeepDraft == true {
      dialog.addAction(
        UIAlertAction(title: "Leave and keep draft", style: .default) { [weak self] _ in
          self?.keepDraftAndLeave(state, key: catalog.key)
        }
      )
    }
    closePrompt = dialog
    present(dialog, animated: true)
  }

  /// Keep the file open until the editor confirms this exact local write.
  /// A route change cancels the request's authority to pop any controller.
  private func keepDraftAndLeave(_ document: DocumentState, key: UUID) {
    guard let navigation = navigationController as? Navigation, navigation.topViewController === self,
      state?.scope == document.scope, session.catalog?.key == key
    else { return }
    closePrompt = nil
    session.web.endEditing(true)
    keepingDraft = Task { [weak self, weak navigation, session] in
      let problem: String?
      do {
        let result = try await session.request(
          "files",
          ["action": "keep-draft", "key": key.wire, "path": document.path],
          as: CommandResult.self
        )
        problem = result.ok ? nil : result.error ?? "Check available storage and try again."
      }
      catch { problem = error.localizedDescription }
      guard !Task.isCancelled, let self else { return }
      keepingDraft = nil
      guard let navigation, navigation.topViewController === self, state?.scope == document.scope else { return }
      if let problem {
        navigation.showProblem(problem, title: "Couldn’t keep the draft")
        return
      }
      navigation.popViewController(animated: true)
    }
  }

  func checkVersions() {
    guard let panel = versionsPanel else { return }
    guard state?.scope == versionsScope, session.catalog?.lifetime == versionsLifetime,
      session.catalog?.access != nil, state?.actions.contains(where: { $0.id == "versions" }) == true
    else {
      versionsPanel = nil
      panel.dismiss(animated: false)
      return
    }
  }

  private func update() {
    checkVersions()
    guard navigationController?.topViewController === self, session.web.superview === surface else { return }
    // The destination can announce its chrome before its route commits.
    // Never apply another note's title or actions to the return destination.
    if let announced = session.state, announced.path != requestedPath { return }
    if !opened, session.state?.path == requestedPath {
      openingTimeout?.cancel()
      delayAlert?.dismiss(animated: false)
      fileAlert?.dismiss(animated: false)
      openingFile = nil
      opened = true
      spinner.stopAnimating()
      session.web.alpha = 1
      clearPreview()
    }
    guard opened else {
      checkLinkedFile()
      return
    }
    // A linked file can reuse this controller. Only the original document
    // can confirm its save and complete the pending Back action.
    let route = WorkspaceRoute(path: session.path)
    if let state, route != visited, case .project(let project, let file?) = route, file == state.path {
      visited = route
      session.browsing.visit(project, file: file)
    }
    if previous?.scope != state?.scope { cancelClose() }
    if savingToLeave != nil, let state, !state.dirty {
      cancelClose()
      navigationController?.popViewController(animated: true)
      return
    }
    // A modal menu withdraws commands without changing the visible surface.
    // Keep the canvas edge to edge until the editor reports a different mode.
    if let state { controls.canvas = state.surface == "canvas" }
    let hidden = immersive || (session.scrolled && !keyboard)
    if let nav = navigationController, nav.isNavigationBarHidden != hidden {
      nav.setNavigationBarHidden(
        hidden,
        animated: nav.transitionCoordinator == nil && !UIAccessibility.isReduceMotionEnabled
      )
    }
    navigationController?.setNeedsStatusBarAppearanceUpdate()
    navigationController?.setNeedsUpdateOfHomeIndicatorAutoHidden()
    navigationController?.setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
    (navigationController as? Navigation)?.applyGesturePolicy()
    if #available(iOS 26, *) { session.web.scrollView.topEdgeEffect.isHidden = immersive }
    controls.fullScreen = session.focused || session.overlay
    palette.isHidden = !controls.canvas || controls.fullScreen || session.canvasTools == nil
    palette.apply(session.canvasTools)
    controls.available = state != nil && !session.overlay
    // Opening File actions can dismiss the iPad shortcut bar. Source has
    // its own keyboard controls, so keep the menu's presenting item in place.
    keyboardLimit?.isActive = keyboard && state?.sourceInput != true
    let keyboardChanged = keyboard != previousKeyboard
    previousKeyboard = keyboard
    if state != previous || keyboardChanged {
      previous = state
      // When a web panel owns dismissal, its own close action must be
      // the only way out. Do not leave an inert chevron behind the panel.
      navigationItem.hidesBackButton = state == nil
      navigationItem.leftBarButtonItem = state?.dirty == true ? guardedBack : nil
      if let state {
        configure(state)
      }
      else {
        navigationItem.rightBarButtonItems = nil
      }
    }
    controls.update()
    view.setNeedsLayout()
  }

  // UIKit moves the editor between two navigation bars as the split view
  // collapses and expands. The new bar can have the old items without their
  // controls, or regain visibility while a drawing is open.
  func splitLayoutChanged() {
    if state != nil {
      previous = nil
      navigationItem.leftBarButtonItem = nil
    }
    update()
  }

  private func showStatus() {
    guard let state, presentedViewController == nil else { return }
    var message = [state.status ?? "", state.statusDetail ?? ""]
    if state.dirty { message.append("This draft has changes that haven’t been saved yet.") }
    if session.catalog?.access?.online == false {
      message.append("Offline. Changes saved on this device will sync when you reconnect.")
    }
    let detail = UIAlertController(
      title: state.title,
      message: message.filter { !$0.isEmpty }.joined(separator: "\n"),
      preferredStyle: .actionSheet
    )
    if state.actions.contains(where: { $0.id == "sync" }) {
      let retry = state.status == "Not synced"
      detail.addAction(
        UIAlertAction(title: retry ? "Retry sync" : "Sync now", style: .default) { [weak self] _ in
          self?.session.send("sync", scope: state.scope)
        }
      )
    }
    if state.saveEnabled {
      detail.addAction(
        UIAlertAction(title: state.status == "Not saved" ? "Retry save" : "Save", style: .default) { [weak self] _ in
          self?.session.send("save", scope: state.scope)
        }
      )
    }
    detail.addAction(UIAlertAction(title: "Close", style: .cancel))
    detail.popoverPresentationController?.sourceView = documentTitle
    detail.popoverPresentationController?.sourceRect = documentTitle.bounds
    present(detail, animated: true)
  }

  private func configure(_ state: DocumentState) {
    title = state.title
    documentTitle.apply(state)
    navigationItem.titleView = documentTitle
    let choices = state.actions.filter { $0.id.hasPrefix("view:") }
    controls.views = choices.map { .init(id: $0.id, label: $0.label, selected: $0.checked == true) }
    controls.canInsert = false
    controls.typing = keyboard
    dock.send = { [weak self] id in self?.session.send(id, scope: state.scope) }
    controls.showSave = state.dirty
    controls.saveEnabled = state.saveEnabled
    var sharing: [UIMenuElement] = []
    var commands: [UIMenuElement] = state.actions.compactMap { item in
      guard item.id != "files" else { return nil }
      if item.id == "access" {
        sharing.append(
          UIAction(title: item.label, image: UIImage(systemName: "person.2")) { [weak self] _ in
            self?.session.send("access", scope: state.scope)
          }
        )
      }
      if item.id == "versions", let catalog = session.catalog, catalog.access != nil {
        return UIAction(title: item.label, image: UIImage(systemName: "clock.arrow.circlepath")) { [weak self] _ in
          guard let self, self.state?.scope == state.scope, presentedViewController == nil,
            let active = session.catalog, active.lifetime == catalog.lifetime, active.projectId == catalog.projectId,
            active.access != nil
          else { return }
          let panel = SavedVersions(workspace: session, document: state, catalog: active).controller()
          versionsPanel = panel
          versionsScope = state.scope
          versionsLifetime = active.lifetime
          present(panel, animated: true)
        }
      }
      if item.role == "export-document" {
        sharing.append(
          UIAction(
            title: "Share a copy",
            image: UIImage(systemName: "doc.on.doc"),
            attributes: item.disabled == true ? .disabled : []
          ) { [weak self] _ in
            self?.session.send(item.id, scope: state.scope)
          }
        )
      }
      var attributes: UIMenuElement.Attributes = []
      if item.disabled == true { attributes.insert(.disabled) }
      if item.destructive == true { attributes.insert(.destructive) }
      return UIAction(title: item.label, attributes: attributes, state: item.checked == true ? .on : .off) {
        [weak self] _ in
        self?.session.send(item.id, scope: state.scope)
      }
    }
    if let url = session.web.url.flatMap(session.site.shareable) {
      let shareLink = UIAction(
        title: "Share link",
        subtitle: "For people with access",
        image: UIImage(systemName: "link")
      ) { [weak self] _ in
        guard let self, self.state?.scope == state.scope, session.web.url.flatMap(session.site.shareable) == url else {
          return
        }
        let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = view
        share.popoverPresentationController?.sourceRect =
          controls.canvas
          ? CGRect(x: view.bounds.maxX - 52, y: 52, width: 1, height: 1)
          : dock.share.convert(dock.share.bounds, to: view)
        present(share, animated: true)
      }
      sharing.insert(shareLink, at: 0)
      if controls.canvas { commands.append(shareLink) }
    }
    if state.canInsert == true {
      commands.insert(
        UIAction(title: "Insert block", image: UIImage(systemName: "plus")) { [weak self] _ in
          self?.session.send("insert", scope: state.scope)
        },
        at: 0
      )
    }
    dock.apply(
      state,
      shareMenu: sharing.isEmpty ? nil : UIMenu(children: sharing),
      editing: keyboard,
      insertInBar: insertInBar
    )
    if let newWindow = (navigationController as? Navigation)?.newWindowAction { commands.append(newWindow) }
    let menu = UIMenu(title: state.status ?? "", children: commands)
    controls.fileMenu = menu
    // Loading and save status can change while UIKit is presenting this menu.
    // Keep the anchor in the bar and refresh both the menu and its overflow copy.
    fileActions.updateMenu(menu)
    fileActions.isEnabled = state.loading != true
    var items = [fileActions]
    if insertInBar, state.canInsert == true {
      let insert = UIBarButtonItem(label: "Insert block", symbol: "plus") { [weak self] _ in
        self?.session.send("insert", scope: state.scope)
      }
      items.append(insert)
    }
    let editingRendered = keyboard && state.sourceInput != true
    if insertInBar && state.editingHistory == true {
      for (command, image) in [("undo", "arrow.uturn.backward"), ("redo", "arrow.uturn.forward")] {
        items.append(
          UIBarButtonItem(label: command.capitalized, symbol: image) { [weak self] _ in
            self?.session.send(command, scope: state.scope)
          }
        )
      }
    }
    if state.dirty {
      let save = UIBarButtonItem(label: "Save", symbol: "checkmark", enabled: state.saveEnabled) { [weak self] _ in
        self?.session.send("save", scope: state.scope)
      }
      items.insert(save, at: 0)
    }
    // WebKit provides Done above the phone keyboard. On iPad dismiss the
    // editor too, since the system key alone leaves the shortcut row up.
    if editingRendered && traitCollection.userInterfaceIdiom == .pad {
      let dismiss = UIBarButtonItem(label: "Hide keyboard", symbol: "keyboard.chevron.compact.down") { [weak self] _ in
        self?.view.endEditing(true)
      }
      items.insert(dismiss, at: 0)
    }
    navigationItem.rightBarButtonItems = items
  }
}
