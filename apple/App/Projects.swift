import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WorkspaceKit

/// The library owns its category, query and scroll position across pushes. Web commands expire on departure.
final class Projects: UIViewController, UISearchBarDelegate {
  private enum Item {
    case project(LibraryPage.Row)
    case file(LibraryPage.Row, String)
    case message(String)
    case more, create, retry, openProjects, importFiles
    case copyComment(String)
  }

  private struct Section {
    let name: String
    let items: [Item]
    var folds = false
    var sortable = false
  }

  private let workspace: Workbench
  private var history: BrowsingHistory { workspace.browsing }
  private var navigation: Navigation? { workspace.navigation }
  private let table = UITableView(frame: .zero, style: .insetGrouped)
  private let search = UISearchBar()
  private let scopes = UISegmentedControl(items: ["Projects", "All files"])
  private let loading = UIActivityIndicatorView(style: .medium)
  private var corners: BrowserControls?
  private var welcome: UIHostingController<SignIn>?
  private var page: LibraryPage?
  private var sections: [Section] = []
  private var rows: [LibraryPage.Row] = [] { didSet { orderedRows = nil } }
  private var orderedRows: (order: BrowserOrder, sorted: [LibraryPage.Row])?
  private var request: Task<Void, Never>?
  private var reading: Task<Void, Never>?
  private var finding: Task<Void, Never>?
  private var results: LibraryPage.Results?
  private var failure: String?
  private var category: UUID?
  private var searching = false
  private var query: String { searching ? search.text ?? "" : "" }
  private var inFiles: Bool { searching && scopes.selectedSegmentIndex == 1 }
  var importScope: UUID?
  private var pendingOffset: Int?
  private var unfilteredPosition: CGFloat?

