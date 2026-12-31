import SafariServices
import UIKit
import WebKit
import WorkspaceKit

enum WorkspaceFailure: LocalizedError {
  case configuration, unavailable
  case message(String)

  var errorDescription: String? {
    switch self {
    case .configuration: "The workspace address or application resources are missing."
    case .unavailable: "The workspace changed. Close any open menus and try again."
    case .message(let message): message
    }
  }
}

/// One persistent website store and one live editor per scene. UIKit owns the navigation stack.
final class Workbench: NSObject, WKScriptMessageHandler {
  let site: WorkspaceSite
  let authHost: String
  let web: WKWebView
  let journal = RecoveryJournal(database: URL.documentsDirectory.appending(path: "SQLite/ExpoSQLiteStorage"))
  weak var navigation: Navigation?
  let browsing = BrowsingHistory()
  var presentationChanged: (() -> Void)?
  private(set) var state: DocumentState?
  private(set) var canvasTools: CanvasTools?
  private(set) var catalog: Catalog?
  private(set) var projectStatus: ProjectStatus?
  private(set) var display: DisplayState?
  private(set) var source: Source?
  private(set) var focused = false
  private(set) var scrolled = false
  private(set) var overlay = false
  private(set) var path = ""
  // WKWebView.url can be nil after a failed first request. Keep the validated
  // destination in this window only, until WebKit commits the document.
  private var pendingStart: (url: URL, request: WKNavigation?)?
  private var retryOnForeground = false
  private var restart = EditorRestart()
  private var insertRequest: UUID?
  private var lastGeometry = NSDictionary()
  private let exports = Exports()
  private let authentication = WebAuthentication()
  var ready: Bool { !path.isEmpty }

