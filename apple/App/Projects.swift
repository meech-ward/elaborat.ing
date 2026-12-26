import UIKit
import WorkspaceKit

/// The library is a real destination. A temporary command scope expires on departure,
/// while the presentation identity preserves the visible project across a round trip.
final class Projects: UITableViewController, UISearchResultsUpdating, UISearchControllerDelegate {
  private enum Item {
    case local, signIn, register, create, previous, next, retry
    case message(String)
    case review(invitations: Int, deleted: Int)
    case openProjects
    case copyComment(String)
    case project(LibraryPage.Row)
  }

  private let workspace: Workbench
  private let search = UISearchController(searchResultsController: nil)
  private let transfer = SearchTransfer()
  private var page: LibraryPage?
  private var items: [Item] = []
  private var request: Task<Void, Never>?
  private var filtering: Task<Void, Never>?
  // Clearing or cancelling can happen before WebKit returns the first results.
  // Compare edits with the last request, even when its query is empty.
  private var pendingQuery: String?
  private var currentQuery: String { pendingQuery ?? page?.query ?? "" }
  private var loading = UIActivityIndicatorView(style: .medium)
  private var navigation: Navigation? { workspace.navigation }

  init(_ workspace: Workbench) {
    self.workspace = workspace
    super.init(style: .insetGrouped)
    title = "Projects"
    // A collapsed split view can otherwise offer Back to its empty primary.
    navigationItem.hidesBackButton = true
    navigationItem.backButtonDisplayMode = .minimal
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    tableView.accessibilityLabel = "Projects"
    tableView.keyboardDismissMode = .onDrag
    tableView.backgroundView = loading
    loading.startAnimating()
    search.searchResultsUpdater = self
    search.delegate = self
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Search projects"
    navigationItem.hidesSearchBarWhenScrolling = true
    definesPresentationContext = true
    if #available(iOS 26, *) { navigationItem.preferredSearchBarPlacement = .integratedButton }
  }

  func prepareForColumnChange() {
    transfer.capture(search)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    transfer.restoreIfReady(search)
  }

  func reset() {
    transfer.reset()
    title = "Projects"
    request?.cancel()
    request = nil
    filtering?.cancel()
    filtering = nil
    pendingQuery = nil
    page = nil
    items = []
    search.isActive = false
    search.searchBar.text = ""
    navigationItem.searchController = nil
    navigationItem.rightBarButtonItems = []
    navigationItem.prompt = nil
    tableView.reloadData()
    loading.startAnimating()
  }

  /// A late page can replace the notice without dismissing a modal.
  func showLoadingProblem(_ message: String, comment: String? = nil) {
    guard page == nil else { return }
    loading.stopAnimating()
    items = [.message(message)]
    if let comment { items.append(.copyComment(comment)) }
    items.append(.retry)
    if workspace.canReturnToProjects { items.append(.openProjects) }
    tableView.reloadData()
  }

  func apply(_ next: LibraryPage) {
    loadViewIfNeeded()
    let old = page
    if old?.identity != next.identity || old?.kind != next.kind {
      reset()
    }
    else if old?.scope != next.scope {
      request?.cancel()
      request = nil
      filtering?.cancel()
      filtering = nil
      pendingQuery = nil
    }
    page = next
    if pendingQuery == next.query { pendingQuery = nil }
    if !search.isActive && pendingQuery == nil && search.searchBar.text != next.query {
      search.searchBar.text = next.query
    }
    updateButtons(next)
    navigationItem.prompt = next.offline ? "Offline" : nil
    if showSearchLimitIfNeeded() { return }
    items = []
    if let error = next.error {
      items += [.message(error), .retry]
    }
    if next.kind == .guest {
      items += [.local, .signIn, .register]
    }
    else {
      if next.offset == 0, next.query.isEmpty, next.category == nil, next.invitations > 0 || next.deleted > 0 {
        items.append(.review(invitations: next.invitations, deleted: next.deleted))
      }
      if next.offset > 0 { items.append(.previous) }
      items += next.rows.map(Item.project)
      if next.offset + next.rows.count < next.total { items.append(.next) }
      if next.rows.isEmpty && next.loaded && next.error == nil {
        items.append(next.query.isEmpty && next.category == nil ? .create : .message("No matching projects"))
      }
    }
    if next.loaded || !items.isEmpty {
      loading.stopAnimating()
    }
    else {
      loading.startAnimating()
    }
    tableView.reloadData()
    if old?.offset != next.offset || old?.query != next.query || old?.category != next.category,
      !items.isEmpty, view.window != nil
    {
      tableView.scrollToRow(at: IndexPath(row: 0, section: 0), at: .top, animated: false)
    }
  }