  init(_ workspace: Workbench) {
    self.workspace = workspace
    super.init(nibName: nil, bundle: nil)
    title = "Projects"
    navigationItem.hidesBackButton = true
    navigationItem.backButtonDisplayMode = .minimal
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    table.frame = view.bounds
    table.autoresizingMask = [.flexibleHeight, .flexibleWidth]
    table.dataSource = self
    table.delegate = self
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(favouritesChanged),
      name: BrowsingHistory.favouritesChanged,
      object: nil
    )
    table.accessibilityLabel = "Projects"
    table.keyboardDismissMode = .onDrag
    table.backgroundView = loading
    table.sectionHeaderTopPadding = 0
    view.addSubview(table)
    loading.startAnimating()
    let controls = BrowserControls(in: view, table: table, searchLabel: "Search projects", createLabel: "New project")
    controls.isHidden = true
    controls.create.addAction(UIAction { [weak self] _ in self?.prompt(create: true) }, for: .touchUpInside)
    controls.search.addAction(UIAction { [weak self] _ in self?.startSearch() }, for: .touchUpInside)
    corners = controls
    scopes.selectedSegmentIndex = 0
    scopes.addAction(UIAction { [weak self] _ in self?.queryChanged() }, for: .valueChanged)
    search.delegate = self
    search.searchBarStyle = .minimal
    search.autocorrectionType = .no
    search.autocapitalizationType = .none
    setContentScrollView(table, for: .top)
  }

  @objc private func favouritesChanged(_ notification: Notification) {
    guard let identity = notification.object as? UUID, identity == history.identity, viewIfLoaded?.window != nil else {
      return
    }
    orderedRows = nil
    render()
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    orderedRows = nil
    if page?.kind == .account { render() }
  }

  func prepareForColumnChange() { search.resignFirstResponder() }

  func reset() {
    request?.cancel()
    reading?.cancel()
    finding?.cancel()
    request = nil
    importScope = nil
    reading = nil
    finding = nil
    results = nil
    category = nil
    failure = nil
    pendingOffset = nil
    page = nil
    sections = []
    rows = []
    searching = false
    search.text = ""
    scopes.selectedSegmentIndex = 0
    unfilteredPosition = nil
    title = "Projects"
    navigationItem.titleView = nil
    navigationItem.leftBarButtonItem = nil
    navigationItem.rightBarButtonItems = []
    navigationItem.prompt = nil
    corners?.isHidden = true
    removeWelcome()
    table.tableHeaderView = nil
    table.reloadData()
    loading.startAnimating()
  }

  func showLoadingProblem(_ message: String, comment: String? = nil) {
    guard page == nil else { return }
    loading.stopAnimating()
    var items: [Item] = [.message(message)]
    if let comment { items.append(.copyComment(comment)) }
    items.append(.retry)
    if workspace.canReturnToProjects { items.append(.openProjects) }
    sections = [Section(name: "", items: items)]
    table.reloadData()
  }

  func apply(_ next: LibraryPage) {
    loadViewIfNeeded()
    if page?.identity != next.identity || page?.kind != next.kind || page?.profile != next.profile {
      reset()
    }
    let old = page
    page = next
    if old?.scope != next.scope {
      request?.cancel()
      request = nil
      pendingOffset = nil
    }
    if old?.profile != next.profile || old?.identity != next.identity || old == nil
      || (next.profile != nil && history.identity == nil)
    {
      history.select(origin: workspace.site.origin, account: next.profile)
    }
    if next.kind == .guest {
      loading.stopAnimating()
      showWelcome(next)
      return
    }
    if let category, next.categories?.contains(where: { $0.id == category }) != true { self.category = nil }
    navigationItem.prompt = next.offline ? "Offline" : nil
    refreshActions()
    if !next.loaded && next.error == nil && next.rows.isEmpty { return }
    loading.stopAnimating()
    if next.snapshot != nil {
      if old?.snapshot != next.snapshot || old?.scope != next.scope
        || old?.categories?.map(\.name) != next.categories?.map(\.name)
      {
        readProjects(next)
      }
    }
    else {
      // Earlier workbenches only offer one page per command.
      if next.offset == 0 {
        rows = next.rows
      }
      else if rows.count >= next.offset {
        rows = Array(rows.prefix(next.offset)) + next.rows
      }
      else {
        fetchLegacyPage(next, offset: 0)
      }
      pendingOffset = nil
    }
    render()
  }

  private func readProjects(_ next: LibraryPage) {
    guard let snapshot = next.snapshot else { return }
    reading?.cancel()
    failure = nil
    reading = nil
    rows = next.rows
    if inFiles { queryChanged(keepingPosition: true) }
    guard next.rows.count < next.total else { return }
    reading = Task { [weak self, workspace] in
      var offset = next.rows.count
      do {
        while offset < next.total {
          let result = try await workspace.request(
            "library",
            [
              "id": UUID().wire, "scope": next.scope.wire, "action": "read",
              "snapshot": snapshot.wire, "offset": offset,
            ],
            as: LibraryPage.Results.self
          )
          guard !Task.isCancelled, let self, page?.scope == next.scope, page?.snapshot == snapshot else { return }
          guard result.ok, let batch = result.rows, !batch.isEmpty, batch.count <= next.total - offset
          else { throw WorkspaceFailure.unavailable }
          rows.append(contentsOf: batch)
          offset += batch.count
          if offset < next.total { render() }
        }
      }
      catch {
        guard !Task.isCancelled, self?.page?.snapshot == snapshot else { return }
        self?.failure = "Some projects couldn’t load. Try again."
      }
      self?.reading = nil
      self?.render()
    }
  }

  private func fetchLegacyPage(_ page: LibraryPage, offset: Int) {
    guard pendingOffset == nil, page.snapshot == nil else { return }
    pendingOffset = offset
    reading = Task { [weak self, workspace] in
      do {
        _ = try await workspace.command(
          "library",
          scope: page.scope,
          ["action": "search", "query": "", "offset": offset]
        )
      }
      catch {
        guard !Task.isCancelled, self?.page?.scope == page.scope else { return }
        self?.pendingOffset = nil
        self?.failure = error.localizedDescription
        self?.render()
      }
    }
  }

  private func showWelcome(_ page: LibraryPage) {
    title = nil
    table.isHidden = true
    refreshActions()
    let content = SignIn(methods: page.methods) { [weak self, workspace] request in
      guard self?.page?.scope == page.scope else { throw WorkspaceFailure.unavailable }
      if request.action == .local, let id = UUID(uuidString: WorkspaceSite.localProject),
        self?.navigation?.showOpenProject(id) == true
      {
        return
      }
      _ = try await workspace.command("library", scope: page.scope, request.command)
    }
    if let welcome {
      welcome.rootView = content
      return
    }
    let host = UIHostingController(rootView: content)
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
    welcome = host
  }

  private func removeWelcome() {
    welcome?.willMove(toParent: nil)
    welcome?.view.removeFromSuperview()
    welcome?.removeFromParent()
    welcome = nil
    table.isHidden = false
  }

  private func startSearch() {
    guard !searching else { return }
    unfilteredPosition = table.contentOffset.y
    searching = true
    navigationItem.titleView = search
    navigationItem.leftBarButtonItem = nil
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      systemItem: .cancel,
      primaryAction: UIAction { [weak self] _ in
        self?.endSearch()
      }
    )
    if page?.snapshot != nil {
      let frame = UIView(frame: CGRect(x: 0, y: 0, width: table.bounds.width, height: 50))
      scopes.frame = frame.bounds.insetBy(dx: 18, dy: 8)
      scopes.autoresizingMask = .flexibleWidth
      frame.addSubview(scopes)
      table.tableHeaderView = frame
    }
    queryChanged()
    navigationController?.navigationBar.layoutIfNeeded()
    search.becomeFirstResponder()
  }

  private func endSearch() {
    search.resignFirstResponder()
    cancelSearch()
    results = nil
    searching = false
    search.text = ""
    table.tableHeaderView = nil
    scopes.selectedSegmentIndex = 0
    refreshActions()
    render()
    if let unfilteredPosition { table.contentOffset.y = unfilteredPosition }
    unfilteredPosition = nil
  }

  func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) { queryChanged() }
  func searchBarSearchButtonClicked(_ searchBar: UISearchBar) { searchBar.resignFirstResponder() }

  private func cancelSearch() {
    guard let finding else { return }
    finding.cancel()
    self.finding = nil
    if let page, page.snapshot != nil {
      workspace.run("library", ["action": "cancel-find", "scope": page.scope.wire, "id": UUID().wire])
    }
  }

  private var hasUsableFileResults: Bool {
    guard let results, results.ok, results.warning == nil, let files = results.files, !files.isEmpty else {
      return false
    }
    let allowed = allowedProjects
    return files.contains { allowed[$0.projectId] != nil }
  }

  private func queryChanged(keepingPosition: Bool = false) {
    cancelSearch()
    // A previous answer can keep the list stable only while a hit is still visible.
    if !keepingPosition || !hasUsableFileResults { results = nil }
    let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
    search.placeholder = inFiles ? "Search all files" : "Search projects"
    render()
    if !keepingPosition { table.setContentOffset(CGPoint(x: 0, y: -table.adjustedContentInset.top), animated: false) }
    guard let page, inFiles, !text.isEmpty, searchLimitNotice(for: text) == nil else { return }
    finding = Task { [weak self, workspace] in
      defer { if !Task.isCancelled { self?.finding = nil } }
      do {
        try await Task.sleep(for: .milliseconds(250))
        let result = try await workspace.request(
          "library",
          [
            "id": UUID().wire, "scope": page.scope.wire, "action": "find", "query": text,
          ],
          as: LibraryPage.Results.self
        )
        guard !Task.isCancelled, self?.page?.scope == page.scope else { return }
        self?.results = result
        self?.render()
      }
      catch {
        guard !Task.isCancelled, self?.page?.scope == page.scope else { return }
        self?.results = LibraryPage.Results(
          ok: false,
          error: error.localizedDescription,
          warning: nil,
          rows: nil,
          files: nil
        )
        self?.render()
      }
    }
  }

  func refreshActions() {
    guard let page, !searching else { return }
    var actions: [UIMenuElement] = []
    if page.kind == .account {
      let categories = page.categories ?? []
      let name = categories.first { $0.id == category }?.name ?? "All projects"
      title = name
      var titleStyle = UIButton.Configuration.plain()
      titleStyle.title = name
      titleStyle.image = UIImage(
        systemName: "chevron.down",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .bold)
      )
      titleStyle.imagePlacement = .trailing
      titleStyle.imagePadding = 5
      titleStyle.titleLineBreakMode = .byTruncatingTail
      titleStyle.titleTextAttributesTransformer = .init { input in
        var output = input
        output.font = .preferredFont(forTextStyle: .headline)
        return output
      }
      let heading = UIButton(configuration: titleStyle)
      heading.tintColor = .label
      heading.accessibilityLabel = name
      heading.accessibilityHint = "Filter projects by category"
      heading.showsMenuAsPrimaryAction = true
      let all = UIAction(title: "All projects", state: category == nil ? .on : .off) { [weak self] _ in
        self?.select(nil)
      }
      heading.menu = UIMenu(
        children: [all]
          + categories.map { item in
            UIAction(title: item.name, state: item.id == category ? .on : .off) { [weak self] _ in self?.select(item.id)
            }
          }
      )
      navigationItem.titleView = heading
      if page.snapshot != nil, !page.offline {
        actions.append(
          UIAction(title: "Move local work to account", image: UIImage(systemName: "icloud.and.arrow.up")) {
            [weak self] _ in
            guard let self, self.page?.scope == page.scope else { return }
            let alert = UIAlertController(
              title: "Move local work to this account?",
              message: "Your local project will move to this account and sync to its other devices.",
              preferredStyle: .alert
            )
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            alert.addAction(
              UIAlertAction(title: "Move to account", style: .default) { [weak self] _ in
                if self?.page?.scope == page.scope { self?.perform(["action": "import-local"]) }
              }
            )
            present(alert, animated: true)
          }
        )
      }
      if let invites = page.invites, !invites.isEmpty {
        let choices = invites.map { invite in
          UIAction(title: invite.title, subtitle: invite.role.capitalized) { [weak self] _ in
            guard let self, self.page?.scope == page.scope else { return }
            let dialog = UIAlertController(
              title: invite.title,
              message: "You’ve been invited to join as " + invite.role + ".",
              preferredStyle: .alert
            )
            dialog.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            dialog.addAction(
              UIAlertAction(title: "Accept invitation", style: .default) { [weak self] _ in
                if self?.page?.scope == page.scope {
                  self?.perform(["action": "accept", "projectId": invite.projectId.wire, "role": invite.role])
                }
              }
            )
            present(dialog, animated: true)
          }
        }
        actions.append(UIMenu(title: "Invitations", image: UIImage(systemName: "envelope"), children: choices))
      }
      else if page.invitations > 0 {
        actions.append(
          UIAction(title: "Invitations (\(page.invitations))", image: UIImage(systemName: "envelope")) {
            [weak self] _ in self?.navigation?.manage()
          }
        )
      }
      actions.append(
        UIAction(title: "Manage projects", image: UIImage(systemName: "folder.badge.gearshape")) { [weak self] _ in
          self?.navigation?.manage()
        }
      )
      actions.append(
        UIAction(title: "Connected agents", image: UIImage(systemName: "link.badge.plus")) { [weak self] _ in
          guard let self else { return }
          workspace.navigate(to: workspace.site.home.appending(path: "agents"))
        }
      )
    }
    // Guests can search their local sample project after opening it. Older
    // workspaces also rely on this route until they support inline results.
    if page.snapshot == nil {
      actions.append(
        UIAction(title: "Search all files", image: UIImage(systemName: "doc.text.magnifyingglass")) { [weak self] _ in
          guard let self else { return }
          workspace.navigate(to: workspace.site.home.appending(path: "search"))
        }
      )
    }
    if page.kind == .account && page.deleted > 0 {
      actions.append(
        UIAction(title: "Deleted projects (\(page.deleted))", image: UIImage(systemName: "trash")) { [weak self] _ in
          self?.navigation?.manage()
        }
      )
    }
    if page.snapshot != nil && page.kind == .account {
      actions.append(
        UIAction(title: "Import files", image: UIImage(systemName: "square.and.arrow.down")) { [weak self] _ in
          self?.chooseFiles()
        }
      )
      actions.append(
        UIAction(
          title: "Sign out",
          image: UIImage(systemName: "rectangle.portrait.and.arrow.right"),
          attributes: .destructive
        ) { [weak self] _ in
          guard let self, self.page?.scope == page.scope else { return }
          let alert = UIAlertController(title: "Sign out?", message: page.email, preferredStyle: .alert)
          alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
          alert.addAction(
            UIAlertAction(title: "Sign out", style: .destructive) { [weak self] _ in
              if self?.page?.scope == page.scope { self?.perform(["action": "sign-out"]) }
            }
          )
          present(alert, animated: true)
        }
      )
    }
    if let newWindow = navigation?.newWindowAction { actions.append(newWindow) }
    if workspace.display != nil {
      actions.append(
        UIAction(title: "Display & Reading", image: UIImage(systemName: "textformat.size")) { [weak self] _ in
          guard let self, let display = workspace.display else { return }
          present(display.sheet(workspace: workspace), animated: true)
        }
      )
    }
    actions.append(
      UIAction(title: "Open workspace link", image: UIImage(systemName: "link")) { [weak self] _ in
        self?.prompt(create: false)
      }
    )
    actions.append(
      UIAction(title: "Reload", image: UIImage(systemName: "arrow.clockwise")) { [weak self] _ in
        self?.workspace.run("navigate", ["action": "reload"])
      }
    )
    let guest = page.kind == .guest
    let button = UIBarButtonItem(
      label: guest ? "Project actions" : "Account",
      symbol: guest ? "ellipsis" : "person.crop.circle",
      menu: UIMenu(title: page.email ?? "", children: actions)
    )
    navigationItem.leftBarButtonItem = guest ? nil : button
    navigationItem.rightBarButtonItem = guest ? button : nil
  }

  private func select(_ id: UUID?) {
    category = id
    refreshActions()
    render()
    table.setContentOffset(CGPoint(x: 0, y: -table.adjustedContentInset.top), animated: false)
  }
  private func prompt(create: Bool) {
    let scope = page?.scope
    let alert = UIAlertController(
      title: create ? "New project" : "Open workspace link",
      message: nil,
      preferredStyle: .alert
    )
    alert.addTextField {
      $0.placeholder = create ? "Project title" : "Workspace link"
      $0.keyboardType = create ? .default : .URL
      $0.autocapitalizationType = create ? .sentences : .none
      $0.autocorrectionType = .no
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(
      UIAlertAction(title: create ? "Create project" : "Open", style: .default) { [weak self, weak alert] _ in
        guard let self, let input = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines),
          page?.scope == scope
        else { return }
        if create {
          guard !input.isEmpty else {
            navigation?.showProblem("Enter a project title.")
            return
          }
          perform(["action": "create", "title": input])
        }
        else if let url = URL(string: input), workspace.site.incoming(url) != nil {
          navigation?.open(url)
        }
        else {
          navigation?.showProblem("Enter a link to a project or a shared file on \(workspace.site.publicHost).")
        }
      }
    )
    (presentedViewController ?? self).present(alert, animated: true)
  }

  func startImport(_ urls: [URL], scope: UUID) {
    guard page?.scope == scope, request == nil else { return }
    request = Task { [weak self, workspace] in
      defer { if !Task.isCancelled { self?.request = nil } }
      do {
        let files = try await ProjectImport.read(urls)
        guard self?.page?.scope == scope, !Task.isCancelled else { return }
        _ = try await workspace.command("library", scope: scope, ["action": "import-files", "files": files])
      }
      catch {
        if !Task.isCancelled && self?.page?.scope == scope {
          self?.navigation?.showProblem(error.localizedDescription, title: "Import stopped")
        }
      }
    }
  }

  private func chooseFiles() {
    guard let page, request == nil else { return }
    importScope = page.scope
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
    picker.allowsMultipleSelection = true
    picker.delegate = self
    present(picker, animated: true)
  }

  private func perform(_ input: [String: Any]) {
    guard let page, request == nil else { return }
    request = Task { [weak self] in
      guard let self else { return }
      defer { if !Task.isCancelled { request = nil } }
      do { _ = try await workspace.command("library", scope: page.scope, input) }
      catch {
        if !Task.isCancelled, self.page?.scope == page.scope { navigation?.showProblem(error.localizedDescription) }
      }
    }
  }

  private func orderedProjects(_ settings: BrowsingHistory.Preferences) -> [LibraryPage.Row] {
    if let orderedRows, orderedRows.order == settings.projectOrder { return orderedRows.sorted }
    var dates: [UUID: Date] = [:]
    switch settings.projectOrder {
    case .name: break
    case .viewed: dates = settings.opened
    case .edited:
      let format = ISO8601DateFormatter()
      format.formatOptions.insert(.withFractionalSeconds)
      let simple = ISO8601DateFormatter()
      for row in rows {
        if let value = row.updatedAt { dates[row.id] = format.date(from: value) ?? simple.date(from: value) }
      }
      for edit in settings.edits { dates[edit.project] = max(dates[edit.project] ?? .distantPast, edit.date) }
    }
    let sorted = rows.sorted { a, b in
      if a.archived != b.archived { return !a.archived }
      if dates[a.id] != dates[b.id] { return (dates[a.id] ?? .distantPast) > (dates[b.id] ?? .distantPast) }
      let order = a.title.localizedStandardCompare(b.title)
      return order == .orderedSame ? a.id.wire < b.id.wire : order == .orderedAscending
    }
    orderedRows = (settings.projectOrder, sorted)
    return sorted
  }

  private var allowedProjects: [UUID: LibraryPage.Row] {
    Dictionary(
      rows.filter { $0.role != nil && $0.available && $0.blocked != true }.map { ($0.id, $0) },
      uniquingKeysWith: { _, newer in newer }
    )
  }

  private func render() {
    guard let page, page.kind == .account else { return }
    corners?.isHidden = searching || rows.isEmpty
    var groups: [Section] = []
    let settings = history.preferences
    let allowed = allowedProjects
    if let problem = failure ?? page.error { groups.append(Section(name: "", items: [.message(problem), .retry])) }
    if let notice = searchLimitNotice(for: query) {
      groups.append(Section(name: "", items: [.message(notice)]))
    }
    else if inFiles {
      let hits: [Item] = (results?.files ?? []).compactMap { file in
        guard let row = allowed[file.projectId] else { return nil }
        return .file(row, file.path)
      }
      var items = hits
      if let result = results, !result.ok {
        items.append(.message(result.error ?? "File search couldn’t finish. Try again."))
      }
      else if let notice = results?.warning {
        items.append(.message(notice))
      }
      if items.isEmpty, results != nil, rows.count < page.total, failure == nil, page.error == nil {
        items.append(.message("Loading projects…"))
      }
      if items.isEmpty, failure == nil, page.error == nil {
        let prompt = query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        items = [
          .message(
            prompt
              ? (page.offline ? "Search downloaded files by name" : "Enter a file name or phrase")
              : results == nil ? "Searching…" : "No matching files"
          )
        ]
      }
      groups.append(Section(name: "", items: items))
    }
    else {
      let categoryName = page.categories?.first { $0.id == category }?.name
      let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
      let projects = orderedProjects(settings).filter { row in
        if let category, let ids = row.categoryIds {
          return ids.contains(category) && (needle.isEmpty || row.title.localizedCaseInsensitiveContains(needle))
        }
        if let categoryName, row.categories?.contains(categoryName) != true { return false }
        return needle.isEmpty || row.title.localizedCaseInsensitiveContains(needle)
      }
      if !searching && category == nil {
        let recent: [Item] = settings.visits.compactMap { visit in
          guard let row = allowed[visit.project], row.available, !row.archived else { return nil }
          return .file(row, visit.path)
        }
        func shortcuts(_ name: String, _ values: [Item]) {
          if !values.isEmpty {
            groups.append(Section(name: name, items: settings.folded.contains(name) ? [] : values, folds: true))
          }
        }
        shortcuts("Continue where you left off", Array(recent.prefix(1)))
        shortcuts("Favourites", settings.favourites.compactMap { allowed[$0].map(Item.project) })
        shortcuts("Recents", Array(recent.dropFirst().prefix(5)))
      }
      var items = projects.map(Item.project)
      if page.snapshot == nil, failure == nil, rows.count < page.total { items.append(.more) }
      if page.snapshot != nil, rows.count < page.total, page.error == nil, failure == nil {
        items.append(.message("Loading projects…"))
      }
      if items.isEmpty, page.loaded, page.error == nil, failure == nil, rows.count >= page.total {
        if rows.isEmpty && !searching && category == nil {
          items = page.snapshot == nil ? [.create] : [.create, .importFiles]
        }
        else {
          items.append(.message("No matching projects"))
        }
      }
      let count = category == nil ? page.total : projects.count
      let name = category == nil ? "Projects  \(count)" : "\(count) \(count == 1 ? "project" : "projects")"
      if !items.isEmpty {
        groups.append(
          Section(name: searching || rows.isEmpty ? "" : name, items: items, sortable: !searching && !rows.isEmpty)
        )
      }
    }
    sections = groups
    table.reloadData()
  }

  private func favourite(_ project: LibraryPage.Row) -> UIAction? {
    guard let account = history.identity, let scope = page?.scope, project.role != nil, project.available,
      project.blocked != true
    else { return nil }
    let saved = history.preferences.favourites.contains(project.id)
    let identity = page?.identity
    return UIAction(
      title: saved ? "Remove from Favourites" : "Add to Favourites",
      image: UIImage(systemName: saved ? "bookmark.slash" : "bookmark")
    ) { [weak self] _ in
      guard let self, page?.scope == scope, page?.identity == identity,
        rows.contains(where: { $0.id == project.id && $0.role != nil && $0.available && $0.blocked != true })
      else { return }
      history.setFavourite(project.id, saved: !saved, identity: account)
    }
  }
}