  init(bundle: Bundle) throws {
    guard let host = bundle.object(forInfoDictionaryKey: "WorkspaceHost") as? String,
      let publicHost = bundle.object(forInfoDictionaryKey: "PublicWorkspaceHost") as? String,
      let port = bundle.object(forInfoDictionaryKey: "WorkspacePort") as? String,
      let types = bundle.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]],
      let schemes = types.first?["CFBundleURLSchemes"] as? [String], let appScheme = schemes.first,
      let number = Int(port),
      let site = WorkspaceSite(host: host, port: number, appScheme: appScheme, publicHost: publicHost),
      let auth = bundle.object(forInfoDictionaryKey: "AuthHost") as? String,
      let scriptURL = bundle.url(forResource: "Workspace", withExtension: "js")
    else { throw WorkspaceFailure.configuration }
    #if DEBUG && GUEST_FIXTURE
      guard bundle.bundleIdentifier == "ing.elaborat.mobile.SwiftQA", site.host == "localhost", site.port == 48475
      else {
        throw WorkspaceFailure.configuration
      }
      self.site = .guestFixture
    #else
      self.site = site
    #endif
    authHost = auth
    let script = try String(contentsOf: scriptURL, encoding: .utf8)
      .replacingOccurrences(of: "__WORKSPACE_ORIGIN__", with: self.site.origin)
    let config = WKWebViewConfiguration()
    config.applicationNameForUserAgent = "ElaboratingMobile/1 Swift"
    config.allowsInlineMediaPlayback = true
    config.websiteDataStore = .default()
    config.limitsNavigationsToAppBoundDomains = true
    let channel = Channel()
    config.userContentController.add(channel, name: "workspace")
    config.userContentController.addScriptMessageHandler(channel, contentWorld: .page, name: "blockPicker")
    config.userContentController.addScriptMessageHandler(channel, contentWorld: .page, name: "linkPreview")
    config.userContentController.addUserScript(
      WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    )
    web = WKWebView(frame: .zero, configuration: config)
    super.init()
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(transparencyChanged),
      name: UIAccessibility.reduceTransparencyStatusDidChangeNotification,
      object: nil
    )
    channel.destination = self
    web.navigationDelegate = self
    web.uiDelegate = self
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.scrollView.bounces = false
    web.scrollView.keyboardDismissMode = .interactive
    web.allowsBackForwardNavigationGestures = false
    web.isOpaque = false
    web.backgroundColor = .systemBackground
  }

  private final class Channel: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    weak var destination: Workbench?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      destination?.userContentController(controller, didReceive: message)
    }

    func userContentController(
      _ controller: WKUserContentController,
      didReceive message: WKScriptMessage,
      replyHandler: @escaping @MainActor (Any?, String?) -> Void
    ) {
      guard let destination, message.webView === destination.web, destination.trusted(message.frameInfo) else {
        replyHandler(nil, nil)
        return
      }
      if message.name == "linkPreview" {
        guard message.body as? String == destination.path,
          let editor = destination.navigation?.topViewController as? Editor
        else {
          replyHandler(nil, nil)
          return
        }
        editor.prepareForLink { replyHandler(nil, nil) }
        return
      }
      guard let data = try? JSONSerialization.data(withJSONObject: message.body, options: [.fragmentsAllowed]),
        data.count < 1_048_576, let options = try? JSONDecoder().decode(BlockOptions.self, from: data),
        options.valid, destination.insertRequest == options.request
      else {
        replyHandler(nil, "Couldn’t open the block picker. Please try again.")
        return
      }
      destination.insertRequest = nil
      destination.present(options, reply: replyHandler)
    }
  }

  private func present(_ options: BlockOptions, reply: @escaping @MainActor (Any?, String?) -> Void) {
    guard state?.scope == options.scope, state?.canInsert == true,
      let navigation, navigation.presentedViewController == nil,
      let editor = navigation.topViewController as? Editor, editor.viewIfLoaded?.window != nil
    else {
      reply(nil, nil)
      return
    }
    var answered = false
    let largeText = editor.traitCollection.preferredContentSizeCategory.isAccessibilityCategory
    let sheet = options.sheet(largeText: largeText) { [weak self, weak editor] choice in
      guard !answered else { return }
      answered = true
      guard let self, let editor, self.navigation?.topViewController === editor, self.state?.scope == options.scope,
        self.state?.canInsert == true
      else {
        reply(nil, nil)
        return
      }
      reply(choice, nil)
    }
    web.endEditing(true)
    navigation.present(sheet, animated: true)
  }

  @objc private func transparencyChanged() {
    run("transparency", ["reduced": UIAccessibility.isReduceTransparencyEnabled])
  }

  func start(at url: URL?) {
    retryOnForeground = false
    let target = url.flatMap(site.incoming) ?? site.home
    pendingStart = (target, web.load(URLRequest(url: target)))
  }

  var canReturnToProjects: Bool {
    guard let target = pendingStart?.url else { return false }
    return site.recoveryDestination(path: target.path(percentEncoded: true)) != site.home
  }

  func retryStart() {
    start(at: pendingStart?.url ?? web.url)
  }

  func enterForeground() {
    if retryOnForeground {
      retryStoppedEditor()
    }
    else {
      run("lifecycle", ["active": true])
    }
  }

  private func retryStoppedEditor() {
    restart.didResume()
    navigation?.retryStart()
  }

  func navigate(to url: URL) {
    guard site.owns(url) else { return }
    if !ready {
      start(at: url)
      return
    }
    run("navigate", ["action": "open", "url": url.absoluteString])
  }

  func send(_ id: String, scope: UUID? = nil) {
    guard let state, scope == nil || state.scope == scope else { return }
    var command = ["scope": state.scope.wire, "id": id]
    if id == "insert" {
      guard state.canInsert == true else { return }
      let request = UUID()
      insertRequest = request
      command["request"] = request.wire
    }
    run("editor", command)
  }

  func layout(_ geometry: [String: Any]) {
    guard ready, !lastGeometry.isEqual(to: geometry) else { return }
    lastGeometry = geometry as NSDictionary
    run("geometry", geometry)
  }

  func run(_ operation: String, _ input: [String: Any] = [:]) {
    guard ready else { return }
    web.callAsyncJavaScript(
      "return await window.workspaceHost.run(operation, input)",
      arguments: ["operation": operation, "input": input],
      in: nil,
      in: .page
    ) { [weak self] result in
      if operation == "navigate", (try? result.get() as? Bool) != true {
        let reason = "The workspace couldn’t navigate. Check for unsaved changes and try again."
        if let raw = input["request"] as? String, let id = UUID(uuidString: raw) {
          self?.navigation?.departureRefused(id, reason: reason)
        }
        else {
          self?.navigation?.showProblem(reason)
        }
      }
    }
  }

  func request<Reply: Decodable>(_ operation: String, _ input: [String: Any], as type: Reply.Type) async throws -> Reply
  {
    try Task.checkCancellation()
    guard let url = web.url, site.owns(url),
      let raw = try await web.callAsyncJavaScript(
        "return JSON.stringify(await window.workspaceHost.run(operation, input))",
        arguments: ["operation": operation, "input": input],
        in: nil,
        contentWorld: .page
      ) as? String,
      raw != "null", raw.utf8.count <= 2_000_000
    else { throw WorkspaceFailure.unavailable }
    try Task.checkCancellation()
    return try JSONDecoder().decode(type, from: Data(raw.utf8))
  }

  func openFile(_ path: String, key: UUID) async throws {
    let id = UUID().wire
    try await withTaskCancellationHandler {
      let reply = try await request(
        "files",
        ["action": "open", "key": key.wire, "path": path, "request": id],
        as: CommandResult.self
      )
      guard reply.ok else { throw WorkspaceFailure.message(reply.error ?? "This file couldn’t be opened.") }
    } onCancel: {
      Task { @MainActor [weak self] in
        self?.run("files", ["action": "cancel-open", "key": key.wire, "request": id])
      }
    }
  }

  func command(_ operation: String, scope: UUID, _ input: [String: Any]) async throws -> CommandResult {
    var values = input
    values["scope"] = scope.wire
    if values["id"] == nil { values["id"] = UUID().wire }
    let result = try await request(operation, values, as: CommandResult.self)
    guard result.ok else { throw WorkspaceFailure.message(result.error ?? "Try again.") }
    return result
  }

  private func trusted(_ frame: WKFrameInfo) -> Bool {
    let origin = frame.securityOrigin
    return frame.isMainFrame && origin.protocol == site.home.scheme && origin.host == site.host
      && (origin.port == site.port || (origin.port == 0 && site.port == 443))
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.webView === web, trusted(message.frameInfo),
      let body = message.body as? [String: Any], let name = body["event"] as? String,
      let route = body["path"] as? String, route.utf8.count <= 8192,
      let value = body["data"]
    else { return }
    func read<T: Decodable>(_ type: T.Type) throws -> T {
      let data = try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
      guard data.count < 1_048_576 else { throw WorkspaceFailure.unavailable }
      return try JSONDecoder().decode(type, from: data)
    }
    do {
      switch name {
      case "web-only":
        path = route
        navigation?.showWebOnly()
      case "route":
        // A cold link, a search result or a simultaneous open can bypass
        // the project list. Check ownership again before attaching the editor.
        if let id = WorkspaceRoute(path: route).projectId,
          navigation?.showOpenProject(id, document: URL(string: site.origin + route)) == true
        {
          web.isUserInteractionEnabled = false
          navigate(to: site.home)
          return
        }
        web.isUserInteractionEnabled = true
        let followsLink = body["from"] as? String == path && route != path
        if route != path {
          navigation?.cancelDiscussionLink()
          let project = WorkspaceRoute(path: route).projectId
          if project != projectStatus?.projectId { projectStatus = nil }
          if project != WorkspaceRoute(path: path).projectId { browsing.select(origin: site.origin, account: nil) }
          catalog = nil
          source = nil
          canvasTools = nil
          state = nil
          scrolled = false
          focused = false
          overlay = false
          path = route
        }
        navigation?.routeChanged(route, category: value as? Bool == true, followsLink: followsLink)
      case "appearance":
        let mode = value as? String
        web.window?.overrideUserInterfaceStyle = mode == "dark" ? .dark : mode == "light" ? .light : .unspecified
      case "display-state":
        let available = display != nil
        display = try read(DisplayState.self)
        if !available { navigation?.preferencesAvailable() }
      case "export-invalidated":
        exports.invalidate()
        navigation?.clearPreviews()
        navigation?.cancelDiscussionLink()
        navigation?.comments.clear()
        browsing.select(origin: site.origin, account: nil)
      case "departure-refused" where route == path:
        guard let result = value as? [String: Any], let raw = result["request"] as? String,
          let id = UUID(uuidString: raw), let reason = result["reason"] as? String
        else { return }
        navigation?.departureRefused(id, reason: String(reason.prefix(2000)))
      case "comment" where route == path:
        if let navigation { navigation.comments.apply(try read(Discussion?.self), in: navigation) }
      case "forget-account":
        if let partition = value as? String { forget(partition) }
      case "library-state" where route == "/" && route == path:
        navigation?.libraryChanged(try read(LibraryPage?.self))
      case "project-status" where route == path:
        let status = try read(ProjectStatus.self)
        guard WorkspaceRoute(path: route).projectId == status.projectId else { return }
        projectStatus = status
        navigation?.statusChanged(status)
      case "catalog" where route == path:
        let next = try read(Catalog?.self)
        guard next?.route == route || next == nil else { return }
        if let next, next.projectId == WorkspaceRoute(path: route).projectId, let account = next.profile {
          let previous = browsing.identity
          browsing.select(origin: site.origin, account: account)
          if previous != browsing.identity {
            browsing.visit(next.projectId, file: state?.path)
            if previous != nil { navigation?.cancelDiscussionLink() }
          }
        }
        catalog = next
        navigation?.catalogChanged(next)
      case "source" where route == path:
        source = try read(Source?.self)
        navigation?.sourceChanged(source)
      case "file-saved" where route == path:
        if case .project(let id, let file?) = WorkspaceRoute(path: path), value as? String == file {
          browsing.visit(id, file: file, saved: true)
        }
      case "canvas-tools" where route == path:
        canvasTools = try read(CanvasTools?.self)
        presentationChanged?()
      case "chrome-state" where route == path:
        state = try read(DocumentState?.self)
        presentationChanged?()
      case "chrome-focus", "chrome-scroll", "canvas-overlay":
        guard route == path else { return }
        if name == "chrome-focus" { focused = value as? Bool == true }
        if name == "chrome-scroll" { scrolled = value as? Bool == true }
        if name == "canvas-overlay" { overlay = (value as? [String: Any])?["open"] as? Bool == true }
        presentationChanged?()
      default: break
      }
    }
    catch { navigation?.showProblem("The workspace sent an unreadable update. Reload to try again.") }
  }

  private func forget(_ partition: String) {
    guard partition.utf8.count <= 2048,
      let values = try? JSONDecoder().decode([String].self, from: Data(partition.utf8)),
      values.count == 2, values[0] == "https://" + authHost, UUID(uuidString: values[1]) != nil
    else { return }
    browsing.forget(origin: site.origin, user: values[1])
    Task {
      do {
        try await journal.forget(origin: site.origin, partition: partition)
        run("forget", ["partition": partition])
      }
      catch {
        navigation?.showProblem("Couldn’t remove the old local drafts. The app will try again on the next launch.")
      }
    }
  }
}

