import UIKit

/// A real project destination, independent of the persistent editor view.
final class WorkspaceProjectController: UITableViewController, UISearchResultsUpdating {
  var action: (([String: Any]) -> Void)?
  private var rows: [[String: Any]] = []
  private var folder = ""
  private var createKey = ""
  private var hasMore = false
  private var busy = false
  private var error: String?
  private var query = ""
  private var hasQuery: Bool { !query.isEmpty }
  private var applyingState = false
  private var visible = false
  private var unfilteredScroll: CGFloat = 0
  private var pendingScroll: CGFloat? = 0
  private let search = UISearchController(searchResultsController: nil)

  init() { super.init(style: .plain) }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override func viewDidLoad() {
    super.viewDidLoad()
    tableView.keyboardDismissMode = .onDrag
    tableView.rowHeight = UITableView.automaticDimension
    tableView.estimatedRowHeight = 60
    tableView.accessibilityLabel = "Project files and folders"
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Search project files"
    search.searchResultsUpdater = self
    navigationItem.searchController = search
    navigationItem.hidesSearchBarWhenScrolling = true
    if #available(iOS 26.0, *) {
      navigationItem.preferredSearchBarPlacement = .integratedButton
      tableView.topEdgeEffect.style = .soft
    }
    navigationItem.backButtonDisplayMode = .minimal
    definesPresentationContext = true
  }
  private func prompt(_ kind: String, title: String) {
    guard !busy, !createKey.isEmpty else { return }
    let key = createKey, directory = folder
    let alert = UIAlertController(title: title, message: nil, preferredStyle: .alert)
    alert.addTextField { field in
      field.placeholder = "Name"
      field.autocapitalizationType = .sentences
      field.autocorrectionType = .no
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    let create = UIAlertAction(title: "Create", style: .default) { [weak self, weak alert] _ in
      guard let self, let name = alert?.textFields?.first?.text else { return }
      self.action?(["action": "createEntry", "key": key, "folder": directory, "kind": kind, "name": name])
    }
    alert.addAction(create)
    alert.preferredAction = create
    present(alert, animated: true)
  }

  private lazy var addButton: UIBarButtonItem = {
    let entries = [("mdx", "New note", "doc.text"), ("drawing", "New drawing", "pencil.tip.crop.circle"),
                   ("diagram", "New diagram", "point.3.connected.trianglepath.dotted"), ("folder", "New folder", "folder.badge.plus")]
    let actions = entries.map { kind, title, image in
      UIAction(title: title, image: UIImage(systemName: image)) { [weak self] _ in self?.prompt(kind, title: title) }
    }
    let button = UIBarButtonItem(image: UIImage(systemName: "plus"), menu: UIMenu(children: actions))
    button.accessibilityLabel = "Add to project"
    return button
  }()

  func update(_ data: [String: Any]) {
    loadViewIfNeeded()
    let nextFolder = data["folder"] as? String ?? ""
    let nextQuery = data["query"] as? String ?? ""
    if nextQuery != query {
      if !hasQuery { unfilteredScroll = scrollDistance }
      query = nextQuery
      pendingScroll = hasQuery ? 0 : unfilteredScroll
    }
    let previousRows = rows as NSArray
    rows = data["rows"] as? [[String: Any]] ?? []
    folder = nextFolder
    title = folder.isEmpty ? (data["title"] as? String ?? "Project") : folder.components(separatedBy: "/").last
    busy = data["busy"] as? Bool ?? false
    createKey = data["createKey"] as? String ?? ""
    navigationItem.rightBarButtonItem = createKey.isEmpty ? nil : addButton
    addButton.isEnabled = !busy
    error = data["error"] as? String
    navigationItem.prompt = rows.isEmpty ? nil : error
    hasMore = rows.count < (data["total"] as? Int ?? 0)
    if !search.isActive && search.searchBar.text != query {
      applyingState = true
      search.searchBar.text = query
      applyingState = false
    }
    if rows.isEmpty || !previousRows.isEqual(to: rows) || tableView.numberOfRows(inSection: 0) != rowCount {
      tableView.reloadData()
    }
    restoreScroll()
  }

  // Each folder has its own controller. Store distance from the first
  // row, not a raw offset measured before UIKit installs the search bar
  // and safe area. Otherwise row one can land behind the status bar.
  private var scrollDistance: CGFloat {
    max(0, tableView.contentOffset.y + tableView.adjustedContentInset.top)
  }
  private func restoreScroll() {
    guard visible, !busy, let distance = pendingScroll else { return }
    pendingScroll = nil
    tableView.layoutIfNeeded()
    let top = -tableView.adjustedContentInset.top
    let bottom = tableView.contentSize.height + tableView.adjustedContentInset.bottom - tableView.bounds.height
    tableView.setContentOffset(CGPoint(x: 0, y: max(top, min(top + distance, bottom))), animated: false)
  }
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    visible = true
    restoreScroll()
  }
  override func viewWillDisappear(_ animated: Bool) {
    if visible && !busy { pendingScroll = scrollDistance }
    visible = false
    super.viewWillDisappear(animated)
  }
  func updateSearchResults(for searchController: UISearchController) {
    guard !applyingState, searchController.isActive else { return }
    action?(["action": "projectSearch", "id": searchController.searchBar.text ?? ""])
  }
  // UITableView's unavailable background can be visible yet absent from
  // the accessibility tree. Keep the primary action in the actual list.
  private var rowCount: Int { rows.isEmpty ? 1 : rows.count + (hasMore ? 1 : 0) }
  private var canStartNote: Bool { !busy && !hasQuery && !createKey.isEmpty }

  private func emptyRow() -> UITableViewCell {
    let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
    let message = error ?? (hasQuery ? "No matching files" : "No files in this folder")
    var content = cell.defaultContentConfiguration()
    content.textProperties.numberOfLines = 0
    content.secondaryTextProperties.numberOfLines = 0
    if busy {
      content.text = "Loading files…"
      let spinner = UIActivityIndicatorView(style: .medium)
      spinner.startAnimating()
      cell.accessoryView = spinner
    } else if canStartNote || error != nil {
      let title = canStartNote ? "New note" : "Try again"
      content.text = title
      content.secondaryText = message
      content.image = UIImage(systemName: canStartNote ? "doc.badge.plus" : "arrow.clockwise")
      cell.accessibilityTraits = .button
      cell.accessibilityLabel = title
      cell.accessibilityHint = message
    } else {
      content.text = message
    }
    cell.contentConfiguration = content
    if busy || (!canStartNote && error == nil) { cell.selectionStyle = .none }
    return cell
  }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rowCount }
  override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    if rows.isEmpty { return emptyRow() }
    let cell = tableView.dequeueReusableCell(withIdentifier: "file") ?? UITableViewCell(style: .subtitle, reuseIdentifier: "file")
    var content = cell.defaultContentConfiguration()
    content.textProperties.font = .preferredFont(forTextStyle: .body)
    content.textProperties.numberOfLines = 0
    if indexPath.row == rows.count {
      content.text = busy ? "Loading files…" : "Load more files"
      content.image = UIImage(systemName: "ellipsis")
      cell.accessoryType = .none
    } else {
      let row = rows[indexPath.row]
      let path = row["path"] as? String ?? ""
      let kind = row["kind"] as? String ?? "text"
      content.text = path.components(separatedBy: "/").last
      // In search results show the containing folder only. Repeating a
      // top-level filename on both lines obscures which row is which.
      let parent = path.split(separator: "/").dropLast().joined(separator: "/")
      content.secondaryText = search.isActive && !parent.isEmpty ? parent : nil
      content.image = UIImage(systemName: ["folder": "folder", "note": "doc.text", "diagram": "point.3.connected.trianglepath.dotted", "drawing": "pencil.tip.crop.circle", "image": "photo"][kind] ?? "doc")
      cell.accessoryType = .disclosureIndicator
    }
    cell.contentConfiguration = content
    return cell
  }
  override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    if rows.isEmpty {
      if canStartNote { prompt("mdx", title: "New note") }
      else if !busy && error != nil { action?(["action": "reload"]) }
      return
    }
    if indexPath.row == rows.count { action?(["action": "moreFiles"]); return }
    guard let path = rows[indexPath.row]["path"] as? String else { return }
    let isFolder = rows[indexPath.row]["kind"] as? String == "folder"
    action?(["action": "openFile", "id": path])
    // Dismissing a search can send an empty query synchronously. Commit
    // the selected row first so that query cannot replace the selection.
    if search.isActive {
      search.searchBar.resignFirstResponder()
      if isFolder { search.isActive = false }
    }
  }
}