extension Projects: UITableViewDataSource, UITableViewDelegate {
  func numberOfSections(in tableView: UITableView) -> Int { sections.count }

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { sections[section].items.count }

  func tableView(_ tableView: UITableView, heightForHeaderInSection section: Int) -> CGFloat {
    sections[section].name.isEmpty ? .leastNormalMagnitude : UITableView.automaticDimension
  }

  func tableView(_ tableView: UITableView, viewForHeaderInSection section: Int) -> UIView? {
    let group = sections[section]
    guard !group.name.isEmpty else { return nil }
    let heading = BrowserHeading(group.name)
    heading.directionalLayoutMargins = .init(top: 2, leading: 20, bottom: 0, trailing: 12)
    if group.folds {
      let folded = history.preferences.folded.contains(group.name)
      let toggle = heading.addButton(folded ? "Expand" : "Collapse", image: folded ? "chevron.forward" : "chevron.down")
      toggle.accessibilityLabel = (folded ? "Expand " : "Collapse ") + group.name
      toggle.addAction(
        UIAction { [weak self] _ in
          guard let self else { return }
          if folded {
            history.preferences.folded.remove(group.name)
          }
          else {
            history.preferences.folded.insert(group.name)
          }
          render()
        },
        for: .touchUpInside
      )
      let disclosure = UIButton(type: .system)
      disclosure.frame = heading.bounds
      disclosure.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      disclosure.isAccessibilityElement = false
      disclosure.addAction(
        UIAction { [weak toggle] _ in toggle?.sendActions(for: .touchUpInside) },
        for: .touchUpInside
      )
      heading.addSubview(disclosure)
    }
    if group.sortable {
      let sort = heading.addButton("Sort projects", image: "arrow.up.arrow.down")
      sort.showsMenuAsPrimaryAction = true
      let identity = history.identity
      sort.menu = history.preferences.projectOrder.menu { [weak self] order in
        guard self?.history.identity == identity else { return }
        self?.history.preferences.projectOrder = order
        self?.render()
      }
    }
    return heading
  }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell =
      tableView.dequeueReusableCell(withIdentifier: "project")
      ?? UITableViewCell(style: .subtitle, reuseIdentifier: "project")
    let group = sections[indexPath.section]
    var detail: String?
    var image: String?
    var label: String
    var enabled = true
    cell.accessoryView = nil
    cell.accessoryType = .none
    switch group.items[indexPath.row] {
    case .message(let text):
      label = text
      enabled = false
    case .more:
      label = "Loading projects…"
      enabled = false
    case .create:
      label = "New project"
      image = "square.and.pencil"
      detail = "Group notes, diagrams and drawings in a project."
    case .importFiles:
      label = "Import files"
      image = "square.and.arrow.down"
      detail = "Start a project from text files, notes or drawings."
    case .retry:
      label = "Try again"
      image = "arrow.clockwise"
    case .openProjects:
      label = "Open Projects"
      image = "folder"
    case .copyComment:
      label = "Copy unfinished comment"
      image = "doc.on.doc"
    case .project(let row):
      label = row.title
      enabled = row.available
      image = row.archived ? "archivebox" : "folder"
      let count = row.fileCount.map { "\($0) \($0 == 1 ? "file" : "files")" }
      detail = [count, row.status].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
      cell.accessoryType = .disclosureIndicator
      if !group.folds && history.preferences.favourites.contains(row.id) {
        let mark = UIButton(type: .system)
        mark.frame.size = CGSize(width: 44, height: 44)
        mark.setImage(
          UIImage(systemName: "bookmark.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14)),
          for: .normal
        )
        mark.tintColor = .secondaryLabel
        mark.accessibilityLabel = "Manage favourite " + row.title
        if let action = favourite(row) { mark.menu = UIMenu(children: [action]) }
        mark.showsMenuAsPrimaryAction = true
        cell.accessoryView = mark
      }
    case .file(let project, let path):
      label = path.components(separatedBy: "/").last ?? path
      image =
        path.hasSuffix(".d2")
        ? "point.3.connected.trianglepath.dotted" : path.contains(".excalidraw") ? "pencil.tip.crop.circle" : "doc.text"
      detail = ([project.title] + path.split(separator: "/").dropLast().map(String.init)).joined(separator: " · ")
    }
    var style = cell.defaultContentConfiguration()
    style.text = label
    style.textProperties.numberOfLines = 0
    style.secondaryText = detail
    style.secondaryTextProperties.color = .secondaryLabel
    style.image = image.flatMap(UIImage.init(systemName:))
    style.imageProperties.tintColor = .secondaryLabel
    if case .file = group.items[indexPath.row], indexPath.section == 0 && !searching {
      style.textProperties.font = .preferredFont(forTextStyle: .title3)
      style.directionalLayoutMargins.top = 20
      style.directionalLayoutMargins.bottom = 20
    }
    cell.contentConfiguration = style
    cell.accessibilityTraits = enabled ? .button : .staticText
    cell.accessibilityLabel = label
    cell.accessibilityValue = detail
    cell.selectionStyle = enabled ? .default : .none
    return cell
  }