extension Workbench: WKNavigationDelegate {
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    if let target = action.targetFrame, !target.isMainFrame { return .allow }
    guard let url = action.request.url else { return .cancel }
    if action.shouldPerformDownload, trusted(action.sourceFrame),
      url.absoluteString.hasPrefix("blob:" + site.origin + "/")
    {
      return .download
    }
    if site.owns(url) {
      if action.targetFrame == nil {
        navigate(to: url)
        return .cancel
      }
      return .allow
    }
    guard action.sourceFrame.isMainFrame, url.user == nil, url.password == nil else { return .cancel }
    if site.isAuthorization(url, authHost: authHost), let window = web.window {
      authentication.start(url, site: site, in: window) { [weak self] result in
        switch result {
        case .success(let callback): self?.navigate(to: callback)
        case .failure(let error): self?.navigation?.showProblem(error.localizedDescription)
        }
      }
    }
    else if action.navigationType == .linkActivated || action.targetFrame == nil {
      switch url.scheme?.lowercased() {
      case "http", "https":
        guard let host = url.host, !host.isEmpty, let navigation,
          navigation.presentedViewController == nil
        else { return .cancel }
        if let link = site.incoming(url) {
          navigation.open(link)
        }
        else {
          navigation.present(SFSafariViewController(url: url), animated: !UIAccessibility.isReduceMotionEnabled)
        }
      case "mailto", "tel":
        await UIApplication.shared.open(url)
      default: break
      }
    }
    return .cancel
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy
  {
    // A server error can look like an old editor with no native bridge.
    // Keep the native retry screen instead of committing a maintenance page.
    guard response.isForMainFrame, pendingStart != nil,
      let http = response.response as? HTTPURLResponse, (500...599).contains(http.statusCode)
    else { return .allow }
    // WebKit also reports a cancelled response as a failed navigation.
    pendingStart?.request = nil
    navigation?.loadingFailed("The workspace is temporarily unavailable.")
    return .cancel
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    guard let navigation else {
      download.cancel { _ in }
      return
    }
    exports.start(download, presenter: navigation)
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    pendingStart = nil
    resetDocument()
  }

