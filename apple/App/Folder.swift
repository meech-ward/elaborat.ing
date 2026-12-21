import UIKit
import WorkspaceKit

/// Every level owns its list and its query. A new command key does not invalidate
/// pages unless the inventory version also changes.
final class Folder: UIViewController {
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
  private var activeKey: UUID?
  private var loadingMore = false
  private var loading: Task<Void, Never>?
  private var creating = false
  var importKey: UUID?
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

  func indicateOpenFile(_ path: String?) {
    files.openPath = path
  }

  func statusChanged() {
    if isViewLoaded { render() }
  }

  private func render() {
    // Refreshing this list only clears errors from the list itself.
    let message = problem ?? status?.error
    let key = catalog.flatMap { $0.canCreate == true ? $0.key.wire : nil } ?? ""
    var data: [String: Any] = [
      "canManage": catalog?.canManage == true, "folder": path, "query": query, "title": projectTitle,
      "total": listing.total,
      "rows": listing.rows.map { ["path": $0.path, "kind": $0.kind] }, "createKey": key,
      "busy": creating || organizing || loading != nil || (catalog == nil && message == nil),
    ]
    data["error"] = message
    files.update(data)
  }

  func refresh(more: Bool = false, force: Bool = false) {
    guard isViewLoaded else { return }
    guard let catalog else {
      loading?.cancel()
      loading = nil
      activeKey = nil
      render()
      return
    }
    guard navigationController?.topViewController === self else { return }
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
    loading = Task { [weak self, workspace, path, listing, query] in
      do {
        let current = try await listing.refreshed(version: catalog.version, more: nextPage) { offset in
          try await workspace.request(
            "files",
            [
              "key": catalog.key.wire, "action": "browse", "folder": path, "query": query, "offset": offset,
            ],
            as: FileListing.Page.self
          )
        }
        guard let self, !Task.isCancelled else { return }
        if self.catalog?.key == catalog.key { self.listing = current }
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

  private func handle(_ event: [String: Any]) {
    guard let action = event["action"] as? String, navigationController?.topViewController === self else { return }
    let id = event["id"] as? String ?? ""
    switch action {
    case "openFile":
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
    case "projectSearch":
      guard id != query, id.utf16.count <= 200 else { return }
      query = id
      listing = FileListing()
      loadingMore = false
      refresh(force: true)
    case "moreFiles": refresh(more: true)
    case "reload":
      if catalog == nil {
        workspace.run("navigate", ["action": "reload"])
      }
      else {
        refresh(force: true)
      }
    case "createEntry":
      if let editor = workspace.navigation?.topViewController as? Editor, !editor.canLeave {
        workspace.navigation?.showProblem("Finish the open edit before creating a file.")
        return
      }
      guard !creating, event["folder"] as? String == path, let catalog, event["key"] as? String == catalog.key.wire,
        let name = event["name"] as? String, let kind = event["kind"] as? String
      else { return }
      create(name: name, kind: kind, catalog: catalog)
    default: break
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
        problem = result.error
        if problem == nil { refresh(force: true) }
      }
      catch { problem = error.localizedDescription }
    }
  }
}