  func tableView(_ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath) {
    guard let page, sections.indices.contains(indexPath.section),
      sections[indexPath.section].items.indices.contains(indexPath.row),
      case .more = sections[indexPath.section].items[indexPath.row]
    else { return }
    fetchLegacyPage(page, offset: rows.count)
  }

  func tableView(
    _ tableView: UITableView,
    contextMenuConfigurationForRowAt indexPath: IndexPath,
    point: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard case .project(let row) = sections[indexPath.section].items[indexPath.row] else { return nil }
    guard let action = favourite(row) else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in UIMenu(children: [action]) }
  }

  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    search.resignFirstResponder()
    switch sections[indexPath.section].items[indexPath.row] {
    case .project(let row):
      guard row.available, navigation?.showOpenProject(row.id) != true else { return }
      perform(["action": "open", "projectId": row.id.wire])
    case .file(let row, let path):
      guard row.available else { return }
      guard let page, request == nil, page.snapshot != nil else { return }
      request = Task { [weak self, workspace] in
        defer { if !Task.isCancelled { self?.request = nil } }
        do {
          _ = try await workspace.command(
            "library",
            scope: page.scope,
            ["action": "check-access", "projectId": row.id.wire]
          )
          guard !Task.isCancelled, self?.page?.scope == page.scope else { return }
          self?.navigation?.openShortcut(row.id, file: path)
        }
        catch {
          if !Task.isCancelled { self?.navigation?.showProblem(error.localizedDescription) }
        }
      }
    case .retry where page == nil: navigation?.retryStart()
    case .retry: workspace.run("navigate", ["action": "reload"])
    case .openProjects: navigation?.retryStart(fromHome: true)
    case .copyComment(let text):
      UIPasteboard.general.string = text
      tableView.cellForRow(at: indexPath)?.accessoryType = .checkmark
      UIAccessibility.post(notification: .announcement, argument: "Comment copied")
    case .create: prompt(create: true)
    case .importFiles: chooseFiles()
    case .message, .more: break
    }
  }
}