  private func resetDocument() {
    navigation?.cancelDiscussionLink()
    path = ""
    browsing.select(origin: site.origin, account: nil)
    insertRequest = nil
    web.isUserInteractionEnabled = true
    focused = false
    overlay = false
    scrolled = false
    display = nil
    projectStatus = nil
    catalog = nil
    source = nil
    canvasTools = nil
    state = nil
    exports.invalidate()
    lastGeometry = NSDictionary()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    transparencyChanged()
    run("probe")
    self.navigation?.webLoaded()
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error)
  {
    if let pendingStart, pendingStart.request !== navigation { return }
    guard (error as NSError).code != NSURLErrorCancelled else { return }
    self.navigation?.loadingFailed(error.localizedDescription)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
    self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    // WebKit can clear its URL on termination. The last route contains the
    // encoded document path but no account callback parameters.
    let destination = pendingStart?.url ?? site.recoveryDestination(path: path)
    // A clean reader can resume silently. Never hide possible loss of live
    // edits, repeat an account callback or loop on a crashing document.
    let background = web.window?.windowScene?.activationState == .background
    let resume = restart.canResume(
      committedContent: pendingStart == nil && destination != site.home,
      dirty: state?.dirty
    )
    pendingStart = (destination, nil)
    retryOnForeground = false
    resetDocument()
    guard navigation?.editorStopped(canResume: resume) == true else { return }
    if background {
      retryOnForeground = true
    }
    else {
      retryStoppedEditor()
    }
  }
}