  func refreshActions() {
    if let page { updateButtons(page) }
  }

  private func updateButtons(_ page: LibraryPage) {
    let account = page.kind == .account
    var actions: [UIMenuElement] = []
    var buttons: [UIBarButtonItem] = []
    if account {
      actions.append(
        UIAction(title: "New project", image: UIImage(systemName: "plus")) { [weak self] _ in
          self?.prompt(create: true)
        }
      )
      actions.append(
        UIAction(title: "Connected agents", image: UIImage(systemName: "link.badge.plus")) { [weak self] _ in
          guard let self else { return }
          workspace.navigate(to: workspace.site.home.appending(path: "agents"))
        }
      )
      actions.append(
        UIAction(title: "Manage projects", image: UIImage(systemName: "folder.badge.gearshape")) { [weak self] _ in
          self?.navigation?.manage()
        }
      )
      if #available(iOS 26, *) {
        navigationItem.searchController = search
      }
      else if navigationItem.searchController == nil {
        let item = UIBarButtonItem(label: "Search projects", symbol: "magnifyingglass") { [weak self] _ in
          guard let self else { return }
          navigationItem.hidesSearchBarWhenScrolling = false
          navigationItem.searchController = search
          refreshActions()
          navigationController?.navigationBar.layoutIfNeeded()
          search.searchBar.becomeFirstResponder()
        }
        buttons.append(item)
      }
      if let categories = page.categories, !categories.isEmpty {
        var choices = [
          UIAction(title: "All projects", state: page.category == nil ? .on : .off) { [weak self] _ in
            self?.filter(category: nil)
          }
        ]
        choices += categories.map { category in
          UIAction(title: category.name, state: category.id == page.category ? .on : .off) { [weak self] _ in
            self?.filter(category: category.id)
          }
        }
        let item = UIBarButtonItem(
          label: "Filter projects",
          symbol: page.category == nil ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill",
          menu: UIMenu(title: "Categories", children: choices)
        )
        item.accessibilityValue = categories.first(where: { $0.id == page.category })?.name
        buttons.append(item)
      }
    }
    actions.append(
      UIAction(title: "Search all files", image: UIImage(systemName: "doc.text.magnifyingglass")) { [weak self] _ in
        guard let self else { return }
        workspace.navigate(to: workspace.site.home.appending(path: "search"))
      }
    )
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
    buttons.append(UIBarButtonItem(label: "Project actions", symbol: "ellipsis", menu: UIMenu(children: actions)))
    navigationItem.rightBarButtonItems = buttons
  }

  func updateSearchResults(for searchController: UISearchController) {
    guard !transfer.pending else { return }
    guard searchController.isActive, let page, currentQuery != (searchController.searchBar.text ?? "") else { return }
    filter(category: page.category)
  }

  func didDismissSearchController(_ searchController: UISearchController) {
    if transfer.pending {
      if viewIfLoaded?.window != nil { transfer.restoreIfReady(search) }
      return
    }
    if #unavailable(iOS 26) {
      navigationItem.searchController = nil
      refreshActions()
    }
    if let page, navigationController?.topViewController === self, !currentQuery.isEmpty {
      filter(category: page.category, query: "")
    }
  }

  private func showSearchLimitIfNeeded() -> Bool {
    guard let notice = searchLimitNotice(for: currentQuery) else { return false }
    loading.stopAnimating()
    items = [.message(notice)]
    tableView.reloadData()
    return true
  }

  private func filter(category: UUID?, query: String? = nil, offset: Int = 0) {
    guard let page else { return }
    let text = query ?? search.searchBar.text ?? ""
    filtering?.cancel()
    pendingQuery = text
    if showSearchLimitIfNeeded() { return }
    var input: [String: Any] = ["action": "search", "query": text, "offset": offset]
    input["category"] = category?.wire ?? NSNull() as Any
    filtering = Task { [weak self, workspace] in
      do { _ = try await workspace.command("library", scope: page.scope, input) }
      catch {
        guard let self, !Task.isCancelled, self.page?.scope == page.scope else { return }
        pendingQuery = nil
        navigation?.showProblem(error.localizedDescription)
      }
    }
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
      UIAlertAction(title: create ? "Create" : "Open", style: .default) { [weak self, weak alert] _ in
        guard let self, let input = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines),
          page?.scope == scope
        else { return }
        if create {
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

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { items.count }

  override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell =
      tableView.dequeueReusableCell(withIdentifier: "project")
      ?? UITableViewCell(style: .subtitle, reuseIdentifier: "project")
    let title: String
    let image: String?
    var detail: String?
    var enabled = true
    cell.accessoryType = .none
    switch items[indexPath.row] {
    case .local:
      title = "Start writing"
      detail = UIDevice.current.userInterfaceIdiom == .pad ? "On this iPad" : "On this iPhone"
      image = "square.and.pencil"
      cell.accessoryType = .disclosureIndicator
    case .signIn:
      title = "Sign in"
      image = "person.crop.circle"
    case .register:
      title = "Create account"
      image = "person.badge.plus"
    case .previous:
      title = "Previous projects"
      image = "chevron.up"
    case .next:
      title = "More projects"
      image = "chevron.down"
    case .create:
      title = "New project"
      image = "plus"
    case .retry:
      title = "Try again"
      image = "arrow.clockwise"
    case .openProjects:
      title = "Open Projects"
      image = "folder"
    case .copyComment:
      title = "Copy unfinished comment"
      detail = "Copy it before reopening to keep the text."
      image = "doc.on.doc"
    case .message(let message):
      title = message
      image = nil
      enabled = false
    case .review(let invitations, let deleted):
      let changes = deleted == 1 ? "1 deleted project" : "\(deleted) deleted projects"
      if invitations > 0 {
        title = invitations == 1 ? "1 project invitation" : "\(invitations) project invitations"
        if deleted > 0 { detail = changes }
      }
      else {
        title = changes
        detail = "Check for unsaved changes on this device."
      }
      image = "tray.full"
      cell.accessoryType = .disclosureIndicator
    case .project(let project):
      title = project.title
      image = project.archived ? "archivebox" : "folder"
      detail = [project.role?.capitalized, project.status].compactMap(\.self).filter { !$0.isEmpty }.joined(
        separator: " · "
      )
      enabled = project.available
      cell.accessoryType = .disclosureIndicator
    }
    var config = cell.defaultContentConfiguration()
    config.text = title
    config.textProperties.numberOfLines = 0
    config.secondaryText = detail
    config.secondaryTextProperties.numberOfLines = 0
    config.image = image.flatMap(UIImage.init(systemName:))
    cell.contentConfiguration = config
    cell.accessibilityTraits = enabled ? .button : .staticText
    cell.accessibilityLabel = title
    cell.accessibilityValue = detail
    cell.selectionStyle = enabled ? .default : .none
    return cell
  }

  override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    guard items.indices.contains(indexPath.row) else { return }
    let item = items[indexPath.row]
    switch item {
    case .retry where page == nil: navigation?.retryStart()
    case .openProjects: navigation?.retryStart(fromHome: true)
    case .copyComment(let text):
      UIPasteboard.general.string = text
      tableView.cellForRow(at: indexPath)?.accessoryType = .checkmark
      UIAccessibility.post(notification: .announcement, argument: "Comment copied")
    case .local:
      if let id = UUID(uuidString: WorkspaceSite.localProject), navigation?.showOpenProject(id) == true { return }
      perform(["action": "local"])
    case .signIn: perform(["action": "sign-in"])
    case .register: perform(["action": "sign-up"])
    case .create: prompt(create: true)
    case .review: navigation?.manage()
    case .previous:
      if let page { filter(category: page.category, offset: max(0, page.offset - 24)) }
    case .next:
      if let page { filter(category: page.category, offset: page.offset + page.rows.count) }
    case .retry: workspace.run("navigate", ["action": "reload"])
    case .message: break
    case .project(let row):
      guard row.available, navigation?.showOpenProject(row.id) != true else { return }
      perform(["action": "open", "projectId": row.id.wire])
    }
  }
}
