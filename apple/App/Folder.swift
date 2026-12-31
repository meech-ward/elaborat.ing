import UIKit
import WorkspaceKit

extension BrowserOrder {
  @MainActor func menu(_ select: @escaping (Self) -> Void) -> UIMenu {
    UIMenu(
      children: Self.allCases.map { order in
        UIAction(title: order.rawValue, state: self == order ? .on : .off) { _ in select(order) }
      }
    )
  }
}

/// Every level owns its list and its query. A new command key does not invalidate
/// pages unless the inventory version also changes.
final class Folder: UIViewController, UISearchBarDelegate {
  private var controls: BrowserControls?
  private let search = UISearchBar()
  private var searching = false
  private var configuredOrder: BrowserOrder?
  private var ranking: [String] = []
  private var header: BrowserHeading?
  private var order: BrowserOrder { workspace.browsing.preferences.fileOrder }
  private struct Created: Decodable { let error: String? }

  let project: UUID
  let path: String
  let workspace: Workbench
  private let files = WorkspaceProjectController()
  private let initialTitle: String
  private var status: ProjectStatus? { workspace.projectStatus.flatMap { $0.projectId == project ? $0 : nil } }
  private var projectTitle: String { catalog?.title ?? status?.title ?? initialTitle }
  private var query = ""
  private var listing = FileListing()
  private var beforeSearch: FileListing?
  private var activeKey: UUID?
  private var loadingMore = false
  private var loading: Task<Void, Never>?
  private var creating = false
  var importKey: UUID?
  weak var projectPanel: UIViewController?
  var panelKey: UUID?
  var organizing = false { didSet { render() } }
  private var problem: String?
  var catalog: Catalog? { workspace.catalog.flatMap { $0.projectId == project ? $0 : nil } }

  init(_ workspace: Workbench, project: UUID, title: String, path: String) {
    self.workspace = workspace
    self.project = project
    self.path = path
    initialTitle = title
    super.init(nibName: nil, bundle: nil)
    // A deep link can put this level behind a document before UIKit loads its view.
    files.navigationItem.backButtonDisplayMode = .minimal
    files.action = { [weak self] event in self?.handle(event) }
    files.itemMenu = { [weak self] path, isFolder in self?.menu(for: path, isFolder: isFolder) }
    files.presentCreation = { [weak self] menu, enabled in
      self?.controls?.create.menu = menu
      self?.controls?.create.isHidden = menu == nil
      self?.controls?.create.isEnabled = enabled
    }
    files.importDocument = { [weak self] in self?.chooseImport() }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override var navigationItem: UINavigationItem { files.navigationItem }

  override func viewDidLoad() {
    super.viewDidLoad()
    addChild(files)
    files.view.frame = view.bounds
    files.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(files.view)
    files.didMove(toParent: self)
    setContentScrollView(files.tableView, for: .top)
    let dock = BrowserControls(
      in: view,
      table: files.tableView,
      searchLabel: "Search",
      createLabel: "New file or folder"
    )
    dock.create.isHidden = true
    dock.create.showsMenuAsPrimaryAction = true
    dock.search.addAction(UIAction { [weak self] _ in self?.beginSearch() }, for: .touchUpInside)
    controls = dock
    search.delegate = self
    search.searchBarStyle = .minimal
    search.autocapitalizationType = .none
    search.autocorrectionType = .no
    search.placeholder = "Search project files"
    configureHeading()
    definesPresentationContext = true
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    if !(navigationController is Navigation) { indicateOpenFile(workspace.state?.path) }
    refresh()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    refresh()
  }

  private func beginSearch() {
    searching = true
    controls?.isHidden = true
    navigationItem.titleView = search
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      systemItem: .cancel,
      primaryAction: UIAction { [weak self] _ in
        guard let self else { return }
        search.resignFirstResponder()
        searching = false
        search.text = ""
        controls?.isHidden = false
        navigationItem.titleView = nil
        filter("")
        configureHeading()
      }
    )
    configureHeading()
    navigationController?.navigationBar.layoutIfNeeded()
    search.becomeFirstResponder()
  }

  func searchBar(_ searchBar: UISearchBar, textDidChange searchText: String) { filter(searchText) }

  func searchBarSearchButtonClicked(_ searchBar: UISearchBar) { searchBar.resignFirstResponder() }

  private func configureHeading() {
    guard !searching else {
      files.tableView.tableHeaderView = nil
      header = nil
      return
    }
    let heading = BrowserHeading("")
    heading.frame = CGRect(x: 0, y: 0, width: files.tableView.bounds.width, height: 48)
    heading.directionalLayoutMargins = .init(top: 0, leading: 18, bottom: 0, trailing: 10)
    heading.label.font = .preferredFont(forTextStyle: .subheadline)
    heading.label.textColor = .secondaryLabel
    heading.label.text =
      catalog == nil
      ? nil
      : String.localizedStringWithFormat(
        listing.total == 1 ? "%d item" : "%d items",
        listing.total
      )
    if let access = catalog?.access {
      let offline = heading.addButton(
        access.prepared ? "Manage offline copy" : "Keep offline",
        image: access.prepared ? "checkmark.icloud" : "icloud.and.arrow.down"
      )
      offline.addAction(UIAction { [weak self] _ in self?.offlineCopy(access) }, for: .touchUpInside)
    }
    let sort = heading.addButton("Sort files", image: "arrow.up.arrow.down")
    sort.showsMenuAsPrimaryAction = true
    let identity = workspace.browsing.identity
    let lifetime = catalog?.lifetime
    sort.menu = order.menu { [weak self] choice in
      guard let self, choice != order, workspace.browsing.identity == identity, catalog?.lifetime == lifetime else {
        return
      }
      workspace.browsing.preferences.fileOrder = choice
      refresh(force: true)
    }
    header = heading
    files.tableView.tableHeaderView = heading
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      label: "Project actions",
      symbol: "ellipsis",
      menu: projectActions(title: projectTitle)
    )
  }

  func indicateOpenFile(_ path: String?, inSidebar: Bool = true) {
    files.showSelection(path, inSidebar: inSidebar)
  }

  func prepareForColumnChange() {
    files.prepareForColumnChange()
  }

  func lists(_ file: String) -> Bool {
    listing.rows.contains { $0.path == file }
  }

  func statusChanged() {
    if isViewLoaded { render() }
  }

  private func render() {
    if isViewLoaded { configureHeading() }
    // Refreshing this list only clears errors from the list itself.
    let notice = searchLimitNotice(for: query)
    let message = notice == nil ? problem ?? status?.error : nil
    let key = catalog.flatMap { $0.canCreate == true ? $0.key.wire : nil } ?? ""
    files.update(
      .init(
        title: projectTitle,
        folder: path,
        query: query,
        rows: listing.rows.map { .init(path: $0.path, kind: $0.kind) },
        total: listing.total,
        createKey: key,
        canManage: catalog?.canManage == true,
        busy: creating || organizing || loading != nil || (catalog == nil && message == nil && notice == nil),
        error: message,
        emptyMessage: notice
      )
    )
  }

  private func cancelLoading() {
    loading?.cancel()
    loading = nil
    activeKey = nil
  }

  private func filter(_ text: String) {
    guard text != query else { return }
    if query.isEmpty && beforeSearch == nil { beforeSearch = listing }
    cancelLoading()
    loadingMore = false
    problem = nil
    query = text
    // The saved scroll anchor can be several pages down. Reuse its rows
    // only while the workbench confirms the same inventory.
    if text.isEmpty, let beforeSearch, beforeSearch.isCurrent(catalog?.version) {
      listing = beforeSearch
      self.beforeSearch = nil
    }
    else {
      listing = FileListing()
    }
    refresh()
  }

  func refresh(more: Bool = false, force: Bool = false) {
    guard isViewLoaded else { return }
    guard let catalog, searchLimitNotice(for: query) == nil else {
      cancelLoading()
      render()
      return
    }
    guard navigationController?.topViewController === self else { return }
    let visits = workspace.browsing.preferences
    let dates = order == .viewed ? visits.visits : order == .edited ? visits.edits : []
    let priority = dates.filter { $0.project == project }.map(\.path)
    if configuredOrder != order || priority != ranking {
      cancelLoading()
      configuredOrder = order
      ranking = priority
      beforeSearch?.invalidateOrder()
      listing.invalidateOrder()
      loadingMore = false
    }
    if !force && activeKey == catalog.key { return }
    let nextPage = more || loadingMore
    if !force && !nextPage && listing.isCurrent(catalog.version) {
      render()
      return
    }
    if nextPage && listing.rows.count >= listing.total { return }
    loading?.cancel()
    activeKey = catalog.key
    loadingMore = nextPage
    problem = nil
    // A changed inventory needs fresh names through the last loaded page.
    let previous = query.isEmpty ? beforeSearch ?? listing : listing
    loading = Task { [weak self, workspace, path, previous, query] in
      do {
        let current = try await previous.refreshed(version: catalog.version, more: nextPage) { offset in
          try await workspace.request(
            "files",
            [
              "key": catalog.key.wire, "action": "browse",
              "folder": query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? path : "", "query": query,
              "offset": offset, "priority": priority,
            ],
            as: FileListing.Page.self
          )
        }
        guard let self, !Task.isCancelled else { return }
        if self.catalog?.key == catalog.key {
          self.listing = current
          if query.isEmpty { beforeSearch = nil }
        }
      }
      catch {
        guard let self, !Task.isCancelled else { return }
        if self.catalog?.key == catalog.key { problem = error.localizedDescription }
      }
      guard let self, !Task.isCancelled else { return }
      loading = nil
      activeKey = nil
      loadingMore = false
      render()
    }
    render()
  }

  private func handle(_ action: WorkspaceProjectController.Action) {
    guard navigationController?.topViewController === self else { return }
    switch action {
    case .open(let id):
      search.resignFirstResponder()
      guard let catalog, listing.isCurrent(catalog.version) || catalog.version == nil,
        let row = listing.rows.first(where: { $0.path == id })
      else { return }
      if row.kind == "folder" {
        navigationController?.pushViewController(
          Folder(workspace, project: project, title: projectTitle, path: row.path),
          animated: !UIAccessibility.isReduceMotionEnabled
        )
      }
      else {
        workspace.navigation?.openFile(row.path, project: project)
      }
    case .search(let text): filter(text)
    case .more: refresh(more: true)
    case .reload:
      if catalog == nil {
        workspace.run("navigate", ["action": "reload"])
      }
      else {
        refresh(force: true)
      }
    case .create(let key, let folder, let kind, let name):
      if let editor = workspace.navigation?.topViewController as? Editor, !editor.canLeave {
        workspace.navigation?.showProblem("Finish the open edit before creating a file.")
        return
      }
      guard !creating, folder == path, let catalog, key == catalog.key.wire else { return }
      create(name: name, kind: kind, catalog: catalog)
    }
  }

  private func create(name: String, kind: String, catalog: Catalog) {
    creating = true
    render()
    Task {
      defer {
        creating = false
        render()
      }
      do {
        let result = try await workspace.request(
          "files",
          [
            "action": "create", "name": name, "kind": kind, "folder": path, "key": catalog.key.wire,
          ],
          as: Created.self
        )
        guard self.catalog?.key == catalog.key else { return }
        problem = result.error
        if problem == nil { refresh(force: true) }
      }
      catch {
        guard self.catalog?.key == catalog.key else { return }
        problem = error.localizedDescription
      }
    }
  }
}
